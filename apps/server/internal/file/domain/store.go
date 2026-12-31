package domain

import (
	"context"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"time"

	"server/pkg/apperr"
)

// Store 是可替换的文件对象存储基础端口。
// 实现只处理不透明密文字节，不持有解密密钥或明文。
type Store interface {
	// Stat 返回对象密文字节数；对象不存在时返回 NOT_FOUND 业务错误。
	Stat(ctx context.Context, key string) (size int64, err error)
	// ReadRange 返回对象从 offset 开始、最多 length 字节的密文与对象总大小。
	ReadRange(ctx context.Context, key string, offset, length int64) (data []byte, total int64, err error)
	// Prune 删除早于 olderThan 的对象，返回删除数量。
	Prune(ctx context.Context, olderThan time.Time) (deleted int, err error)
}

// StagedStore 是服务端暂存后写入的存储后端（local）。
type StagedStore interface {
	Store
	// Put 以 put-if-absent 语义写入对象；对象已存在时 created 为 false。
	Put(ctx context.Context, key string, size int64, reader io.Reader) (created bool, err error)
}

// DirectStore 是客户端直连传输的存储后端（COS）。
type DirectStore interface {
	Store
	// PresignPut 返回有效期内的预签名 PUT URL，绑定对象大小。
	PresignPut(ctx context.Context, key string, ciphertextSize int64, ttl time.Duration) (PresignedURL, error)
	// PresignGet 返回有效期内的预签名 GET URL；不绑定 Range。
	PresignGet(ctx context.Context, key string, ttl time.Duration) (PresignedURL, error)
	// Delete 删除对象；对象不存在视为成功。
	Delete(ctx context.Context, key string) error
}

// PresignedURL 是预签名 URL 与过期时间。
type PresignedURL struct {
	URL       string
	ExpiresAt time.Time
}

const (
	// EnvelopeMagic 是客户端加密信封的固定前缀。
	EnvelopeMagic = "AGF1"
	// EnvelopeVersion 是当前信封版本。
	EnvelopeVersion = 1
	// EnvelopeHeaderSize 是 magic+version+chunkSize+plaintextSHA256 的总长度。
	EnvelopeHeaderSize = 41
	// CanonicalEnvelopeChunkBytes 是客户端使用的规范明文帧大小。
	CanonicalEnvelopeChunkBytes = 64 << 10
	// MaxEnvelopeChunkBytes 是服务端接受的单帧最大明文长度。
	MaxEnvelopeChunkBytes = 1 << 20
)

// ObjectKey 构造用户/电脑/密钥命名空间隔离的对象键。
func ObjectKey(userID uint64, computerID uint64, keyID, sha256 string) (string, error) {
	if computerID == 0 {
		return "", apperr.ErrInvalidArgument
	}
	if !isLowerHex(keyID, 32) || !isLowerHex(sha256, 64) {
		return "", apperr.ErrInvalidArgument
	}
	return fmt.Sprintf("u/%d/c/%d/k/%s/%s", userID, computerID, keyID, sha256), nil
}

func safeKeyPart(value string) bool {
	if value == "" || len(value) > 128 || value == "." || value == ".." {
		return false
	}
	return !strings.ContainsAny(value, "/\\\x00")
}

func isLowerHex(value string, length int) bool {
	if len(value) != length {
		return false
	}
	if value != strings.ToLower(value) {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}
