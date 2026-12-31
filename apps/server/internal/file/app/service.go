package app

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/google/uuid"

	"server/internal/file/domain"
	"server/pkg/apperr"
	"server/pkg/clock"
	serverpb "server/pkg/gen/server"
)

const (
	// DefaultMaxBytes 是单个对象允许的最大明文字节数。
	DefaultMaxBytes = 128 << 20
	// DefaultMaxAppendBytes 是单次追加允许的最大密文字节数（仅 staged）。
	// 客户端按 512 KiB 明文分块加密，每 64 KiB 帧多 32 字节开销，故上限留到 1 MiB。
	DefaultMaxAppendBytes = 1 << 20
	// DefaultMaxUploads 是同时存在的暂存上传会话数上限（仅 staged）。
	DefaultMaxUploads = 8
	// DefaultMaxStagedBytes 是暂存密文总量上限（仅 staged）。
	DefaultMaxStagedBytes = 1 << 30
	// DefaultTTL 是已提交对象与未提交暂存的保留时间。
	DefaultTTL = time.Hour
	// DefaultPresignTTL 是预签名上传/下载 URL 的有效期。
	DefaultPresignTTL = 30 * time.Minute
)

// Options 是文件存储应用层配置。
type Options struct {
	StagingDir     string
	MaxBytes       int64
	MaxAppendBytes int64
	MaxUploads     int
	MaxStagedBytes int64
	TTL            time.Duration
	PresignTTL     time.Duration
}

// UploadGrant 描述一次上传的传输方式。
type UploadGrant struct {
	Direct         bool
	UploadID       string
	URL            string
	ExpiresAt      time.Time
	CiphertextSize int64
}

// DownloadGrant 描述一次下载的传输方式。
type DownloadGrant struct {
	Direct         bool
	URL            string
	ExpiresAt      time.Time
	CiphertextSize int64
}

// FileApp 是文件对象中转用例的进程级单例。
var FileApp = new(fileApp)

type upload struct {
	id             string
	userID         uint64
	computerID     uint64
	keyID          string
	sha256         string
	objectKey      string
	plaintextSize  int64
	maxCipherBytes int64
	received       int64
	tempPath       string
	createdAt      time.Time
	mu             sync.Mutex
}

type fileApp struct {
	mu          sync.Mutex
	uploads     map[string]*upload
	stagedBytes int64
	store       domain.Store
	staged      domain.StagedStore
	direct      domain.DirectStore
	options     Options
}

// Configure 设置存储后端与上传限制；重复调用会清空内存中的上传会话。
func Configure(store domain.Store, options Options) error {
	if store == nil {
		return errors.New("file store is required")
	}
	staged, stagedOK := store.(domain.StagedStore)
	direct, directOK := store.(domain.DirectStore)
	if stagedOK == directOK {
		return errors.New("file store must implement exactly one of StagedStore or DirectStore")
	}
	if options.MaxBytes <= 0 {
		options.MaxBytes = DefaultMaxBytes
	}
	if options.MaxAppendBytes <= 0 {
		options.MaxAppendBytes = DefaultMaxAppendBytes
	}
	if options.MaxUploads <= 0 {
		options.MaxUploads = DefaultMaxUploads
	}
	if options.MaxStagedBytes <= 0 {
		options.MaxStagedBytes = DefaultMaxStagedBytes
	}
	if options.TTL <= 0 {
		options.TTL = DefaultTTL
	}
	if options.PresignTTL <= 0 {
		options.PresignTTL = DefaultPresignTTL
	}
	if stagedOK {
		stagingDir := options.StagingDir
		if stagingDir == "" {
			stagingDir = filepath.Join(os.TempDir(), "agentgo-file-staging")
		}
		if err := os.MkdirAll(stagingDir, 0o700); err != nil {
			return err
		}
		options.StagingDir = stagingDir
	} else {
		options.StagingDir = ""
	}

	FileApp.mu.Lock()
	defer FileApp.mu.Unlock()
	FileApp.store = store
	FileApp.staged = staged
	FileApp.direct = direct
	FileApp.options = options
	FileApp.uploads = make(map[string]*upload)
	FileApp.stagedBytes = 0
	return nil
}

// MaxPlaintextBytes 返回单个对象允许上传的最大明文字节数。
// 与上传校验使用同一份生效配置，供服务端配置接口下发。
func (a *fileApp) MaxPlaintextBytes() int64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.options.MaxBytes <= 0 {
		return DefaultMaxBytes
	}
	return a.options.MaxBytes
}

func (a *fileApp) configured() (
	domain.Store, domain.StagedStore, domain.DirectStore, Options, error,
) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.store == nil || a.uploads == nil {
		return nil, nil, nil, Options{}, apperr.ErrFileStorageUnavailable
	}
	return a.store, a.staged, a.direct, a.options, nil
}

// Begin 创建一次上传；direct 后端返回预签名 URL，staged 后端创建暂存会话。
func (a *fileApp) Begin(
	ctx context.Context, userID uint64, computerID uint64, keyID, sha256 string, plaintextSize int64,
) (UploadGrant, error) {
	_, _, direct, options, err := a.configured()
	if err != nil {
		return UploadGrant{}, err
	}
	objectKey, err := domain.ObjectKey(userID, computerID, keyID, sha256)
	if err != nil {
		return UploadGrant{}, err
	}
	if plaintextSize < 0 {
		return UploadGrant{}, apperr.ErrInvalidArgument
	}
	if plaintextSize > options.MaxBytes {
		return UploadGrant{}, apperr.ErrFileTooLarge
	}
	ciphertextSize, err := domain.CanonicalCiphertextSize(plaintextSize)
	if err != nil {
		return UploadGrant{}, err
	}

	if direct != nil {
		presigned, err := direct.PresignPut(ctx, objectKey, ciphertextSize, options.PresignTTL)
		if err != nil {
			return UploadGrant{}, err
		}
		return UploadGrant{
			Direct:         true,
			URL:            presigned.URL,
			ExpiresAt:      presigned.ExpiresAt,
			CiphertextSize: ciphertextSize,
		}, nil
	}

	a.mu.Lock()
	if len(a.uploads) >= options.MaxUploads ||
		a.stagedBytes+ciphertextSize > options.MaxStagedBytes {
		a.mu.Unlock()
		return UploadGrant{}, apperr.ErrFileUploadLimitExceeded
	}
	temp, err := os.CreateTemp(options.StagingDir, "upload-*")
	if err != nil {
		a.mu.Unlock()
		return UploadGrant{}, err
	}
	tempPath := temp.Name()
	_ = temp.Chmod(0o600)
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempPath)
		a.mu.Unlock()
		return UploadGrant{}, err
	}
	record := &upload{
		id:             uuid.NewString(),
		userID:         userID,
		computerID:     computerID,
		keyID:          keyID,
		sha256:         sha256,
		objectKey:      objectKey,
		plaintextSize:  plaintextSize,
		maxCipherBytes: ciphertextSize,
		tempPath:       tempPath,
		createdAt:      clock.Now(),
	}
	a.uploads[record.id] = record
	a.stagedBytes += ciphertextSize
	a.mu.Unlock()
	return UploadGrant{
		UploadID:       record.id,
		CiphertextSize: ciphertextSize,
	}, nil
}

func (a *fileApp) find(userID uint64, uploadID string) (*upload, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	record, ok := a.uploads[uploadID]
	if !ok || record.userID != userID {
		return nil, apperr.ErrFileUploadNotFound
	}
	return record, nil
}

func (a *fileApp) drop(record *upload) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	current, ok := a.uploads[record.id]
	if !ok || current != record {
		return false
	}
	delete(a.uploads, record.id)
	a.stagedBytes -= record.maxCipherBytes
	return true
}

// Append 按 offset 追加密文；相同 offset 与相同数据重试保持幂等。
func (a *fileApp) Append(userID uint64, uploadID string, offset int64, data []byte) (int64, error) {
	_, _, direct, options, err := a.configured()
	if err != nil {
		return 0, err
	}
	if direct != nil {
		return 0, apperr.ErrFileTransportUnsupported
	}
	if offset < 0 || len(data) == 0 || int64(len(data)) > options.MaxAppendBytes {
		return 0, apperr.ErrFileOffsetInvalid
	}
	record, err := a.find(userID, uploadID)
	if err != nil {
		return 0, err
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	if offset > record.received {
		return 0, apperr.ErrFileOffsetInvalid
	}
	end := offset + int64(len(data))
	if end > record.maxCipherBytes {
		return 0, apperr.ErrFileTooLarge
	}
	if end <= record.received {
		existing := make([]byte, len(data))
		file, err := os.Open(record.tempPath)
		if errors.Is(err, os.ErrNotExist) {
			return 0, apperr.ErrFileUploadNotFound
		}
		if err != nil {
			return 0, err
		}
		_, readErr := file.ReadAt(existing, offset)
		_ = file.Close()
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			return 0, readErr
		}
		for index := range data {
			if existing[index] != data[index] {
				return 0, apperr.ErrFileAppendConflict
			}
		}
		return record.received, nil
	}
	if offset != record.received {
		return 0, apperr.ErrFileOffsetInvalid
	}
	file, err := os.OpenFile(record.tempPath, os.O_WRONLY, 0o600)
	if errors.Is(err, os.ErrNotExist) {
		return 0, apperr.ErrFileUploadNotFound
	}
	if err != nil {
		return 0, err
	}
	_, writeErr := file.WriteAt(data, offset)
	closeErr := file.Close()
	if writeErr != nil {
		return 0, writeErr
	}
	if closeErr != nil {
		return 0, closeErr
	}
	record.received = end
	return record.received, nil
}

// CommitStaged 校验完整信封后把暂存密文写入 staged 存储后端。
func (a *fileApp) CommitStaged(ctx context.Context, userID uint64, uploadID string) (string, int64, error) {
	_, staged, _, _, err := a.configured()
	if err != nil {
		return "", 0, err
	}
	if staged == nil {
		return "", 0, apperr.ErrFileTransportUnsupported
	}
	record, err := a.find(userID, uploadID)
	if err != nil {
		return "", 0, err
	}
	record.mu.Lock()
	defer record.mu.Unlock()

	file, err := os.Open(record.tempPath)
	if errors.Is(err, os.ErrNotExist) {
		return "", 0, apperr.ErrFileUploadNotFound
	}
	if err != nil {
		return "", 0, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", 0, err
	}
	// The staged object must be exactly the canonical envelope implied by the
	// plaintext size declared at Begin. This rejects zero-byte uploads and
	// truncated envelopes that would otherwise skip the streaming validator
	// (io.LimitReader with size 0 never calls Read).
	if info.Size() != record.received || info.Size() != record.maxCipherBytes {
		a.discard(record)
		return "", 0, apperr.ErrFileObjectInvalid
	}
	validated := domain.NewEnvelopeValidatingReader(file, record.sha256, info.Size())
	if _, err := staged.Put(ctx, record.objectKey, info.Size(), validated); err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
			a.discard(record)
			return "", 0, apperr.ErrFileObjectInvalid
		}
		return "", 0, err
	}
	a.discard(record)
	return record.sha256, info.Size(), nil
}

// CommitDirect 校验通过预签名 URL 直传的对象，失败时删除无效对象。
func (a *fileApp) CommitDirect(
	ctx context.Context, userID uint64, computerID uint64, keyID, sha256 string, plaintextSize int64,
) (string, int64, error) {
	_, _, direct, options, err := a.configured()
	if err != nil {
		return "", 0, err
	}
	if direct == nil {
		return "", 0, apperr.ErrFileTransportUnsupported
	}
	objectKey, err := domain.ObjectKey(userID, computerID, keyID, sha256)
	if err != nil {
		return "", 0, err
	}
	if plaintextSize < 0 {
		return "", 0, apperr.ErrInvalidArgument
	}
	if plaintextSize > options.MaxBytes {
		return "", 0, apperr.ErrFileTooLarge
	}
	expected, err := domain.CanonicalCiphertextSize(plaintextSize)
	if err != nil {
		return "", 0, err
	}
	header, total, err := direct.ReadRange(ctx, objectKey, 0, domain.EnvelopeHeaderSize)
	if err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
			return "", 0, apperr.ErrFileObjectNotFound
		}
		return "", 0, err
	}
	if total != expected {
		_ = direct.Delete(ctx, objectKey)
		return "", 0, apperr.ErrFileObjectInvalid
	}
	if _, err := domain.ValidateEnvelopeHeader(header, sha256); err != nil {
		_ = direct.Delete(ctx, objectKey)
		return "", 0, apperr.ErrFileObjectInvalid
	}
	return sha256, total, nil
}

// DownloadURL 返回对象存在性与传输模式。
func (a *fileApp) DownloadURL(
	ctx context.Context, userID uint64, computerID uint64, keyID, sha256 string,
) (DownloadGrant, error) {
	store, _, direct, options, err := a.configured()
	if err != nil {
		return DownloadGrant{}, err
	}
	objectKey, err := domain.ObjectKey(userID, computerID, keyID, sha256)
	if err != nil {
		return DownloadGrant{}, err
	}
	size, err := store.Stat(ctx, objectKey)
	if err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
			return DownloadGrant{}, apperr.ErrFileObjectNotFound
		}
		return DownloadGrant{}, err
	}
	if direct == nil {
		return DownloadGrant{CiphertextSize: size}, nil
	}
	presigned, err := direct.PresignGet(ctx, objectKey, options.PresignTTL)
	if err != nil {
		return DownloadGrant{}, err
	}
	return DownloadGrant{
		Direct:         true,
		URL:            presigned.URL,
		ExpiresAt:      presigned.ExpiresAt,
		CiphertextSize: size,
	}, nil
}

// discard 移除上传会话并删除暂存文件。
func (a *fileApp) discard(record *upload) {
	a.drop(record)
	_ = os.Remove(record.tempPath)
}

// Abort 中止 staged 上传并清理暂存。
func (a *fileApp) Abort(userID uint64, uploadID string) error {
	_, _, direct, _, err := a.configured()
	if err != nil {
		return err
	}
	if direct != nil {
		return apperr.ErrFileTransportUnsupported
	}
	record, err := a.find(userID, uploadID)
	if err != nil {
		return err
	}
	record.mu.Lock()
	defer record.mu.Unlock()
	if !a.drop(record) {
		return apperr.ErrFileUploadNotFound
	}
	if err := os.Remove(record.tempPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// Stat 查询对象是否仍存在。
func (a *fileApp) Stat(
	ctx context.Context, userID uint64, computerID uint64, keyID, sha256 string,
) (int64, error) {
	store, _, _, _, err := a.configured()
	if err != nil {
		return 0, err
	}
	objectKey, err := domain.ObjectKey(userID, computerID, keyID, sha256)
	if err != nil {
		return 0, err
	}
	size, err := store.Stat(ctx, objectKey)
	if err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
			return 0, apperr.ErrFileObjectNotFound
		}
		return 0, err
	}
	return size, nil
}

// Read 按范围读取对象密文；direct 后端禁止服务端转发。
func (a *fileApp) Read(
	ctx context.Context, userID uint64, computerID uint64, keyID, sha256 string, offset, length int64,
) ([]byte, int64, error) {
	store, _, direct, _, err := a.configured()
	if err != nil {
		return nil, 0, err
	}
	if direct != nil {
		return nil, 0, apperr.ErrFileTransportUnsupported
	}
	objectKey, err := domain.ObjectKey(userID, computerID, keyID, sha256)
	if err != nil {
		return nil, 0, err
	}
	data, total, err := store.ReadRange(ctx, objectKey, offset, length)
	if err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
			return nil, 0, apperr.ErrFileObjectNotFound
		}
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
			return nil, 0, apperr.ErrFileOffsetInvalid
		}
		return nil, 0, err
	}
	return data, total, nil
}

// PruneExpired 删除过期对象与超时未提交的暂存。
func (a *fileApp) PruneExpired(ctx context.Context) error {
	store, _, direct, options, err := a.configured()
	if err != nil {
		return err
	}
	cutoff := clock.Now().Add(-options.TTL)
	if _, err := store.Prune(ctx, cutoff); err != nil {
		return err
	}
	if direct != nil {
		return nil
	}

	a.mu.Lock()
	stale := make([]*upload, 0)
	for _, record := range a.uploads {
		if record.createdAt.Before(cutoff) {
			stale = append(stale, record)
		}
	}
	a.mu.Unlock()
	for _, record := range stale {
		record.mu.Lock()
		if a.drop(record) {
			_ = os.Remove(record.tempPath)
		}
		record.mu.Unlock()
	}
	return nil
}

// StartCleanup 按间隔执行过期清理，直到 ctx 结束。
func (a *fileApp) StartCleanup(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 10 * time.Minute
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := a.PruneExpired(ctx); err != nil {
				slog.Warn("file storage cleanup failed", "error", err)
			}
		}
	}
}
