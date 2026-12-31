package api

import (
	authdomain "server/internal/auth/domain"
	serverpb "server/pkg/gen/server"
)

// ToProtoUser 把账号实体映射为 proto 消息。
func ToProtoUser(user *authdomain.User) *serverpb.User {
	if user == nil {
		return nil
	}
	return &serverpb.User{Id: user.ID, Email: user.Email, Name: user.Name}
}

// ToProtoSessionTokens 把会话令牌映射为 proto 消息。
func ToProtoSessionTokens(tokens *authdomain.Tokens) *serverpb.SessionTokens {
	if tokens == nil {
		return nil
	}
	return &serverpb.SessionTokens{
		AccessToken:        tokens.AccessToken,
		RefreshToken:       tokens.RefreshToken,
		AccessExpiresAt:  tokens.AccessExpiresAt,
		RefreshExpiresAt: tokens.RefreshExpiresAt,
	}
}
