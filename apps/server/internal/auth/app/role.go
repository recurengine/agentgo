package app

import (
	authdomain "server/internal/auth/domain"
	"server/pkg/apperr"
	"server/pkg/md"
)

// RoleRequirement 描述 WSS 中继角色的会话要求。
type RoleRequirement struct {
	// Kinds 是允许的会话类型。
	Kinds map[authdomain.SessionKind]bool
}

// Allows 判断会话类型是否满足角色要求。
func (r RoleRequirement) Allows(kind authdomain.SessionKind) bool {
	return r.Kinds[kind]
}

// AuthenticateForRole 校验 token 会话并执行角色要求的 kind 检查。
// 角色专属的资源访问校验仍由调用方执行。
func AuthenticateForRole(token string, requirement RoleRequirement) (*md.SessionInfo, error) {
	session, err := AuthApp.AuthenticateWithSession(token)
	if err != nil {
		return nil, apperr.ErrUnauthenticated
	}
	if !requirement.Allows(authdomain.SessionKind(session.Kind)) {
		return nil, apperr.ErrPermissionDenied
	}
	return session, nil
}
