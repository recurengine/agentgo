package config

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log/slog"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/caarlos0/env/v11"
)

// Config 是服务端进程级配置。字段的 env 标签必须与 deploy/.env.example 保持一致。
type Config struct {
	DSN               string        `env:"AGENTGO_SERVER_DSN,notEmpty"`
	DBMaxOpenConns    int           `env:"AGENTGO_SERVER_DB_MAX_OPEN_CONNS" envDefault:"25"`
	DBMaxIdleConns    int           `env:"AGENTGO_SERVER_DB_MAX_IDLE_CONNS" envDefault:"10"`
	DBConnMaxLifetime time.Duration `env:"AGENTGO_SERVER_DB_CONN_MAX_LIFETIME" envDefault:"3m"`
	DBConnMaxIdleTime time.Duration `env:"AGENTGO_SERVER_DB_CONN_MAX_IDLE_TIME" envDefault:"1m"`
	DBAutoMigrate     bool          `env:"AGENTGO_SERVER_DB_AUTO_MIGRATE" envDefault:"true"`

	// TrustedProxies 是逗号分隔的可信代理 CIDR；仅来自这些地址的 X-Forwarded-For 会被采信。
	TrustedProxies   string         `env:"AGENTGO_SERVER_TRUSTED_PROXIES"`
	TrustedProxyNets []netip.Prefix `env:"-"`
	// 公开登录 RPC 的令牌桶参数：每 IP 与全局各一层，Login 与 PollLogin 共享额度。
	LoginIPBurst           int           `env:"AGENTGO_SERVER_LOGIN_IP_BURST" envDefault:"20"`
	LoginIPRefill          time.Duration `env:"AGENTGO_SERVER_LOGIN_IP_REFILL" envDefault:"2s"`
	LoginGlobalBurst       int           `env:"AGENTGO_SERVER_LOGIN_GLOBAL_BURST" envDefault:"200"`
	LoginGlobalRefill      time.Duration `env:"AGENTGO_SERVER_LOGIN_GLOBAL_REFILL" envDefault:"200ms"`
	LoginMaxActiveSessions int           `env:"AGENTGO_SERVER_LOGIN_MAX_ACTIVE_SESSIONS" envDefault:"1000"`
	Addr                   string        `env:"AGENTGO_SERVER_ADDR" envDefault:"0.0.0.0:0"`
	Production             bool          `env:"AGENTGO_SERVER_PRODUCTION" envDefault:"false"`
	GitHubClientID         string        `env:"AGENTGO_GITHUB_CLIENT_ID,notEmpty"`
	GitHubAllowedOrg       string        `env:"AGENTGO_GITHUB_ALLOWED_ORG"`
	// 应用升级检查：代码默认关闭；公开仓库的 deploy 配置默认开启并指向官网正式服。
	AppUpdateEnabled    bool          `env:"AGENTGO_SERVER_APP_UPDATE_ENABLED" envDefault:"false"`
	AppUpdateWebsiteURL string        `env:"AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL"`
	AppUpdateTimeout    time.Duration `env:"AGENTGO_SERVER_APP_UPDATE_TIMEOUT" envDefault:"5s"`
	GitHubOAuthBaseURL  string        `env:"AGENTGO_GITHUB_OAUTH_BASE_URL"`
	GitHubAPIBaseURL    string        `env:"AGENTGO_GITHUB_API_BASE_URL"`
	JWTSecret           string        `env:"AGENTGO_SERVER_JWT_SECRET"`
	AccessTokenTTL      time.Duration `env:"AGENTGO_SERVER_ACCESS_TOKEN_TTL" envDefault:"15m"`
	RefreshTokenTTL     time.Duration `env:"AGENTGO_SERVER_REFRESH_TOKEN_TTL" envDefault:"720h"`

	// GeneratedJWTSecret 表示非生产模式下生成了临时 JWT 密钥，由 main 在日志初始化后告警。
	GeneratedJWTSecret bool

	LogOutput     string `env:"AGENTGO_SERVER_LOG_OUTPUT" envDefault:"console"`
	LogLevel      string `env:"AGENTGO_SERVER_LOG_LEVEL" envDefault:"info"`
	LogDir        string `env:"AGENTGO_SERVER_LOG_DIR" envDefault:"/var/log/agentgo"`
	LogMaxSizeMB  int    `env:"AGENTGO_SERVER_LOG_MAX_SIZE_MB" envDefault:"100"`
	LogMaxBackups int    `env:"AGENTGO_SERVER_LOG_MAX_BACKUPS" envDefault:"30"`
	LogMaxAgeDays int    `env:"AGENTGO_SERVER_LOG_MAX_AGE_DAYS" envDefault:"30"`
	LogCompress   bool   `env:"AGENTGO_SERVER_LOG_COMPRESS" envDefault:"false"`

	FileBackend        string        `env:"AGENTGO_SERVER_FILE_BACKEND" envDefault:"local"`
	FileLocalRoot      string        `env:"AGENTGO_SERVER_FILE_LOCAL_ROOT" envDefault:"data/files"`
	FileStagingDir     string        `env:"AGENTGO_SERVER_FILE_STAGING_DIR"`
	FileMaxBytes       int64         `env:"AGENTGO_SERVER_FILE_MAX_BYTES" envDefault:"134217728"`
	FileMaxAppendBytes int64         `env:"AGENTGO_SERVER_FILE_MAX_APPEND_BYTES" envDefault:"1048576"`
	FileMaxUploads     int           `env:"AGENTGO_SERVER_FILE_MAX_UPLOADS" envDefault:"8"`
	FileMaxStagedBytes int64         `env:"AGENTGO_SERVER_FILE_MAX_STAGED_BYTES" envDefault:"1073741824"`
	FileTTL            time.Duration `env:"AGENTGO_SERVER_FILE_TTL" envDefault:"1h"`
	FilePruneInterval  time.Duration `env:"AGENTGO_SERVER_FILE_PRUNE_INTERVAL" envDefault:"10m"`
	FilePresignTTL     time.Duration `env:"AGENTGO_SERVER_FILE_PRESIGN_TTL" envDefault:"30m"`

	COSBucketURL string `env:"AGENTGO_SERVER_FILE_COS_BUCKET_URL"`
	COSBucket    string `env:"AGENTGO_SERVER_FILE_COS_BUCKET"`
	COSRegion    string `env:"AGENTGO_SERVER_FILE_COS_REGION"`
	COSSecretID  string `env:"AGENTGO_SERVER_FILE_COS_SECRET_ID"`
	COSSecretKey string `env:"AGENTGO_SERVER_FILE_COS_SECRET_KEY"`
}

// Current 是进程级配置单例；main 加载后写入，其余代码直接读取。
var Current = new(Config)

// Load 从环境变量构建配置；校验失败返回错误。
func Load() (Config, error) {
	cfg, err := env.ParseAsWithOptions[Config](env.Options{
		Environment: trimmedEnvironment(),
	})
	if err != nil {
		return Config{}, err
	}
	if err := cfg.finalize(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// trimmedEnvironment 复刻旧实现 os.Getenv + strings.TrimSpace 的语义：
// 所有值先去空白，空值再触发 envDefault；必须每次 Load 重新读取。
func trimmedEnvironment() map[string]string {
	entries := os.Environ()
	values := make(map[string]string, len(entries))
	for _, entry := range entries {
		if key, value, ok := strings.Cut(entry, "="); ok {
			values[key] = strings.TrimSpace(value)
		}
	}
	return values
}

// finalize 处理 env 标签无法表达的派生默认值与跨字段校验。
func (c *Config) finalize() error {
	c.FileBackend = strings.ToLower(c.FileBackend)
	if c.FileBackend != "local" && c.FileBackend != "cos" {
		return fmt.Errorf("AGENTGO_SERVER_FILE_BACKEND must be local or cos")
	}
	var err error
	if c.GitHubOAuthBaseURL, err = baseURL(
		"AGENTGO_GITHUB_OAUTH_BASE_URL", c.GitHubOAuthBaseURL, "https://github.com",
	); err != nil {
		return err
	}
	if c.GitHubAPIBaseURL, err = baseURL(
		"AGENTGO_GITHUB_API_BASE_URL", c.GitHubAPIBaseURL, "https://api.github.com",
	); err != nil {
		return err
	}
	if c.JWTSecret, c.GeneratedJWTSecret, err = jwtSecret(c.JWTSecret, c.Production); err != nil {
		return err
	}
	if err := c.validateDBPool(); err != nil {
		return err
	}
	if err := c.validateAppUpdate(); err != nil {
		return err
	}
	if err := c.validateLoginProtection(); err != nil {
		return err
	}
	if err := c.validateLogging(); err != nil {
		return err
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_ACCESS_TOKEN_TTL", c.AccessTokenTTL); err != nil {
		return err
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_REFRESH_TOKEN_TTL", c.RefreshTokenTTL); err != nil {
		return err
	}
	if err := requirePositiveInt64("AGENTGO_SERVER_FILE_MAX_BYTES", c.FileMaxBytes); err != nil {
		return err
	}
	if err := requirePositiveInt64("AGENTGO_SERVER_FILE_MAX_APPEND_BYTES", c.FileMaxAppendBytes); err != nil {
		return err
	}
	if c.FileMaxUploads <= 0 {
		return fmt.Errorf("AGENTGO_SERVER_FILE_MAX_UPLOADS must be a positive integer")
	}
	if err := requirePositiveInt64("AGENTGO_SERVER_FILE_MAX_STAGED_BYTES", c.FileMaxStagedBytes); err != nil {
		return err
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_FILE_TTL", c.FileTTL); err != nil {
		return err
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_FILE_PRUNE_INTERVAL", c.FilePruneInterval); err != nil {
		return err
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_FILE_PRESIGN_TTL", c.FilePresignTTL); err != nil {
		return err
	}
	if c.FileBackend == "cos" && c.FilePresignTTL >= c.FileTTL {
		return fmt.Errorf("AGENTGO_SERVER_FILE_PRESIGN_TTL must be shorter than AGENTGO_SERVER_FILE_TTL")
	}
	if c.FileStagingDir == "" && c.FileBackend == "local" {
		c.FileStagingDir = filepath.Join(c.FileLocalRoot, ".staging")
	}
	c.COSBucketURL = strings.TrimRight(c.COSBucketURL, "/")
	if c.FileBackend == "cos" {
		if c.COSBucketURL == "" {
			if c.COSBucket == "" || c.COSRegion == "" {
				return fmt.Errorf("AGENTGO_SERVER_FILE_COS_BUCKET_URL or bucket+region is required for cos backend")
			}
			c.COSBucketURL = fmt.Sprintf(
				"https://%s.cos.%s.myqcloud.com", c.COSBucket, c.COSRegion,
			)
		}
		if c.COSSecretID == "" || c.COSSecretKey == "" {
			return fmt.Errorf("AGENTGO_SERVER_FILE_COS_SECRET_ID and AGENTGO_SERVER_FILE_COS_SECRET_KEY are required for cos backend")
		}
	}
	return nil
}

// validateAppUpdate 校验应用升级检查开关与官网连接配置。
func (c *Config) validateAppUpdate() error {
	c.AppUpdateWebsiteURL = strings.TrimRight(strings.TrimSpace(c.AppUpdateWebsiteURL), "/")
	if err := requirePositiveDuration("AGENTGO_SERVER_APP_UPDATE_TIMEOUT", c.AppUpdateTimeout); err != nil {
		return err
	}
	if !c.AppUpdateEnabled {
		return nil
	}
	if c.AppUpdateWebsiteURL == "" {
		return fmt.Errorf("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL is required when AGENTGO_SERVER_APP_UPDATE_ENABLED is true")
	}
	parsed, err := url.Parse(c.AppUpdateWebsiteURL)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return fmt.Errorf("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL must be a plain http(s) URL")
	}
	host := parsed.Hostname()
	localHTTP := parsed.Scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1")
	// 单标签主机名由 Docker DNS 解析到同网络容器，允许直连 http；外部地址必须使用 https。
	internalHTTP := parsed.Scheme == "http" && host != "" && !strings.Contains(host, ".")
	if parsed.Scheme != "https" && !localHTTP && !internalHTTP {
		return fmt.Errorf("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL must use https")
	}
	return nil
}

// validateLoginProtection 解析可信代理并校验公开登录限流与未消费登录会话上限。
func (c *Config) validateLoginProtection() error {
	c.TrustedProxyNets = nil
	for _, raw := range strings.Split(c.TrustedProxies, ",") {
		value := strings.TrimSpace(raw)
		if value == "" {
			continue
		}
		prefix, err := netip.ParsePrefix(value)
		if err != nil {
			return fmt.Errorf("AGENTGO_SERVER_TRUSTED_PROXIES contains invalid CIDR %q", value)
		}
		c.TrustedProxyNets = append(c.TrustedProxyNets, prefix)
	}
	if c.LoginIPBurst <= 0 {
		return fmt.Errorf("AGENTGO_SERVER_LOGIN_IP_BURST must be a positive integer")
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_LOGIN_IP_REFILL", c.LoginIPRefill); err != nil {
		return err
	}
	if c.LoginGlobalBurst <= 0 {
		return fmt.Errorf("AGENTGO_SERVER_LOGIN_GLOBAL_BURST must be a positive integer")
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_LOGIN_GLOBAL_REFILL", c.LoginGlobalRefill); err != nil {
		return err
	}
	if c.LoginMaxActiveSessions <= 0 {
		return fmt.Errorf("AGENTGO_SERVER_LOGIN_MAX_ACTIVE_SESSIONS must be a positive integer")
	}
	return nil
}

// validateDBPool 校验连接池参数；database/sql 的零值表示无限制，不能放行。
func (c *Config) validateDBPool() error {
	if c.DBMaxOpenConns <= 0 {
		return fmt.Errorf("AGENTGO_SERVER_DB_MAX_OPEN_CONNS must be a positive integer")
	}
	if c.DBMaxIdleConns <= 0 {
		return fmt.Errorf("AGENTGO_SERVER_DB_MAX_IDLE_CONNS must be a positive integer")
	}
	if c.DBMaxIdleConns > c.DBMaxOpenConns {
		return fmt.Errorf("AGENTGO_SERVER_DB_MAX_IDLE_CONNS must not exceed AGENTGO_SERVER_DB_MAX_OPEN_CONNS")
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_DB_CONN_MAX_LIFETIME", c.DBConnMaxLifetime); err != nil {
		return err
	}
	if err := requirePositiveDuration("AGENTGO_SERVER_DB_CONN_MAX_IDLE_TIME", c.DBConnMaxIdleTime); err != nil {
		return err
	}
	return nil
}

// validateLogging 校验日志输出、级别与轮转参数，并把级别规范为小写。
func (c *Config) validateLogging() error {
	c.LogOutput = strings.ToLower(c.LogOutput)
	if c.LogOutput != "console" && c.LogOutput != "file" {
		return fmt.Errorf("AGENTGO_SERVER_LOG_OUTPUT must be console or file")
	}
	c.LogLevel = strings.ToLower(c.LogLevel)
	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("AGENTGO_SERVER_LOG_LEVEL must be debug, info, warn or error")
	}
	if c.LogMaxSizeMB <= 0 {
		return fmt.Errorf("AGENTGO_SERVER_LOG_MAX_SIZE_MB must be a positive integer")
	}
	if c.LogMaxBackups < 0 {
		return fmt.Errorf("AGENTGO_SERVER_LOG_MAX_BACKUPS must not be negative")
	}
	if c.LogMaxAgeDays < 0 {
		return fmt.Errorf("AGENTGO_SERVER_LOG_MAX_AGE_DAYS must not be negative")
	}
	return nil
}

// SlogLevel 把已校验的日志级别字符串转为 slog.Level。
func (c Config) SlogLevel() slog.Level {
	switch c.LogLevel {
	case "debug":
		return slog.LevelDebug
	case "warn":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

func requirePositiveInt64(envName string, value int64) error {
	if value <= 0 {
		return fmt.Errorf("%s must be a positive integer", envName)
	}
	return nil
}

func requirePositiveDuration(envName string, value time.Duration) error {
	if value <= 0 {
		return fmt.Errorf("%s must be a positive duration", envName)
	}
	return nil
}

// jwtSecret 校验 JWT 密钥；非生产环境为空时生成临时随机密钥，generated 为 true 表示需要告警。
func jwtSecret(secret string, production bool) (value string, generated bool, err error) {
	if secret == "" {
		if production {
			return "", false, fmt.Errorf("AGENTGO_SERVER_JWT_SECRET is required in production")
		}
		raw := make([]byte, 32)
		if _, err := rand.Read(raw); err != nil {
			return "", false, fmt.Errorf("generate JWT secret: %w", err)
		}
		return hex.EncodeToString(raw), true, nil
	}
	if len(secret) < 32 {
		return "", false, fmt.Errorf("AGENTGO_SERVER_JWT_SECRET must be at least 32 bytes")
	}
	return secret, false, nil
}

func baseURL(envName, raw, fallback string) (string, error) {
	value := strings.TrimRight(strings.TrimSpace(raw), "/")
	if value == "" {
		return fallback, nil
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", fmt.Errorf("%s must be an absolute http(s) URL", envName)
	}
	return value, nil
}
