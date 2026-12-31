package domain

import "time"

// LoginCredentialTTL 是移动登录凭证的有效期。
const LoginCredentialTTL = 5 * time.Minute

// LoginCredential 是移动登录凭证；每台电脑仅一条。服务端只保存摘要，时间为 Unix 毫秒，UsedAt 为 0 表示未发生。
type LoginCredential struct {
	CredentialHash string
	CreatedAt      int64
	UserID         uint64
	ComputerID     uint64
	ExpiresAt      int64
	UsedAt         int64
	Permanent      bool
}
