// Package tokenutil owns the opaque token format used by auth sessions,
// registration tokens and login credentials.
package tokenutil

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
)

// Generate 生成随机不透明令牌。
func Generate() (string, error) {
	bytes := make([]byte, 32)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes), nil
}

// Hash 计算令牌摘要。
func Hash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
