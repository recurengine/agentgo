package app_test

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"server/config"
	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	"server/internal/auth/provider"
	authrepo "server/internal/auth/repo"
	"server/pkg/apperr"
	"server/pkg/clock"
	"server/pkg/db"
	serverpb "server/pkg/gen/server"
	"server/pkg/testutil"
	"server/pkg/tokenutil"
)

type fakeProvider struct {
	flow        provider.DeviceFlow
	flowErr     error
	polls       []provider.TokenPoll
	pollErr     error
	identity    provider.Identity
	identityErr error
	email       string
	emailErr    error
	orgMember   bool
	orgErr      error

	scopes     []string
	startCalls int
	pollCalls  int
	emailCalls int
	orgCalls   int
}

func newFakeProvider() *fakeProvider {
	return &fakeProvider{
		flow: provider.DeviceFlow{
			DeviceCode:      "device-code",
			UserCode:        "ABCD-EFGH",
			VerificationURI: "https://github.com/login/device",
			ExpiresIn:       15 * time.Minute,
			Interval:        5 * time.Second,
		},
		identity: provider.Identity{
			ProviderUserID: uuid.NewString(),
			Login:          "octocat",
			Name:           "Octo Cat",
		},
		email:     fmt.Sprintf("octo-%s@example.com", uuid.NewString()),
		orgMember: true,
	}
}

func (f *fakeProvider) ID() authdomain.ProviderID { return authdomain.ProviderGitHub }

func (f *fakeProvider) Scopes(orgRestricted bool) []string {
	scopes := []string{"read:user", "user:email"}
	if orgRestricted {
		scopes = append(scopes, "read:org")
	}
	return scopes
}

func (f *fakeProvider) StartDeviceFlow(_ context.Context, scopes []string) (provider.DeviceFlow, error) {
	f.startCalls++
	f.scopes = scopes
	return f.flow, f.flowErr
}

func (f *fakeProvider) PollDeviceToken(_ context.Context, _ string) (provider.TokenPoll, error) {
	f.pollCalls++
	if f.pollErr != nil {
		return provider.TokenPoll{}, f.pollErr
	}
	index := f.pollCalls - 1
	if index < len(f.polls) {
		return f.polls[index], nil
	}
	if len(f.polls) == 0 {
		return provider.TokenPoll{Kind: provider.PollPending}, nil
	}
	return f.polls[len(f.polls)-1], nil
}

func (f *fakeProvider) FetchIdentity(_ context.Context, _ string) (provider.Identity, error) {
	return f.identity, f.identityErr
}

func (f *fakeProvider) FetchVerifiedEmail(_ context.Context, _ string) (string, error) {
	f.emailCalls++
	return f.email, f.emailErr
}

func (f *fakeProvider) IsOrgMember(_ context.Context, _, _, _ string) (bool, error) {
	f.orgCalls++
	return f.orgMember, f.orgErr
}

func setupGitHub(t *testing.T, fake *fakeProvider, allowedOrg string) {
	t.Helper()
	testutil.Setup(t)
	authapp.ResetProviders()
	authapp.RegisterProvider(fake)
	config.Current = &config.Config{
		GitHubClientID:   "test-client",
		GitHubAllowedOrg: allowedOrg,
	}
	t.Cleanup(authapp.ResetProviders)
}

func startLogin(t *testing.T) *authapp.LoginStart {
	t.Helper()
	start, err := authapp.AuthApp.Login(context.Background(), authdomain.ProviderGitHub)
	if err != nil {
		t.Fatal(err)
	}
	return start
}

func pollLogin(t *testing.T, sessionID string) *authapp.LoginResult {
	t.Helper()
	result, err := authapp.AuthApp.PollLogin(context.Background(), sessionID)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

// Scenarios: accounts-auth/github-login-start, github-login-authorized, github-login-session-single-use, github-secrets-not-logged
func TestGitHubAuthorizedCreatesUserAndToken(t *testing.T) {
	fake := newFakeProvider()
	fake.polls = []provider.TokenPoll{{Kind: provider.PollAuthorized, AccessToken: "gh-access-token"}}
	setupGitHub(t, fake, "")

	start := startLogin(t)
	if start.SessionID == "" || start.UserCode != "ABCD-EFGH" || start.VerificationURI == "" {
		t.Fatalf("unexpected start result: %+v", start)
	}
	if fake.startCalls != 1 || len(fake.scopes) != 2 {
		t.Fatalf("unexpected scopes: %v", fake.scopes)
	}

	result := pollLogin(t, start.SessionID)
	if result.Status != authdomain.LoginStatusAuthorized {
		t.Fatalf("status = %v, want authorized", result.Status)
	}
	if result.User == nil || result.User.Email != fake.email || result.User.Name != "Octo Cat" {
		t.Fatalf("unexpected user: %+v", result.User)
	}
	if result.Tokens == nil || result.Tokens.AccessToken == "" || result.Tokens.RefreshToken == "" {
		t.Fatalf("unexpected tokens: %+v", result.Tokens)
	}
	authenticated, err := authapp.AuthApp.AuthenticateWithSession(result.Tokens.AccessToken)
	if err != nil || authenticated.UserID != result.User.ID {
		t.Fatalf("authenticate failed: %+v %v", authenticated, err)
	}

	if _, err := authapp.AuthApp.PollLogin(context.Background(), start.SessionID); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_SESSION_INVALID) {
		t.Fatalf("second poll error = %v, want unauthenticated", err)
	}

	var sessionCount int64
	if err := db.DB.Raw("SELECT COUNT(*) FROM login_session WHERE session_hash = ?", tokenutil.Hash(start.SessionID)).
		Scan(&sessionCount).Error; err != nil {
		t.Fatal(err)
	}
	if sessionCount != 0 {
		t.Fatalf("login_session rows = %d, want 0", sessionCount)
	}

	var providerEmail sql.NullString
	if err := db.DB.Raw(
		"SELECT provider_email FROM user_identity WHERE provider = ? AND provider_user_id = ?",
		uint8(authdomain.ProviderGitHub), fake.identity.ProviderUserID,
	).Scan(&providerEmail).Error; err != nil {
		t.Fatal(err)
	}
	if !providerEmail.Valid || providerEmail.String != fake.email {
		t.Fatalf("provider email = %+v", providerEmail)
	}

	var tokenHash, sessionID, kind string
	if err := db.DB.Raw(
		"SELECT token_hash, session_id, kind FROM access_token WHERE user_id = ?",
		result.User.ID,
	).Row().Scan(&tokenHash, &sessionID, &kind); err != nil {
		t.Fatal(err)
	}
	if tokenHash != tokenutil.Hash(result.Tokens.RefreshToken) || len(tokenHash) != 64 {
		t.Fatalf("refresh token must be stored hashed, hash=%q", tokenHash)
	}
	if tokenHash == result.Tokens.AccessToken || tokenHash == result.Tokens.RefreshToken {
		t.Fatal("access token must not be stored as plaintext")
	}
	if sessionID != result.Tokens.SessionID || kind != string(authdomain.SessionKindDaemon) {
		t.Fatalf("unexpected session row: session=%q kind=%q", sessionID, kind)
	}

	var emailColumnCount int64
	if err := db.DB.Raw(
		"SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'email'",
	).Scan(&emailColumnCount).Error; err != nil {
		t.Fatal(err)
	}
	if emailColumnCount != 0 {
		t.Fatalf("user.email column must not exist")
	}
}

// Scenario: accounts-auth/github-no-email
func TestGitHubLoginWithoutVerifiedEmail(t *testing.T) {
	fake := newFakeProvider()
	fake.email = ""
	fake.polls = []provider.TokenPoll{{Kind: provider.PollAuthorized, AccessToken: "gh-token"}}
	setupGitHub(t, fake, "")

	start := startLogin(t)
	result := pollLogin(t, start.SessionID)
	if result.Status != authdomain.LoginStatusAuthorized || result.User == nil {
		t.Fatalf("unexpected result: %+v", result)
	}
	if result.User.Email != "" {
		t.Fatalf("user email = %q, want empty", result.User.Email)
	}
	var providerEmail sql.NullString
	if err := db.DB.Raw(
		"SELECT provider_email FROM user_identity WHERE provider = ? AND provider_user_id = ?",
		uint8(authdomain.ProviderGitHub), fake.identity.ProviderUserID,
	).Scan(&providerEmail).Error; err != nil {
		t.Fatal(err)
	}
	if providerEmail.Valid {
		t.Fatalf("provider_email = %q, want NULL", providerEmail.String)
	}
}

// Scenario: accounts-auth/github-identity-link
func TestGitHubIdentityLinkAndAmbiguity(t *testing.T) {
	email := fmt.Sprintf("link-%s@example.com", uuid.NewString())
	fake := newFakeProvider()
	fake.email = email
	fake.polls = []provider.TokenPoll{{Kind: provider.PollAuthorized, AccessToken: "gh-token"}}
	setupGitHub(t, fake, "")
	seeded, _ := testutil.SeedLogin(t, email)

	start := startLogin(t)
	linked := pollLogin(t, start.SessionID)
	if linked.Status != authdomain.LoginStatusAuthorized || linked.User.ID != seeded.ID {
		t.Fatalf("linked user = %+v, want %d", linked.User, seeded.ID)
	}
}

// Scenario: accounts-auth/github-identity-link
func TestGitHubIdentityAmbiguousEmailCreatesNewUser(t *testing.T) {
	email := fmt.Sprintf("shared-%s@example.com", uuid.NewString())
	fake := newFakeProvider()
	fake.email = email
	fake.polls = []provider.TokenPoll{{Kind: provider.PollAuthorized, AccessToken: "gh-token"}}
	setupGitHub(t, fake, "")
	first, _ := testutil.SeedLogin(t, email)
	second, _ := testutil.SeedLogin(t, email)

	start := startLogin(t)
	result := pollLogin(t, start.SessionID)
	if result.Status != authdomain.LoginStatusAuthorized || result.User == nil {
		t.Fatalf("unexpected result: %+v", result)
	}
	if result.User.ID == first.ID || result.User.ID == second.ID {
		t.Fatalf("ambiguous email must not auto-merge; got %d", result.User.ID)
	}
}

// Scenarios: accounts-auth/github-login-pending, github-login-slow-down
func TestGitHubPendingSlowDownAndThrottle(t *testing.T) {
	fake := newFakeProvider()
	fake.polls = []provider.TokenPoll{
		{Kind: provider.PollPending},
		{Kind: provider.PollSlowDown, Interval: 10 * time.Second},
	}
	setupGitHub(t, fake, "")
	now := time.Now()
	clock.Now = func() time.Time { return now }

	start := startLogin(t)
	first := pollLogin(t, start.SessionID)
	if first.Status != authdomain.LoginStatusPending || fake.pollCalls != 1 {
		t.Fatalf("first poll = %+v calls=%d", first, fake.pollCalls)
	}
	second := pollLogin(t, start.SessionID)
	if second.Status != authdomain.LoginStatusPending || fake.pollCalls != 1 {
		t.Fatalf("throttled poll = %+v calls=%d", second, fake.pollCalls)
	}

	now = now.Add(time.Duration(start.IntervalSeconds)*time.Second + time.Second)
	third := pollLogin(t, start.SessionID)
	if third.Status != authdomain.LoginStatusSlowDown || third.IntervalSeconds != 10 || fake.pollCalls != 2 {
		t.Fatalf("slow_down poll = %+v calls=%d", third, fake.pollCalls)
	}
}

// Scenarios: accounts-auth/github-login-expired, github-login-denied
func TestGitHubExpiredAndDenied(t *testing.T) {
	t.Run("expired", func(t *testing.T) {
		fake := newFakeProvider()
		fake.polls = []provider.TokenPoll{{Kind: provider.PollExpired}}
		setupGitHub(t, fake, "")
		start := startLogin(t)
		result := pollLogin(t, start.SessionID)
		if result.Status != authdomain.LoginStatusExpired {
			t.Fatalf("status = %v, want expired", result.Status)
		}
	})

	t.Run("denied", func(t *testing.T) {
		fake := newFakeProvider()
		fake.polls = []provider.TokenPoll{{Kind: provider.PollDenied}}
		setupGitHub(t, fake, "")
		start := startLogin(t)
		result := pollLogin(t, start.SessionID)
		if result.Status != authdomain.LoginStatusDenied {
			t.Fatalf("status = %v, want denied", result.Status)
		}
		var identityCount int64
		if err := db.DB.Raw(
			"SELECT COUNT(*) FROM user_identity WHERE provider = ? AND provider_user_id = ?",
			uint8(authdomain.ProviderGitHub), fake.identity.ProviderUserID,
		).Scan(&identityCount).Error; err != nil {
			t.Fatal(err)
		}
		if identityCount != 0 {
			t.Fatalf("denied login created identity")
		}
	})
}

// Scenario: accounts-auth/github-login-expired
func TestGitHubSessionExpiry(t *testing.T) {
	fake := newFakeProvider()
	setupGitHub(t, fake, "")
	now := time.Now()
	clock.Now = func() time.Time { return now }
	start := startLogin(t)
	now = time.UnixMilli(start.ExpiresAt).Add(time.Second)
	result := pollLogin(t, start.SessionID)
	if result.Status != authdomain.LoginStatusExpired {
		t.Fatalf("status = %v, want expired", result.Status)
	}
	if fake.pollCalls != 0 {
		t.Fatalf("expired session must not poll provider")
	}
}

// Scenarios: accounts-auth/github-org-allowed, github-org-denied
func TestGitHubOrgRestriction(t *testing.T) {
	t.Run("allowed", func(t *testing.T) {
		fake := newFakeProvider()
		fake.polls = []provider.TokenPoll{{Kind: provider.PollAuthorized, AccessToken: "gh-token"}}
		setupGitHub(t, fake, "acme")
		start := startLogin(t)
		if !contains(fake.scopes, "read:org") {
			t.Fatalf("scopes = %v, want read:org", fake.scopes)
		}
		result := pollLogin(t, start.SessionID)
		if result.Status != authdomain.LoginStatusAuthorized || fake.orgCalls != 1 {
			t.Fatalf("result = %+v orgCalls=%d", result, fake.orgCalls)
		}
	})

	t.Run("denied", func(t *testing.T) {
		fake := newFakeProvider()
		fake.orgMember = false
		fake.polls = []provider.TokenPoll{{Kind: provider.PollAuthorized, AccessToken: "gh-token"}}
		setupGitHub(t, fake, "acme")
		start := startLogin(t)
		result := pollLogin(t, start.SessionID)
		if result.Status != authdomain.LoginStatusOrgNotAllowed {
			t.Fatalf("status = %v, want org_not_allowed", result.Status)
		}
		if result.User != nil || result.Tokens != nil {
			t.Fatalf("org denial must not issue user/token: %+v", result)
		}
	})
}

// Scenarios: accounts-auth/github-unconfigured, github-unknown-provider
func TestGitHubLoginUnconfiguredAndUnknownProvider(t *testing.T) {
	testutil.Setup(t)
	authapp.ResetProviders()
	t.Cleanup(authapp.ResetProviders)
	config.Current = &config.Config{}
	if _, err := authapp.AuthApp.Login(context.Background(), authdomain.ProviderGitHub); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_NOT_CONFIGURED) {
		t.Fatalf("unconfigured error = %v, want failed precondition", err)
	}
	if _, err := authapp.AuthApp.Login(context.Background(), authdomain.ProviderID(99)); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("unknown provider error = %v, want invalid argument", err)
	}
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

// Scenario: accounts-auth/login-session-cap
func TestLoginRejectsAtActiveSessionCapBeforeProvider(t *testing.T) {
	fake := newFakeProvider()
	setupGitHub(t, fake, "")
	active, err := authrepo.LoginSessionRepo.CountActive(db.DB, clock.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	config.Current.LoginMaxActiveSessions = int(active) + 1

	if _, err := authapp.AuthApp.Login(context.Background(), authdomain.ProviderGitHub); err != nil {
		t.Fatalf("login under cap: %v", err)
	}
	_, err = authapp.AuthApp.Login(context.Background(), authdomain.ProviderGitHub)
	if !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_TOO_MANY_REQUESTS) {
		t.Fatalf("login over cap error = %v", err)
	}
	if fake.startCalls != 1 {
		t.Fatalf("provider StartDeviceFlow calls = %d, want 1", fake.startCalls)
	}
}

// captureLogs 捕获默认 slog 输出，并在测试结束后还原。
func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	previous := slog.Default()
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &buf
}

// Scenario: accounts-auth/github-transient-poll-pending
func TestGitHubPollTransientFailureStaysPending(t *testing.T) {
	fake := newFakeProvider()
	setupGitHub(t, fake, "")
	now := time.Now()
	clock.Now = func() time.Time { return now }
	logs := captureLogs(t)

	start := startLogin(t)
	fake.pollErr = errors.New("github request failed: dial tcp 20.205.243.166:443: i/o timeout")
	result := pollLogin(t, start.SessionID)
	if result.Status != authdomain.LoginStatusPending || result.IntervalSeconds != start.IntervalSeconds {
		t.Fatalf("transient poll = %+v", result)
	}
	if result.Tokens != nil || result.User != nil {
		t.Fatalf("pending poll must not issue tokens: %+v", result)
	}
	if fake.pollCalls != 1 {
		t.Fatalf("provider poll calls = %d, want 1", fake.pollCalls)
	}
	var sessionCount int64
	if err := db.DB.Raw("SELECT COUNT(*) FROM login_session WHERE session_hash = ?", tokenutil.Hash(start.SessionID)).
		Scan(&sessionCount).Error; err != nil {
		t.Fatal(err)
	}
	if sessionCount != 1 {
		t.Fatalf("login_session rows = %d, want 1", sessionCount)
	}

	// 未到轮询间隔前的轮询被节流，不会再次请求 provider。
	throttled := pollLogin(t, start.SessionID)
	if throttled.Status != authdomain.LoginStatusPending || fake.pollCalls != 1 {
		t.Fatalf("throttled poll = %+v calls=%d", throttled, fake.pollCalls)
	}

	now = now.Add(time.Duration(start.IntervalSeconds)*time.Second + time.Second)
	fake.pollErr = nil
	fake.polls = []provider.TokenPoll{{Kind: provider.PollAuthorized, AccessToken: "gh-access-token"}}
	authorized := pollLogin(t, start.SessionID)
	if authorized.Status != authdomain.LoginStatusAuthorized || authorized.Tokens == nil {
		t.Fatalf("authorized poll = %+v", authorized)
	}

	text := logs.String()
	if !strings.Contains(text, "i/o timeout") {
		t.Fatalf("log missing underlying error: %s", text)
	}
	if strings.Contains(text, "device-code") || strings.Contains(text, "gh-access-token") || strings.Contains(text, start.SessionID) {
		t.Fatalf("log leaked sensitive value: %s", text)
	}
}

// Scenario: accounts-auth/github-failure-logged
func TestGitHubProviderFailuresAreLoggedWithoutSecrets(t *testing.T) {
	t.Run("start device flow", func(t *testing.T) {
		fake := newFakeProvider()
		fake.flowErr = errors.New("github request failed: dial tcp 20.205.243.166:443: i/o timeout")
		setupGitHub(t, fake, "")
		logs := captureLogs(t)

		_, err := authapp.AuthApp.Login(context.Background(), authdomain.ProviderGitHub)
		if !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_UNAVAILABLE) {
			t.Fatalf("error = %v, want provider unavailable", err)
		}
		text := logs.String()
		if !strings.Contains(text, "i/o timeout") {
			t.Fatalf("log missing underlying error: %s", text)
		}
	})

	t.Run("fetch identity", func(t *testing.T) {
		fake := newFakeProvider()
		fake.polls = []provider.TokenPoll{{Kind: provider.PollAuthorized, AccessToken: "gh-access-token"}}
		fake.identityErr = errors.New("github request failed: read tcp: connection reset by peer")
		setupGitHub(t, fake, "")
		logs := captureLogs(t)

		start := startLogin(t)
		_, err := authapp.AuthApp.PollLogin(context.Background(), start.SessionID)
		if !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_UNAVAILABLE) {
			t.Fatalf("error = %v, want provider unavailable", err)
		}
		text := logs.String()
		if !strings.Contains(text, "connection reset by peer") {
			t.Fatalf("log missing underlying error: %s", text)
		}
		if strings.Contains(text, "gh-access-token") || strings.Contains(text, "device-code") || strings.Contains(text, start.SessionID) {
			t.Fatalf("log leaked sensitive value: %s", text)
		}
	})
}
