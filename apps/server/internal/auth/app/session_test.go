package app_test

import (
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	authrepo "server/internal/auth/repo"
	"server/pkg/apperr"
	"server/pkg/clock"
	"server/pkg/db"
	serverpb "server/pkg/gen/server"
	"server/pkg/testutil"
	"server/pkg/tokenutil"
)

func testEmail(prefix string) string {
	return fmt.Sprintf("%s-%s@example.com", prefix, uuid.NewString())
}

func tamperToken(token string) string {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[2] == "" {
		return token + "x"
	}
	replacement := byte('A')
	if parts[2][0] == 'A' {
		replacement = 'B'
	}
	parts[2] = string(replacement) + parts[2][1:]
	return strings.Join(parts, ".")
}

func TestAuthenticateSessionAndInvalidTokens(t *testing.T) {
	testutil.Setup(t)
	user, tokens := testutil.SeedLoginSession(t, testEmail("auth-session"))

	session, err := authapp.AuthApp.AuthenticateWithSession(tokens.AccessToken)
	if err != nil {
		t.Fatal(err)
	}
	if session.UserID != user.ID || session.SessionID != tokens.SessionID ||
		session.Kind != string(authdomain.SessionKindDaemon) {
		t.Fatalf("unexpected session: %+v", session)
	}

	opaque := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	if _, err := authapp.AuthApp.AuthenticateWithSession(opaque); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("opaque bearer error = %v, want unauthenticated", err)
	}
	if _, err := authapp.AuthApp.AuthenticateWithSession(tamperToken(tokens.AccessToken)); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("tampered jwt error = %v, want unauthenticated", err)
	}
}

// TestAuthenticateSessionReadsSingleSessionQuery 固定鉴权只读取 token 行的行为：
// 用户与邮箱只在显式调用 UserByID 时加载，撤销仍然逐请求生效。
func TestAuthenticateSessionReadsSingleSessionQuery(t *testing.T) {
	testutil.Setup(t)
	_, tokens := testutil.SeedLoginSession(t, testEmail("auth-query-count"))
	queries := countQueries(t)

	session, err := authapp.AuthApp.AuthenticateWithSession(tokens.AccessToken)
	if err != nil {
		t.Fatal(err)
	}
	if got := atomic.LoadInt64(queries); got != 1 {
		t.Fatalf("AuthenticateWithSession queries = %d, want 1", got)
	}
	user, err := authapp.AuthApp.UserByID(session.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if user.Email == "" {
		t.Fatal("UserByID must hydrate the projected email")
	}

	if err := authapp.AuthApp.Logout("", tokens.SessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := authapp.AuthApp.AuthenticateWithSession(tokens.AccessToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("revoked access error = %v, want unauthenticated", err)
	}
}

func countQueries(t *testing.T) *int64 {
	t.Helper()
	var count int64
	name := "test:count_queries:" + uuid.NewString()
	if err := db.DB.Callback().Query().Before("gorm:query").Register(name, func(*gorm.DB) {
		atomic.AddInt64(&count, 1)
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = db.DB.Callback().Query().Remove(name)
	})
	return &count
}

// Scenario: accounts-auth/refresh-rotates, accounts-auth/refresh-extends-session,
// accounts-auth/refresh-retry-grace, accounts-auth/refresh-reuse-revoked
func TestRefreshRotationSlidingGraceAndReuse(t *testing.T) {
	testutil.Setup(t)
	base := time.Now()
	now := base
	clock.Now = func() time.Time { return now }
	user, first := testutil.SeedLoginSession(t, testEmail("refresh"))
	mobile := testutil.SeedMobileSession(t, user.ID)

	now = base.Add(time.Minute)
	second, err := authapp.AuthApp.Refresh(first.RefreshToken)
	if err != nil {
		t.Fatal(err)
	}
	if second.SessionID != first.SessionID || second.RefreshToken == first.RefreshToken {
		t.Fatalf("refresh must rotate within the same session: %+v", second)
	}
	if second.RefreshExpiresAt-now.UnixMilli() != testutil.TestRefreshTokenTTL.Milliseconds() {
		t.Fatalf("sliding expiry = %v, want %v", time.Duration(second.RefreshExpiresAt-now.UnixMilli())*time.Millisecond, testutil.TestRefreshTokenTTL)
	}
	firstRow, err := authrepo.TokenRepo.FindByHash(
		db.DB, tokenutil.Hash(first.RefreshToken), false,
	)
	if err != nil {
		t.Fatal(err)
	}
	if firstRow.UsedAt == 0 || firstRow.ReplacedByHash != tokenutil.Hash(second.RefreshToken) {
		t.Fatalf("first token must be marked used and linked: %+v", firstRow)
	}

	// 30 秒宽限内重用旧 token：消费后继并返回新 token，不撤销会话。
	now = base.Add(time.Minute + 10*time.Second)
	third, err := authapp.AuthApp.Refresh(first.RefreshToken)
	if err != nil {
		t.Fatalf("grace retry must succeed: %v", err)
	}
	if third.RefreshToken == second.RefreshToken {
		t.Fatal("grace retry must rotate the successor")
	}
	secondRow, err := authrepo.TokenRepo.FindByHash(
		db.DB, tokenutil.Hash(second.RefreshToken), false,
	)
	if err != nil {
		t.Fatal(err)
	}
	if secondRow.UsedAt == 0 || secondRow.ReplacedByHash != tokenutil.Hash(third.RefreshToken) {
		t.Fatalf("successor must be consumed: %+v", secondRow)
	}

	// 宽限外重用：撤销当前会话，其他会话不受影响。
	now = base.Add(time.Minute + 40*time.Second)
	if _, err := authapp.AuthApp.Refresh(first.RefreshToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_REFRESH_TOKEN_INVALID) {
		t.Fatalf("reuse outside grace error = %v, want unauthenticated", err)
	}
	if _, err := authapp.AuthApp.AuthenticateWithSession(third.AccessToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("revoked access error = %v, want unauthenticated", err)
	}
	if _, err := authapp.AuthApp.Refresh(third.RefreshToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_REFRESH_TOKEN_INVALID) {
		t.Fatalf("revoked refresh error = %v, want unauthenticated", err)
	}
	if _, err := authapp.AuthApp.Refresh(mobile.RefreshToken); err != nil {
		t.Fatalf("other session must survive reuse revocation: %v", err)
	}
	var active int64
	if err := db.DB.Raw(
		"SELECT COUNT(*) FROM access_token WHERE session_id = ? AND revoked_at = 0",
		first.SessionID,
	).Scan(&active).Error; err != nil {
		t.Fatal(err)
	}
	if active != 0 {
		t.Fatalf("active rows after reuse revocation = %d, want 0", active)
	}
}

// Scenario: accounts-auth/refresh-rejected
func TestRefreshRejectsExpiredAndRevoked(t *testing.T) {
	testutil.Setup(t)
	base := time.Now()
	now := base
	clock.Now = func() time.Time { return now }
	_, expiring := testutil.SeedLoginSession(t, testEmail("refresh-expired"))
	_, revoked := testutil.SeedLoginSession(t, testEmail("refresh-revoked"))
	if err := authapp.AuthApp.Logout(revoked.RefreshToken, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := authapp.AuthApp.Refresh(revoked.RefreshToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_REFRESH_TOKEN_INVALID) {
		t.Fatalf("revoked refresh error = %v, want unauthenticated", err)
	}
	if _, err := authapp.AuthApp.AuthenticateWithSession(revoked.AccessToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("revoked access error = %v, want unauthenticated", err)
	}

	now = base.Add(testutil.TestRefreshTokenTTL + time.Second)
	if _, err := authapp.AuthApp.Refresh(expiring.RefreshToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_REFRESH_TOKEN_INVALID) {
		t.Fatalf("expired refresh error = %v, want unauthenticated", err)
	}
	if _, err := authapp.AuthApp.AuthenticateWithSession(expiring.AccessToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("expired session access error = %v, want unauthenticated", err)
	}
}

// Scenario: accounts-auth/session-revoked-logout, accounts-auth/logout-cleanup
func TestLogoutRevokesCurrentSessionButNotMobile(t *testing.T) {
	testutil.Setup(t)
	user, daemon := testutil.SeedLoginSession(t, testEmail("logout"))
	mobile := testutil.SeedMobileSession(t, user.ID)

	if err := authapp.AuthApp.Logout(daemon.RefreshToken, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := authapp.AuthApp.AuthenticateWithSession(daemon.AccessToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("daemon access after logout = %v, want unauthenticated", err)
	}
	if _, err := authapp.AuthApp.AuthenticateWithSession(mobile.AccessToken); err != nil {
		t.Fatalf("mobile session must survive daemon logout: %v", err)
	}
	if _, err := authapp.AuthApp.Refresh(mobile.RefreshToken); err != nil {
		t.Fatalf("mobile refresh must survive daemon logout: %v", err)
	}

	// 缺省 refresh token 时按 Bearer 会话撤销。
	_, bearer := testutil.SeedLoginSession(t, testEmail("logout-bearer"))
	bearerSession, err := authapp.AuthApp.AuthenticateWithSession(bearer.AccessToken)
	if err != nil {
		t.Fatal(err)
	}
	if err := authapp.AuthApp.Logout("", bearerSession.SessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := authapp.AuthApp.AuthenticateWithSession(bearer.AccessToken); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("bearer logout error = %v, want unauthenticated", err)
	}
}

func TestTokenRepositoryTimestampsUseUnixMilliseconds(t *testing.T) {
	testutil.Setup(t)
	created := time.Date(2099, 2, 3, 4, 5, 6, 789_000_000, time.UTC).UnixMilli()
	expires := created + testutil.TestRefreshTokenTTL.Milliseconds()
	sessionID := uuid.NewString()
	oldHash := tokenutil.Hash(uuid.NewString())
	if err := authrepo.TokenRepo.Create(db.DB, &authdomain.Session{
		TokenHash: oldHash,
		SessionID: sessionID,
		UserID:    1,
		Kind:      authdomain.SessionKindDaemon,
		CreatedAt: created,
		UpdatedAt: created,
		ExpiresAt: expires,
	}); err != nil {
		t.Fatal(err)
	}

	type timestamps struct {
		CreatedAt int64
		UpdatedAt int64
		ExpiresAt int64
		UsedAt    int64
		RevokedAt int64
	}
	read := func(tokenHash string) timestamps {
		t.Helper()
		var row timestamps
		if err := db.DB.Raw(
			"SELECT created_at, updated_at, expires_at, used_at, revoked_at FROM access_token WHERE token_hash = ?",
			tokenHash,
		).Scan(&row).Error; err != nil {
			t.Fatal(err)
		}
		return row
	}

	row := read(oldHash)
	if row.CreatedAt != created || row.UpdatedAt != created ||
		row.ExpiresAt != expires || row.UsedAt != 0 || row.RevokedAt != 0 {
		t.Fatalf("created row timestamps = %+v", row)
	}

	used := created + 1500
	newHash := tokenutil.Hash(uuid.NewString())
	if err := authrepo.TokenRepo.Create(db.DB, &authdomain.Session{
		TokenHash: newHash,
		SessionID: sessionID,
		UserID:    1,
		Kind:      authdomain.SessionKindDaemon,
		CreatedAt: used,
		UpdatedAt: used,
		ExpiresAt: used + testutil.TestRefreshTokenTTL.Milliseconds(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := authrepo.TokenRepo.MarkUsed(db.DB, oldHash, used, newHash); err != nil {
		t.Fatal(err)
	}
	oldRow := read(oldHash)
	if oldRow.UsedAt != used || oldRow.UpdatedAt != used || oldRow.RevokedAt != 0 {
		t.Fatalf("used row timestamps = %+v", oldRow)
	}
	newRow := read(newHash)
	wantExpiry := used + testutil.TestRefreshTokenTTL.Milliseconds()
	if newRow.CreatedAt != used || newRow.UpdatedAt != used || newRow.ExpiresAt != wantExpiry {
		t.Fatalf("replacement row timestamps = %+v", newRow)
	}

	revoked := used + 2500
	if _, err := authrepo.TokenRepo.RevokeSessions(db.DB, sessionID, "test", revoked); err != nil {
		t.Fatal(err)
	}
	for _, hash := range []string{oldHash, newHash} {
		revokedRow := read(hash)
		if revokedRow.RevokedAt != revoked || revokedRow.UpdatedAt != revoked {
			t.Fatalf("revoked row timestamps = %+v", revokedRow)
		}
	}
}
