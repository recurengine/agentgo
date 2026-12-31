package api

import (
	"context"

	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
	"server/pkg/md"
)

// AuthAPI 是用户登录入站适配器的进程级单例。
var AuthAPI = new(authAPI)

type authAPI struct {
	serverpb.UnimplementedAuthServiceServer
}

func (h *authAPI) Login(ctx context.Context, request *serverpb.LoginRequest) (*serverpb.LoginReply, error) {
	providerID, err := fromProtoLoginProvider(request.Provider)
	if err != nil {
		return nil, err
	}
	start, err := authapp.AuthApp.Login(ctx, providerID)
	if err != nil {
		return nil, err
	}
	return &serverpb.LoginReply{
		LoginSessionId:  start.SessionID,
		UserCode:        start.UserCode,
		VerificationUri: start.VerificationURI,
		ExpiresAt:     start.ExpiresAt,
		IntervalSeconds: int32(start.IntervalSeconds),
	}, nil
}

func (h *authAPI) PollLogin(ctx context.Context, request *serverpb.PollLoginRequest) (*serverpb.PollLoginReply, error) {
	result, err := authapp.AuthApp.PollLogin(ctx, request.LoginSessionId)
	if err != nil {
		return nil, err
	}
	reply := &serverpb.PollLoginReply{
		Status:          toProtoLoginStatus(result.Status),
		IntervalSeconds: int32(result.IntervalSeconds),
	}
	if result.User != nil {
		reply.User = ToProtoUser(result.User)
	}
	reply.Tokens = ToProtoSessionTokens(result.Tokens)
	return reply, nil
}

func (h *authAPI) Logout(ctx context.Context, request *serverpb.LogoutRequest) (*serverpb.LogoutReply, error) {
	bearerSessionID := ""
	if session := md.GetSession(ctx); session != nil {
		bearerSessionID = session.SessionID
	}
	if err := authapp.AuthApp.Logout(request.RefreshToken, bearerSessionID); err != nil {
		return nil, err
	}
	return &serverpb.LogoutReply{}, nil
}

func (h *authAPI) Refresh(_ context.Context, request *serverpb.RefreshRequest) (*serverpb.RefreshReply, error) {
	tokens, err := authapp.AuthApp.Refresh(request.RefreshToken)
	if err != nil {
		return nil, err
	}
	return &serverpb.RefreshReply{Tokens: ToProtoSessionTokens(tokens)}, nil
}

func (h *authAPI) GetUser(ctx context.Context, _ *serverpb.GetUserRequest) (*serverpb.GetUserReply, error) {
	user, err := authapp.AuthApp.UserByID(md.GetUserID(ctx))
	if err != nil {
		return nil, err
	}
	return &serverpb.GetUserReply{User: ToProtoUser(user)}, nil
}

func fromProtoLoginProvider(provider serverpb.LoginProvider) (authdomain.ProviderID, error) {
	switch provider {
	case serverpb.LoginProvider_LOGIN_PROVIDER_GITHUB:
		return authdomain.ProviderGitHub, nil
	default:
		return 0, apperr.ErrInvalidArgument
	}
}

func toProtoLoginStatus(status authdomain.LoginStatus) serverpb.LoginStatus {
	switch status {
	case authdomain.LoginStatusPending:
		return serverpb.LoginStatus_LOGIN_STATUS_PENDING
	case authdomain.LoginStatusSlowDown:
		return serverpb.LoginStatus_LOGIN_STATUS_SLOW_DOWN
	case authdomain.LoginStatusAuthorized:
		return serverpb.LoginStatus_LOGIN_STATUS_AUTHORIZED
	case authdomain.LoginStatusExpired:
		return serverpb.LoginStatus_LOGIN_STATUS_EXPIRED
	case authdomain.LoginStatusDenied:
		return serverpb.LoginStatus_LOGIN_STATUS_DENIED
	case authdomain.LoginStatusOrgNotAllowed:
		return serverpb.LoginStatus_LOGIN_STATUS_ORG_NOT_ALLOWED
	case authdomain.LoginStatusFailed:
		return serverpb.LoginStatus_LOGIN_STATUS_FAILED
	default:
		return serverpb.LoginStatus_LOGIN_STATUS_UNSPECIFIED
	}
}
