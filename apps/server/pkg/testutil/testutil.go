package testutil

import (
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"

	"server/config"
	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	authrepo "server/internal/auth/repo"
	"server/pkg/clock"
	"server/pkg/db"
)

const (
	// TestJWTSecret 是测试固定使用的 JWT 密钥。
	TestJWTSecret = "agentgo-test-jwt-secret-0123456789abcdef"
	// TestAccessTokenTTL 是测试固定使用的 access token 有效期。
	TestAccessTokenTTL = 15 * time.Minute
	// TestRefreshTokenTTL 是测试固定使用的 refresh token 有效期。
	TestRefreshTokenTTL = 30 * 24 * time.Hour
)

// Setup 为需要数据库的测试准备进程级单例，并在测试结束后还原可变全局。
func Setup(t *testing.T) {
	t.Helper()
	dsn := os.Getenv("AGENTGO_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("AGENTGO_TEST_MYSQL_DSN not set")
	}
	if db.DB == nil {
		if err := db.Open(dsn, db.DefaultPoolConfig()); err != nil {
			t.Fatal(err)
		}
	}
	config.Current = new(config.Config)
	authdomain.ConfigureJWT([]byte(TestJWTSecret), TestAccessTokenTTL, TestRefreshTokenTTL)
	// 避免无谓写入全局时钟，防止与仍在中继 goroutine 中的 clock.Now 读取竞争。
	if reflect.ValueOf(clock.Now).Pointer() != reflect.ValueOf(time.Now).Pointer() {
		clock.Now = time.Now
	}
	initialClock := clock.Now
	t.Cleanup(func() {
		config.Current = new(config.Config)
		authdomain.ConfigureJWT([]byte(TestJWTSecret), TestAccessTokenTTL, TestRefreshTokenTTL)
		// 只有测试改过时钟才写回，避免与残留的 relay goroutine 读 clock.Now 竞争。
		if reflect.ValueOf(clock.Now).Pointer() != reflect.ValueOf(initialClock).Pointer() {
			clock.Now = time.Now
		}
	})
}

// SeedLogin 创建用户、GitHub 身份与 daemon 会话，返回用户和 access token。
func SeedLogin(t *testing.T, email string) (*authdomain.User, string) {
	t.Helper()
	user, tokens := SeedLoginSession(t, email)
	return user, tokens.AccessToken
}

// SeedLoginSession 创建用户、GitHub 身份与 daemon 会话，返回用户和会话令牌。
func SeedLoginSession(t *testing.T, email string) (*authdomain.User, *authdomain.Tokens) {
	t.Helper()
	now := clock.Now().UnixMilli()
	user := &authdomain.User{
		Name:      email,
		CreatedAt: now,
	}
	if err := authrepo.UserRepo.Create(db.DB, user); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	identity := &authdomain.Identity{
		Provider:       authdomain.ProviderGitHub,
		ProviderUserID: uuid.NewString(),
		UserID:         user.ID,
		ProviderLogin:  email,
		ProviderEmail:  authdomain.NormalizeEmail(email),
		CreatedAt:      now,
	}
	if err := authrepo.IdentityRepo.Create(db.DB, identity); err != nil {
		t.Fatalf("seed identity: %v", err)
	}
	user.Email = authdomain.NormalizeEmail(email)
	return user, SeedDaemonSession(t, user.ID)
}

// SeedDaemonSession 为已存在的用户签发 daemon 根会话。
func SeedDaemonSession(t *testing.T, userID uint64) *authdomain.Tokens {
	t.Helper()
	return seedSession(t, userID, authapp.IssueSessionOptions{Kind: authdomain.SessionKindDaemon})
}

// SeedMobileSession 为已存在的用户签发 mobile 根会话。
func SeedMobileSession(t *testing.T, userID uint64) *authdomain.Tokens {
	t.Helper()
	return seedSession(t, userID, authapp.IssueSessionOptions{Kind: authdomain.SessionKindMobile})
}

func seedSession(t *testing.T, userID uint64, options authapp.IssueSessionOptions) *authdomain.Tokens {
	t.Helper()
	tokens, err := authapp.AuthApp.IssueSession(userID, options)
	if err != nil {
		t.Fatalf("seed session: %v", err)
	}
	return tokens
}
