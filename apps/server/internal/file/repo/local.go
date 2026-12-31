package repo

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"server/internal/file/domain"
	"server/pkg/apperr"
)

const (
	localTempDir    = ".tmp"
	localStagingDir = ".staging"
)

// LocalStore 把密文对象保存到宿主机目录。
type LocalStore struct {
	root string
	temp string
}

var _ domain.StagedStore = (*LocalStore)(nil)

// NewLocal 创建本地目录存储并确保根目录与临时目录存在。
func NewLocal(root string) (*LocalStore, error) {
	root = filepath.Clean(strings.TrimSpace(root))
	if root == "" || root == "." {
		return nil, errors.New("file local root is required")
	}
	temp := filepath.Join(root, localTempDir)
	if err := os.MkdirAll(temp, 0o700); err != nil {
		return nil, err
	}
	return &LocalStore{root: root, temp: temp}, nil
}

func (s *LocalStore) resolve(key string) (string, error) {
	key = filepath.ToSlash(filepath.Clean(key))
	if key == "." || strings.HasPrefix(key, "../") || key == ".." || filepath.IsAbs(key) {
		return "", apperr.ErrInvalidArgument
	}
	full := filepath.Join(s.root, filepath.FromSlash(key))
	rel, err := filepath.Rel(s.root, full)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", apperr.ErrInvalidArgument
	}
	return full, nil
}

func (s *LocalStore) Put(
	ctx context.Context, key string, size int64, reader io.Reader,
) (bool, error) {
	if size < 0 {
		return false, apperr.ErrInvalidArgument
	}
	full, err := s.resolve(key)
	if err != nil {
		return false, err
	}
	if err := os.MkdirAll(filepath.Dir(full), 0o700); err != nil {
		return false, err
	}
	temp, err := os.CreateTemp(s.temp, "put-*")
	if err != nil {
		return false, err
	}
	tempPath := temp.Name()
	cleanup := func() {
		_ = temp.Close()
		_ = os.Remove(tempPath)
	}
	if err := temp.Chmod(0o600); err != nil {
		cleanup()
		return false, err
	}
	written, err := io.Copy(temp, io.LimitReader(reader, size))
	if err != nil {
		cleanup()
		return false, err
	}
	if written != size {
		cleanup()
		return false, apperr.ErrInvalidArgument
	}
	if err := temp.Sync(); err != nil {
		cleanup()
		return false, err
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempPath)
		return false, err
	}
	if err := ctx.Err(); err != nil {
		_ = os.Remove(tempPath)
		return false, err
	}
	if err := os.Link(tempPath, full); err != nil {
		_ = os.Remove(tempPath)
		if errors.Is(err, os.ErrExist) {
			return false, nil
		}
		return false, err
	}
	_ = os.Remove(tempPath)
	return true, nil
}

func (s *LocalStore) Stat(_ context.Context, key string) (int64, error) {
	full, err := s.resolve(key)
	if err != nil {
		return 0, err
	}
	info, err := os.Stat(full)
	if errors.Is(err, os.ErrNotExist) {
		return 0, apperr.ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	if !info.Mode().IsRegular() {
		return 0, apperr.ErrNotFound
	}
	return info.Size(), nil
}

func (s *LocalStore) ReadRange(
	_ context.Context, key string, offset, length int64,
) ([]byte, int64, error) {
	full, err := s.resolve(key)
	if err != nil {
		return nil, 0, err
	}
	file, err := os.Open(full)
	if errors.Is(err, os.ErrNotExist) {
		return nil, 0, apperr.ErrNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, 0, err
	}
	total := info.Size()
	if offset < 0 || length < 0 || offset > total {
		return nil, 0, apperr.ErrInvalidArgument
	}
	remaining := total - offset
	if length > remaining {
		length = remaining
	}
	data := make([]byte, length)
	if length == 0 {
		return data, total, nil
	}
	if _, err := file.ReadAt(data, offset); err != nil && !errors.Is(err, io.EOF) {
		return nil, 0, err
	}
	return data, total, nil
}

func (s *LocalStore) Prune(_ context.Context, olderThan time.Time) (int, error) {
	deleted := 0
	directories := make([]string, 0, 16)
	err := filepath.WalkDir(s.root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			if path == s.temp || strings.HasPrefix(path, s.temp+string(filepath.Separator)) {
				return filepath.SkipDir
			}
			if path == filepath.Join(s.root, localStagingDir) {
				return filepath.SkipDir
			}
			if path != s.root {
				directories = append(directories, path)
			}
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.ModTime().Before(olderThan) {
			if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			deleted++
		}
		return nil
	})
	if err != nil {
		return deleted, err
	}
	for index := len(directories) - 1; index >= 0; index-- {
		_ = os.Remove(directories[index])
	}
	return deleted, nil
}

var _ domain.Store = (*LocalStore)(nil)
