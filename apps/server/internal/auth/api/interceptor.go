package api

import (
	"context"
	"strings"

	"connectrpc.com/connect/v2"

	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	"server/pkg/apperr"
	"server/pkg/md"
)

// Interceptor 校验 Bearer JWT 与会话状态，并按过程策略执行 kind 门禁。
func Interceptor(next connect.ServerFunc) connect.ServerFunc {
	return func(ctx context.Context, spec connect.Spec, stream connect.ServerStream) error {
		policy := procedurePolicyFor(spec.Procedure)
		authHeader := ""
		if info, ok := connect.CallInfoForServerContext(ctx); ok {
			authHeader = info.RequestHeader().Get("Authorization")
		}
		token := strings.TrimPrefix(authHeader, "Bearer ")
		if policy.Public {
			if isRateLimitedLoginProcedure(spec.Procedure) && !allowLoginRequest(ctx) {
				return apperr.ErrTooManyRequests
			}
			if token != "" {
				if session, err := authapp.AuthApp.AuthenticateWithSession(token); err == nil {
					ctx = md.WithSession(ctx, session)
				}
			}
			return next(ctx, spec, stream)
		}
		if policy.OptionalAuth {
			if authHeader == "" {
				return next(ctx, spec, stream)
			}
			session, err := authapp.AuthApp.AuthenticateWithSession(token)
			if err != nil {
				return apperr.ErrUnauthenticated
			}
			if !policy.Allows(authdomain.SessionKind(session.Kind)) {
				return apperr.ErrPermissionDenied
			}
			return next(md.WithSession(ctx, session), spec, stream)
		}
		session, err := authapp.AuthApp.AuthenticateWithSession(token)
		if err != nil {
			return apperr.ErrUnauthenticated
		}
		if !policy.Allows(authdomain.SessionKind(session.Kind)) {
			return apperr.ErrPermissionDenied
		}
		return next(md.WithSession(ctx, session), spec, stream)
	}
}
