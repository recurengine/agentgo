package config

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestConfigSkeleton(t *testing.T) {
	t.Parallel()
	_ = Config{}
}

func TestDefaultListenAddress(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_ADDR", "")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr != "0.0.0.0:0" {
		t.Fatalf("default listen address = %q, want 0.0.0.0:0", cfg.Addr)
	}
}

func TestExplicitListenAddress(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_ADDR", "  127.0.0.1:8080  ")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr != "127.0.0.1:8080" {
		t.Fatalf("explicit listen address = %q, want 127.0.0.1:8080", cfg.Addr)
	}
}

// Scenario: accounts-auth/github-production-client-id
func TestProductionRequiresGitHubClientID(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "1")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "")
	t.Setenv("AGENTGO_GITHUB_ALLOWED_ORG", "")
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "")
	if _, err := Load(); err == nil {
		t.Fatal("production without GitHub client id must fail")
	}
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "0123456789abcdef0123456789abcdef")
	if _, err := Load(); err == nil {
		t.Fatal("production without JWT secret must fail")
	}
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "Ov23-client")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("configured production should load: %v", err)
	}
	if cfg.GitHubOAuthBaseURL != "https://github.com" || cfg.GitHubAPIBaseURL != "https://api.github.com" {
		t.Fatalf("unexpected GitHub base URLs: %+v", cfg)
	}
	if cfg.JWTSecret != "0123456789abcdef0123456789abcdef" {
		t.Fatalf("jwt secret = %q", cfg.JWTSecret)
	}
}

func TestJWTSecretRequirements(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "short")
	if _, err := Load(); err == nil {
		t.Fatal("short JWT secret must fail")
	}
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.JWTSecret) < 32 {
		t.Fatalf("ephemeral JWT secret too short: %d", len(cfg.JWTSecret))
	}
}

func TestTokenTTLDefaultsAndValidation(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "0123456789abcdef0123456789abcdef")
	t.Setenv("AGENTGO_SERVER_ACCESS_TOKEN_TTL", "")
	t.Setenv("AGENTGO_SERVER_REFRESH_TOKEN_TTL", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AccessTokenTTL != 15*time.Minute || cfg.RefreshTokenTTL != 720*time.Hour {
		t.Fatalf("default TTLs = %v/%v", cfg.AccessTokenTTL, cfg.RefreshTokenTTL)
	}
	t.Setenv("AGENTGO_SERVER_ACCESS_TOKEN_TTL", "5m")
	t.Setenv("AGENTGO_SERVER_REFRESH_TOKEN_TTL", "24h")
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AccessTokenTTL != 5*time.Minute || cfg.RefreshTokenTTL != 24*time.Hour {
		t.Fatalf("custom TTLs = %v/%v", cfg.AccessTokenTTL, cfg.RefreshTokenTTL)
	}
	t.Setenv("AGENTGO_SERVER_ACCESS_TOKEN_TTL", "invalid")
	if _, err := Load(); err == nil {
		t.Fatal("invalid access TTL must fail")
	}
	t.Setenv("AGENTGO_SERVER_ACCESS_TOKEN_TTL", "0s")
	if _, err := Load(); err == nil {
		t.Fatal("non-positive access TTL must fail")
	}
}

// GitHub client ID is required in every mode, not only production.
func TestRequiresGitHubClientIDOutsideProduction(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "")
	if _, err := Load(); err == nil {
		t.Fatal("missing GitHub client id must fail outside production")
	}
}

// Config gate: allowed org still requires a GitHub client ID.
func TestAllowedOrgRequiresGitHubClientID(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "")
	t.Setenv("AGENTGO_GITHUB_ALLOWED_ORG", "acme")
	if _, err := Load(); err == nil {
		t.Fatal("allowed org without GitHub client id must fail")
	}
}

func TestGitHubBaseURLValidation(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "client")
	t.Setenv("AGENTGO_GITHUB_OAUTH_BASE_URL", "https://ghe.example.com/")
	t.Setenv("AGENTGO_GITHUB_API_BASE_URL", "https://ghe.example.com/api/v3/")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.GitHubOAuthBaseURL != "https://ghe.example.com" {
		t.Fatalf("oauth base = %q", cfg.GitHubOAuthBaseURL)
	}
	if cfg.GitHubAPIBaseURL != "https://ghe.example.com/api/v3" {
		t.Fatalf("api base = %q", cfg.GitHubAPIBaseURL)
	}

	t.Setenv("AGENTGO_GITHUB_API_BASE_URL", "ftp://ghe.example.com")
	if _, err := Load(); err == nil {
		t.Fatal("non-http(s) base URL must fail")
	}
}

func TestFileStorageDefaults(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_FILE_BACKEND", "")
	t.Setenv("AGENTGO_SERVER_FILE_TTL", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.FileBackend != "local" {
		t.Fatalf("backend = %q, want local", cfg.FileBackend)
	}
	if cfg.FileTTL != time.Hour {
		t.Fatalf("ttl = %v, want 1h", cfg.FileTTL)
	}
	if cfg.FileMaxBytes != 128<<20 {
		t.Fatalf("max bytes = %d", cfg.FileMaxBytes)
	}
	if cfg.FilePresignTTL != 30*time.Minute {
		t.Fatalf("presign ttl = %v, want 30m", cfg.FilePresignTTL)
	}
}

func TestFilePresignTTLValidation(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_FILE_BACKEND", "cos")
	t.Setenv("AGENTGO_SERVER_FILE_COS_BUCKET", "bucket")
	t.Setenv("AGENTGO_SERVER_FILE_COS_REGION", "ap-guangzhou")
	t.Setenv("AGENTGO_SERVER_FILE_COS_SECRET_ID", "id")
	t.Setenv("AGENTGO_SERVER_FILE_COS_SECRET_KEY", "key")
	t.Setenv("AGENTGO_SERVER_FILE_TTL", "")
	t.Setenv("AGENTGO_SERVER_FILE_PRESIGN_TTL", "1h")
	if _, err := Load(); err == nil {
		t.Fatal("presign ttl equal to object ttl must fail")
	}
	t.Setenv("AGENTGO_SERVER_FILE_TTL", "15m")
	t.Setenv("AGENTGO_SERVER_FILE_PRESIGN_TTL", "30m")
	if _, err := Load(); err == nil {
		t.Fatal("presign ttl longer than object ttl must fail")
	}
	t.Setenv("AGENTGO_SERVER_FILE_PRESIGN_TTL", "0s")
	if _, err := Load(); err == nil {
		t.Fatal("zero presign ttl must fail")
	}
}

func TestFileStorageRejectsInvalidBackend(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_FILE_BACKEND", "s3")
	if _, err := Load(); err == nil {
		t.Fatal("invalid backend must fail")
	}
}

func TestCOSRequiresCredentials(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_FILE_BACKEND", "cos")
	t.Setenv("AGENTGO_SERVER_FILE_COS_BUCKET", "bucket-1250000000")
	t.Setenv("AGENTGO_SERVER_FILE_COS_REGION", "ap-guangzhou")
	t.Setenv("AGENTGO_SERVER_FILE_COS_SECRET_ID", "")
	t.Setenv("AGENTGO_SERVER_FILE_COS_SECRET_KEY", "")
	if _, err := Load(); err == nil {
		t.Fatal("cos without credentials must fail")
	}
	t.Setenv("AGENTGO_SERVER_FILE_COS_SECRET_ID", "id")
	t.Setenv("AGENTGO_SERVER_FILE_COS_SECRET_KEY", "key")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.COSBucketURL != "https://bucket-1250000000.cos.ap-guangzhou.myqcloud.com" {
		t.Fatalf("bucket url = %q", cfg.COSBucketURL)
	}
}

func TestWhitespaceOnlyValuesUseDefaults(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_ADDR", "   ")
	t.Setenv("AGENTGO_SERVER_FILE_BACKEND", "  ")
	t.Setenv("AGENTGO_SERVER_FILE_MAX_BYTES", " 8 ")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr != "0.0.0.0:0" {
		t.Fatalf("whitespace listen address = %q, want default", cfg.Addr)
	}
	if cfg.FileBackend != "local" {
		t.Fatalf("whitespace backend = %q, want local", cfg.FileBackend)
	}
	if cfg.FileMaxBytes != 8 {
		t.Fatalf("max bytes = %d, want 8", cfg.FileMaxBytes)
	}
}

func TestProductionBoolValues(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "0123456789abcdef0123456789abcdef")
	for _, raw := range []string{"1", "true"} {
		t.Setenv("AGENTGO_SERVER_PRODUCTION", raw)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("production=%q: %v", raw, err)
		}
		if !cfg.Production {
			t.Fatalf("production=%q: Production = false, want true", raw)
		}
	}
	for _, raw := range []string{"0", "false"} {
		t.Setenv("AGENTGO_SERVER_PRODUCTION", raw)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("production=%q: %v", raw, err)
		}
		if cfg.Production {
			t.Fatalf("production=%q: Production = true, want false", raw)
		}
	}
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "yes")
	if _, err := Load(); err == nil {
		t.Fatal("non-bool production value must fail")
	}
}

func setLogEnv(t *testing.T) {
	t.Helper()
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "0123456789abcdef0123456789abcdef")
	for _, name := range []string{
		"AGENTGO_SERVER_LOG_OUTPUT",
		"AGENTGO_SERVER_LOG_LEVEL",
		"AGENTGO_SERVER_LOG_DIR",
		"AGENTGO_SERVER_LOG_MAX_SIZE_MB",
		"AGENTGO_SERVER_LOG_MAX_BACKUPS",
		"AGENTGO_SERVER_LOG_MAX_AGE_DAYS",
		"AGENTGO_SERVER_LOG_COMPRESS",
	} {
		t.Setenv(name, "")
	}
}

func TestLogDefaults(t *testing.T) {
	setLogEnv(t)
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.LogOutput != "console" || cfg.LogLevel != "info" || cfg.LogDir != "/var/log/agentgo" {
		t.Fatalf("log defaults = %+v", cfg)
	}
	if cfg.LogMaxSizeMB != 100 || cfg.LogMaxBackups != 30 || cfg.LogMaxAgeDays != 30 || cfg.LogCompress {
		t.Fatalf("log rolling defaults = %+v", cfg)
	}
	if cfg.SlogLevel() != slog.LevelInfo {
		t.Fatalf("default slog level = %v", cfg.SlogLevel())
	}
}

func TestLogFileConfig(t *testing.T) {
	setLogEnv(t)
	t.Setenv("AGENTGO_SERVER_LOG_OUTPUT", " FILE ")
	t.Setenv("AGENTGO_SERVER_LOG_LEVEL", "WARN")
	t.Setenv("AGENTGO_SERVER_LOG_DIR", "/tmp/agentgo-logs")
	t.Setenv("AGENTGO_SERVER_LOG_MAX_SIZE_MB", "10")
	t.Setenv("AGENTGO_SERVER_LOG_MAX_BACKUPS", "0")
	t.Setenv("AGENTGO_SERVER_LOG_MAX_AGE_DAYS", "7")
	t.Setenv("AGENTGO_SERVER_LOG_COMPRESS", "true")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.LogOutput != "file" || cfg.LogLevel != "warn" || cfg.LogDir != "/tmp/agentgo-logs" {
		t.Fatalf("log config = %+v", cfg)
	}
	if cfg.LogMaxSizeMB != 10 || cfg.LogMaxBackups != 0 || cfg.LogMaxAgeDays != 7 || !cfg.LogCompress {
		t.Fatalf("log rolling config = %+v", cfg)
	}
	if cfg.SlogLevel() != slog.LevelWarn {
		t.Fatalf("slog level = %v", cfg.SlogLevel())
	}
}

func TestLogConfigValidation(t *testing.T) {
	cases := []struct {
		name  string
		key   string
		value string
	}{
		{"unknown output", "AGENTGO_SERVER_LOG_OUTPUT", "stderr"},
		{"unknown level", "AGENTGO_SERVER_LOG_LEVEL", "trace"},
		{"zero max size", "AGENTGO_SERVER_LOG_MAX_SIZE_MB", "0"},
		{"negative max size", "AGENTGO_SERVER_LOG_MAX_SIZE_MB", "-1"},
		{"negative backups", "AGENTGO_SERVER_LOG_MAX_BACKUPS", "-1"},
		{"negative age", "AGENTGO_SERVER_LOG_MAX_AGE_DAYS", "-1"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			setLogEnv(t)
			t.Setenv(tc.key, tc.value)
			if _, err := Load(); err == nil {
				t.Fatalf("%s=%q must fail", tc.key, tc.value)
			}
		})
	}
}

func TestGeneratedJWTSecretFlag(t *testing.T) {
	setLogEnv(t)
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.GeneratedJWTSecret {
		t.Fatal("ephemeral JWT secret must be reported")
	}
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "0123456789abcdef0123456789abcdef")
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.GeneratedJWTSecret {
		t.Fatal("configured JWT secret must not be reported as generated")
	}
}

func TestDBPoolDefaultsAndValidation(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_DB_MAX_OPEN_CONNS", "")
	t.Setenv("AGENTGO_SERVER_DB_MAX_IDLE_CONNS", "")
	t.Setenv("AGENTGO_SERVER_DB_CONN_MAX_LIFETIME", "")
	t.Setenv("AGENTGO_SERVER_DB_CONN_MAX_IDLE_TIME", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DBMaxOpenConns != 25 || cfg.DBMaxIdleConns != 10 ||
		cfg.DBConnMaxLifetime != 3*time.Minute || cfg.DBConnMaxIdleTime != time.Minute {
		t.Fatalf("unexpected db pool defaults: %+v", cfg)
	}

	t.Setenv("AGENTGO_SERVER_DB_MAX_OPEN_CONNS", "5")
	t.Setenv("AGENTGO_SERVER_DB_MAX_IDLE_CONNS", "6")
	if _, err := Load(); err == nil {
		t.Fatal("max idle greater than max open must fail")
	}
	t.Setenv("AGENTGO_SERVER_DB_MAX_OPEN_CONNS", "0")
	t.Setenv("AGENTGO_SERVER_DB_MAX_IDLE_CONNS", "1")
	if _, err := Load(); err == nil {
		t.Fatal("zero max open must fail")
	}
}

func TestDBAutoMigrateDefaultsTrueAndCanBeDisabled(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_DB_AUTO_MIGRATE", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.DBAutoMigrate {
		t.Fatal("DBAutoMigrate must default to true")
	}

	t.Setenv("AGENTGO_SERVER_DB_AUTO_MIGRATE", "false")
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.DBAutoMigrate {
		t.Fatal("DBAutoMigrate must honor explicit false")
	}
}

func TestLoginProtectionDefaultsAndValidation(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_TRUSTED_PROXIES", " 10.0.0.0/8 , 192.168.1.0/24 ")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.LoginIPBurst != 20 || cfg.LoginIPRefill != 2*time.Second ||
		cfg.LoginGlobalBurst != 200 || cfg.LoginGlobalRefill != 200*time.Millisecond ||
		cfg.LoginMaxActiveSessions != 1000 {
		t.Fatalf("unexpected login protection defaults: %+v", cfg)
	}
	if len(cfg.TrustedProxyNets) != 2 || cfg.TrustedProxyNets[0].String() != "10.0.0.0/8" {
		t.Fatalf("trusted proxy nets = %v", cfg.TrustedProxyNets)
	}
	t.Setenv("AGENTGO_SERVER_TRUSTED_PROXIES", "not-a-cidr")
	if _, err := Load(); err == nil {
		t.Fatal("invalid trusted proxy CIDR must fail")
	}
	t.Setenv("AGENTGO_SERVER_TRUSTED_PROXIES", "")
	t.Setenv("AGENTGO_SERVER_LOGIN_MAX_ACTIVE_SESSIONS", "0")
	if _, err := Load(); err == nil {
		t.Fatal("zero active login session cap must fail")
	}
}

func TestAppUpdateCheckDefaultsDisabled(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_ENABLED", "")
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL", "")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("disabled update check should load without website config: %v", err)
	}
	if cfg.AppUpdateEnabled {
		t.Fatal("update check must default to disabled")
	}
	if cfg.AppUpdateTimeout != 5*time.Second {
		t.Fatalf("update timeout = %v", cfg.AppUpdateTimeout)
	}
}

func TestAppUpdateCheckRequiresValidConnection(t *testing.T) {
	t.Setenv("AGENTGO_SERVER_DSN", "dsn")
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "0")
	t.Setenv("AGENTGO_GITHUB_CLIENT_ID", "test-client-id")
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_ENABLED", "true")
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL", "")
	if _, err := Load(); err == nil {
		t.Fatal("enabled update check without website URL must fail")
	}
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL", "http://website.example.com")
	if _, err := Load(); err == nil {
		t.Fatal("public http website URL must fail")
	}
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL", "http://agentgo-website:8080")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Docker DNS http website URL should be allowed: %v", err)
	}
	if cfg.AppUpdateWebsiteURL != "http://agentgo-website:8080" {
		t.Fatalf("website URL = %q", cfg.AppUpdateWebsiteURL)
	}
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL", "https://website.example.com/")
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AppUpdateWebsiteURL != "https://website.example.com" {
		t.Fatalf("website URL = %q", cfg.AppUpdateWebsiteURL)
	}
	t.Setenv("AGENTGO_SERVER_PRODUCTION", "1")
	t.Setenv("AGENTGO_SERVER_JWT_SECRET", "0123456789abcdef0123456789abcdef")
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL", "http://agentgo-website:8080")
	if _, err := Load(); err != nil {
		t.Fatalf("production Docker DNS http website URL should be allowed: %v", err)
	}
	t.Setenv("AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL", "http://website.example.com")
	if _, err := Load(); err == nil {
		t.Fatal("public http website URL must fail in production")
	}
}

func TestDeployExampleDefaultsToOfficialAppUpdate(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "deploy", ".env.example"))
	if err != nil {
		t.Fatal(err)
	}
	values := map[string]string{}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if key, value, ok := strings.Cut(line, "="); ok {
			values[strings.TrimSpace(key)] = strings.TrimSpace(value)
		}
	}
	if values["AGENTGO_SERVER_APP_UPDATE_ENABLED"] != "true" {
		t.Fatalf("deploy example update enabled = %q", values["AGENTGO_SERVER_APP_UPDATE_ENABLED"])
	}
	if values["AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL"] != "https://website-api.agentgo.club" {
		t.Fatalf("deploy example website URL = %q", values["AGENTGO_SERVER_APP_UPDATE_WEBSITE_URL"])
	}
}
