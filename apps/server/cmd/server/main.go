package main

import (
	"context"
	"fmt"
	"log"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"connectrpc.com/vanguard/vanguardgrpc"

	"server/config"
	appupdateforward "server/internal/appupdate/forward"
	authapi "server/internal/auth/api"
	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	githubprovider "server/internal/auth/provider/github"
	clientconfigapi "server/internal/clientconfig/api"
	fileapi "server/internal/file/api"
	fileapp "server/internal/file/app"
	filedomain "server/internal/file/domain"
	filerepo "server/internal/file/repo"
	llmapi "server/internal/llm/api"
	mobileapi "server/internal/mobile/api"
	mobileapp "server/internal/mobile/app"
	"server/pkg/connectx"
	"server/pkg/db"
	serverpb "server/pkg/gen/server"
	"server/pkg/httpx"
	"server/pkg/logger"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("invalid configuration: %v\nhint: 编辑 deploy/.env，或设置对应环境变量", err)
	}
	config.Current = &cfg

	logCloser, err := logger.Init(logger.Options{
		Output:     cfg.LogOutput,
		Dir:        cfg.LogDir,
		Level:      cfg.SlogLevel(),
		MaxSizeMB:  cfg.LogMaxSizeMB,
		MaxBackups: cfg.LogMaxBackups,
		MaxAgeDays: cfg.LogMaxAgeDays,
		Compress:   cfg.LogCompress,
	})
	if err != nil {
		log.Fatalf("init logger: %v", err)
	}
	if logCloser != nil {
		defer func() { _ = logCloser.Close() }()
	}
	if cfg.GeneratedJWTSecret {
		slog.Warn(
			"AGENTGO_SERVER_JWT_SECRET is not set; generated an ephemeral secret. Sessions will be invalidated on restart.",
		)
	}

	authdomain.ConfigureJWT([]byte(cfg.JWTSecret), cfg.AccessTokenTTL, cfg.RefreshTokenTTL)
	authapi.ConfigureLoginRateLimit(authapi.LoginRateLimitConfig{
		IPBurst:      cfg.LoginIPBurst,
		IPRefill:     cfg.LoginIPRefill,
		GlobalBurst:  cfg.LoginGlobalBurst,
		GlobalRefill: cfg.LoginGlobalRefill,
	})
	if !cfg.Production && listensOnAllInterfaces(cfg.Addr) {
		slog.Warn(
			"server listens on all interfaces in non-production mode; use only on trusted networks",
			"addr", cfg.Addr,
		)
	}
	if err := db.OpenWithOptions(cfg.DSN, db.PoolConfig{
		MaxOpenConns:    cfg.DBMaxOpenConns,
		MaxIdleConns:    cfg.DBMaxIdleConns,
		ConnMaxLifetime: cfg.DBConnMaxLifetime,
		ConnMaxIdleTime: cfg.DBConnMaxIdleTime,
	}, db.OpenOptions{AutoMigrate: cfg.DBAutoMigrate}); err != nil {
		fatal("open database", "error", err)
	}
	authapp.RegisterProvider(githubprovider.New(
		cfg.GitHubClientID,
		cfg.GitHubOAuthBaseURL,
		cfg.GitHubAPIBaseURL,
	))
	_ = mobileapp.MobileApp.MarkAllOffline()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	var fileStore filedomain.Store
	switch cfg.FileBackend {
	case "cos":
		fileStore, err = filerepo.NewCOS(filerepo.COSConfig{
			BucketURL: cfg.COSBucketURL,
			SecretID:  cfg.COSSecretID,
			SecretKey: cfg.COSSecretKey,
		})
	default:
		fileStore, err = filerepo.NewLocal(cfg.FileLocalRoot)
	}
	if err != nil {
		fatal("configure file storage", "error", err)
	}
	if err := fileapp.Configure(fileStore, fileapp.Options{
		StagingDir:     cfg.FileStagingDir,
		MaxBytes:       cfg.FileMaxBytes,
		MaxAppendBytes: cfg.FileMaxAppendBytes,
		MaxUploads:     cfg.FileMaxUploads,
		MaxStagedBytes: cfg.FileMaxStagedBytes,
		TTL:            cfg.FileTTL,
		PresignTTL:     cfg.FilePresignTTL,
	}); err != nil {
		fatal("configure file storage app", "error", err)
	}
	go fileapp.FileApp.StartCleanup(ctx, cfg.FilePruneInterval)

	rpcServer := connect.NewServer(
		connectx.LogInterceptor,
		connectx.LocaleInterceptor,
		connectx.ErrorInterceptor,
		authapi.Interceptor,
	)
	registrar := vanguardgrpc.NewServiceRegistrar(rpcServer)
	serverpb.RegisterAuthServiceServer(registrar, authapi.AuthAPI)
	serverpb.RegisterMobileServiceServer(registrar, mobileapi.MobileAPI)
	serverpb.RegisterFileServiceServer(registrar, fileapi.FileAPI)
	serverpb.RegisterClientConfigServiceServer(registrar, clientconfigapi.ClientConfigAPI)
	serverpb.RegisterLLMServiceServer(registrar, llmapi.LLMAPI)
	if cfg.AppUpdateEnabled {
		if err := appupdateforward.Register(
			rpcServer, cfg.AppUpdateWebsiteURL, cfg.AppUpdateTimeout,
		); err != nil {
			fatal("register app update forwarder", "error", err)
		}
	}

	mux := http.NewServeMux()
	connecthttp.Mount(mux, rpcServer,
		connecthttp.WithReadMaxBytes(2<<20),
		connecthttp.WithSendMaxBytes(8<<20),
	)
	mux.Handle("/relay", mobileapi.Relay)
	mux.HandleFunc("/healthz", httpx.Healthz)
	handler := httpx.WithClientIP(httpx.CORS(mux), cfg.TrustedProxyNets)
	handler = httpx.WithRequestOrigin(handler, cfg.TrustedProxyNets)

	listener, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		fatal("listen", "error", err)
	}
	fmt.Printf("AGENTGO_SERVER_ADDR=%s\n", listener.Addr().String())
	slog.Info("server listening", "addr", listener.Addr().String(), "log_output", cfg.LogOutput)
	protocols := &http.Protocols{}
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)
	server := newHTTPServer(handler, protocols, defaultHTTPServerTimeouts)
	go func() {
		<-ctx.Done()
		_ = server.Shutdown(context.Background())
	}()
	if err := server.Serve(listener); err != nil && err != http.ErrServerClosed {
		slog.Error("server exited", "error", err)
		os.Exit(1)
	}
}

// fatal 在日志初始化后输出致命错误并退出；os.Exit 不执行 defer，与 log.Fatal 语义一致。
func fatal(msg string, args ...any) {
	slog.Error(msg, args...)
	os.Exit(1)
}

// listensOnAllInterfaces 判断监听地址是否绑定全部网卡。
func listensOnAllInterfaces(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	return host == "" || host == "0.0.0.0" || host == "::"
}
