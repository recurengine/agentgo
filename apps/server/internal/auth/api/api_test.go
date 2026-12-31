package api_test

import (
	"context"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/google/uuid"
	"google.golang.org/grpc"

	"server/config"
	authapi "server/internal/auth/api"
	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	"server/internal/auth/provider"
	"server/pkg/connectx"
	serverpb "server/pkg/gen/server"
	serverconnect "server/pkg/gen/server/serverconnect"
	"server/pkg/testutil"
)

type fakeProvider struct {
	id    string
	email string
}

type countingProvider struct {
	fakeProvider
	startCalls int
}

func (f *countingProvider) StartDeviceFlow(ctx context.Context, scopes []string) (provider.DeviceFlow, error) {
	f.startCalls++
	return f.fakeProvider.StartDeviceFlow(ctx, scopes)
}

func (fakeProvider) ID() authdomain.ProviderID { return authdomain.ProviderGitHub }

func (fakeProvider) Scopes(orgRestricted bool) []string {
	if orgRestricted {
		return []string{"read:user", "user:email", "read:org"}
	}
	return []string{"read:user", "user:email"}
}

func (fakeProvider) StartDeviceFlow(context.Context, []string) (provider.DeviceFlow, error) {
	return provider.DeviceFlow{
		DeviceCode:      "device-code",
		UserCode:        "ABCD-EFGH",
		VerificationURI: "https://github.com/login/device",
		ExpiresIn:       15 * time.Minute,
		Interval:        5 * time.Second,
	}, nil
}

func (fakeProvider) PollDeviceToken(context.Context, string) (provider.TokenPoll, error) {
	return provider.TokenPoll{Kind: provider.PollAuthorized, AccessToken: "gh-token"}, nil
}

func (f fakeProvider) FetchIdentity(context.Context, string) (provider.Identity, error) {
	return provider.Identity{ProviderUserID: f.id, Login: "octocat", Name: "Octo Cat"}, nil
}

func (f fakeProvider) FetchVerifiedEmail(context.Context, string) (string, error) {
	return f.email, nil
}

func (fakeProvider) IsOrgMember(context.Context, string, string, string) (bool, error) {
	return true, nil
}

func newServer(t *testing.T) (*httptest.Server, func(token string) serverconnect.AuthServiceClient) {
	t.Helper()
	server := testutil.NewRPCServer(t, func(registrar grpc.ServiceRegistrar) {
		serverpb.RegisterAuthServiceServer(registrar, authapi.AuthAPI)
	}, connectx.LocaleInterceptor, connectx.ErrorInterceptor, authapi.Interceptor)
	client := func(token string) serverconnect.AuthServiceClient {
		options := []connect.ClientOption{}
		if token != "" {
			options = append(options, connect.WithInterceptors(connect.UnaryInterceptorFunc(
				func(next connect.UnaryFunc) connect.UnaryFunc {
					return func(ctx context.Context, request connect.AnyRequest) (connect.AnyResponse, error) {
						request.Header().Set("Authorization", "Bearer "+token)
						return next(ctx, request)
					}
				},
			)))
		}
		return serverconnect.NewAuthServiceClient(server.Client(), server.URL, options...)
	}
	return server, client
}

// Scenario: server-localization/accept-language-match
func TestUnauthenticatedErrorLocalized(t *testing.T) {
	authdomain.ConfigureJWT([]byte(testutil.TestJWTSecret), testutil.TestAccessTokenTTL, testutil.TestRefreshTokenTTL)
	server, _ := newServer(t)
	client := serverconnect.NewAuthServiceClient(
		server.Client(),
		server.URL,
		connect.WithInterceptors(connect.UnaryInterceptorFunc(
			func(next connect.UnaryFunc) connect.UnaryFunc {
				return func(ctx context.Context, request connect.AnyRequest) (connect.AnyResponse, error) {
					request.Header().Set("Accept-Language", "zh-CN")
					return next(ctx, request)
				}
			},
		)),
	)
	_, err := client.GetUser(context.Background(), connect.NewRequest(&serverpb.GetUserRequest{}))
	detail := testutil.ServerError(t, err)
	if detail.GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED {
		t.Fatalf("code = %v", detail.GetCode())
	}
	if detail.GetMessage() != "未认证或会话已失效" {
		t.Fatalf("message = %q", detail.GetMessage())
	}
}

// Scenario: accounts-auth/github-login-authorized
func TestLoginAndPollLoginPublicFlow(t *testing.T) {
	testutil.Setup(t)
	authapp.ResetProviders()
	fake := fakeProvider{
		id:    uuid.NewString(),
		email: fmt.Sprintf("api-%s@example.com", uuid.NewString()),
	}
	authapp.RegisterProvider(fake)
	t.Cleanup(authapp.ResetProviders)
	config.Current = &config.Config{GitHubClientID: "test-client"}

	_, client := newServer(t)
	ctx := context.Background()
	login, err := client("").Login(ctx, connect.NewRequest(&serverpb.LoginRequest{
		Provider: serverpb.LoginProvider_LOGIN_PROVIDER_GITHUB,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if login.Msg.UserCode != "ABCD-EFGH" || login.Msg.LoginSessionId == "" {
		t.Fatalf("unexpected login reply: %+v", login.Msg)
	}
	poll, err := client("").PollLogin(ctx, connect.NewRequest(&serverpb.PollLoginRequest{
		LoginSessionId: login.Msg.LoginSessionId,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if poll.Msg.Status != serverpb.LoginStatus_LOGIN_STATUS_AUTHORIZED ||
		poll.Msg.Tokens == nil || poll.Msg.Tokens.AccessToken == "" || poll.Msg.Tokens.RefreshToken == "" {
		t.Fatalf("unexpected poll reply: %+v", poll.Msg)
	}
	if poll.Msg.User == nil || poll.Msg.User.Email != fake.email {
		t.Fatalf("unexpected user: %+v", poll.Msg.User)
	}
	userReply, err := client(poll.Msg.Tokens.AccessToken).GetUser(ctx, connect.NewRequest(&serverpb.GetUserRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	if userReply.Msg.User.Id != poll.Msg.User.Id ||
		userReply.Msg.User.Email != fake.email ||
		userReply.Msg.User.Name != "Octo Cat" {
		t.Fatalf(
			"GetUser user = %+v, want id=%d email=%q name=%q",
			userReply.Msg.User, poll.Msg.User.Id, fake.email, "Octo Cat",
		)
	}
	if _, err := client("").GetUser(ctx, connect.NewRequest(&serverpb.GetUserRequest{})); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED {
		t.Fatalf("unauthenticated GetUser error = %v", err)
	}
}

// Scenarios: accounts-auth/refresh-rotates, accounts-auth/session-revoked-logout
func TestRefreshAndLogoutRPC(t *testing.T) {
	testutil.Setup(t)
	_, tokens := testutil.SeedLoginSession(t, fmt.Sprintf("rpc-%s@example.com", uuid.NewString()))
	_, client := newServer(t)
	ctx := context.Background()

	if _, err := client(tokens.AccessToken).GetUser(ctx, connect.NewRequest(&serverpb.GetUserRequest{})); err != nil {
		t.Fatal(err)
	}
	refreshed, err := client("").Refresh(ctx, connect.NewRequest(&serverpb.RefreshRequest{
		RefreshToken: tokens.RefreshToken,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if refreshed.Msg.Tokens == nil || refreshed.Msg.Tokens.AccessToken == "" ||
		refreshed.Msg.Tokens.RefreshToken == "" ||
		refreshed.Msg.Tokens.RefreshToken == tokens.RefreshToken {
		t.Fatalf("unexpected refresh reply: %+v", refreshed.Msg)
	}
	if _, err := client(refreshed.Msg.Tokens.AccessToken).GetUser(
		ctx, connect.NewRequest(&serverpb.GetUserRequest{}),
	); err != nil {
		t.Fatalf("refreshed access token must authenticate: %v", err)
	}
	if _, err := client("").Logout(ctx, connect.NewRequest(&serverpb.LogoutRequest{
		RefreshToken: refreshed.Msg.Tokens.RefreshToken,
	})); err != nil {
		t.Fatal(err)
	}
	if _, err := client(refreshed.Msg.Tokens.AccessToken).GetUser(
		ctx, connect.NewRequest(&serverpb.GetUserRequest{}),
	); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED {
		t.Fatalf("access after logout error = %v, want unauthenticated", err)
	}
	if _, err := client("").Refresh(ctx, connect.NewRequest(&serverpb.RefreshRequest{
		RefreshToken: refreshed.Msg.Tokens.RefreshToken,
	})); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_REFRESH_TOKEN_INVALID {
		t.Fatalf("refresh after logout error = %v, want unauthenticated", err)
	}
}

func TestLogoutByBearerAndInvalidJWT(t *testing.T) {
	testutil.Setup(t)
	_, tokens := testutil.SeedLoginSession(t, fmt.Sprintf("bearer-%s@example.com", uuid.NewString()))
	_, client := newServer(t)
	ctx := context.Background()

	if _, err := client("opaque-token").GetUser(
		ctx, connect.NewRequest(&serverpb.GetUserRequest{}),
	); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED {
		t.Fatalf("opaque bearer error = %v, want unauthenticated", err)
	}
	if _, err := client(tokens.AccessToken).Logout(
		ctx, connect.NewRequest(&serverpb.LogoutRequest{}),
	); err != nil {
		t.Fatal(err)
	}
	if _, err := client(tokens.AccessToken).GetUser(
		ctx, connect.NewRequest(&serverpb.GetUserRequest{}),
	); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED {
		t.Fatalf("bearer logout error = %v, want unauthenticated", err)
	}
}

// Scenarios: accounts-auth/github-unconfigured, github-unknown-provider
func TestLoginErrors(t *testing.T) {
	testutil.Setup(t)
	authapp.ResetProviders()
	t.Cleanup(authapp.ResetProviders)
	config.Current = &config.Config{}

	_, client := newServer(t)
	ctx := context.Background()
	if _, err := client("").Login(ctx, connect.NewRequest(&serverpb.LoginRequest{
		Provider: serverpb.LoginProvider_LOGIN_PROVIDER_GITHUB,
	})); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_NOT_CONFIGURED {
		t.Fatalf("unconfigured error = %v", err)
	}
	if _, err := client("").Login(ctx, connect.NewRequest(&serverpb.LoginRequest{
		Provider: serverpb.LoginProvider(99),
	})); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT {
		t.Fatalf("unknown provider error = %v", err)
	}
}

// Scenario: accounts-auth/login-rate-limited
func TestLoginRateLimitStopsBeforeProvider(t *testing.T) {
	testutil.Setup(t)
	authapp.ResetProviders()
	fake := &countingProvider{fakeProvider: fakeProvider{
		id:    uuid.NewString(),
		email: fmt.Sprintf("limited-%s@example.com", uuid.NewString()),
	}}
	authapp.RegisterProvider(fake)
	t.Cleanup(authapp.ResetProviders)
	config.Current = &config.Config{GitHubClientID: "test-client"}

	authapi.ResetLoginRateLimit()
	t.Cleanup(authapi.ResetLoginRateLimit)
	authapi.ConfigureLoginRateLimit(authapi.LoginRateLimitConfig{
		IPBurst:      1,
		IPRefill:     time.Hour,
		GlobalBurst:  1,
		GlobalRefill: time.Hour,
	})

	_, client := newServer(t)
	ctx := context.Background()
	if _, err := client("").Login(ctx, connect.NewRequest(&serverpb.LoginRequest{
		Provider: serverpb.LoginProvider_LOGIN_PROVIDER_GITHUB,
	})); err != nil {
		t.Fatalf("first login: %v", err)
	}
	_, err := client("").Login(ctx, connect.NewRequest(&serverpb.LoginRequest{
		Provider: serverpb.LoginProvider_LOGIN_PROVIDER_GITHUB,
	}))
	detail := testutil.ServerError(t, err)
	if detail.GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_TOO_MANY_REQUESTS {
		t.Fatalf("error code = %v", detail.GetCode())
	}
	if fake.startCalls != 1 {
		t.Fatalf("provider StartDeviceFlow calls = %d, want 1", fake.startCalls)
	}
}
