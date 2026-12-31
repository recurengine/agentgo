package repo

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	cos "github.com/tencentyun/cos-go-sdk-v5"

	"server/internal/file/domain"
	"server/pkg/apperr"
	"server/pkg/clock"
)

const cosPrunePrefix = "u/"

// COSStore 把密文对象保存到腾讯 COS。
type COSStore struct {
	client *cos.Client
}

var _ domain.DirectStore = (*COSStore)(nil)

// COSConfig 是 COS 后端连接配置。
type COSConfig struct {
	BucketURL string
	SecretID  string
	SecretKey string
	// HTTPClient 可选；测试注入 TLS 客户端，生产留空使用默认 Transport。
	HTTPClient *http.Client
}

// NewCOS 创建 COS 存储。
func NewCOS(config COSConfig) (*COSStore, error) {
	bucketURL := strings.TrimSpace(config.BucketURL)
	if bucketURL == "" || config.SecretID == "" || config.SecretKey == "" {
		return nil, errors.New("cos bucket url, secret id and secret key are required")
	}
	parsed, err := url.Parse(bucketURL)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return nil, errors.New("cos bucket url must be an absolute https URL")
	}
	baseTransport := http.DefaultTransport
	if config.HTTPClient != nil && config.HTTPClient.Transport != nil {
		baseTransport = config.HTTPClient.Transport
	}
	client := cos.NewClient(&cos.BaseURL{BucketURL: parsed}, &http.Client{
		Transport: &cos.AuthorizationTransport{
			SecretID:  config.SecretID,
			SecretKey: config.SecretKey,
			Transport: baseTransport,
		},
	})
	return &COSStore{client: client}, nil
}

func (s *COSStore) PresignPut(
	ctx context.Context, key string, ciphertextSize int64, ttl time.Duration,
) (domain.PresignedURL, error) {
	if ciphertextSize < 0 || ttl <= 0 {
		return domain.PresignedURL{}, apperr.ErrInvalidArgument
	}
	header := http.Header{}
	header.Set("x-cos-forbid-overwrite", "true")
	header.Set("Content-Length", strconv.FormatInt(ciphertextSize, 10))
	now := clock.Now()
	options := &cos.PresignedURLOptions{
		Header: &header,
		AuthTime: &cos.AuthTime{
			SignStartTime: now,
			SignEndTime:   now.Add(ttl),
			KeyStartTime:  now,
			KeyEndTime:    now.Add(ttl),
		},
	}
	presigned, err := s.client.Object.GetPresignedURL2(
		ctx, http.MethodPut, key, ttl, options,
	)
	if err != nil {
		return domain.PresignedURL{}, err
	}
	return domain.PresignedURL{URL: presigned.String(), ExpiresAt: now.Add(ttl)}, nil
}

func (s *COSStore) PresignGet(
	ctx context.Context, key string, ttl time.Duration,
) (domain.PresignedURL, error) {
	if ttl <= 0 {
		return domain.PresignedURL{}, apperr.ErrInvalidArgument
	}
	now := clock.Now()
	options := &cos.PresignedURLOptions{
		AuthTime: &cos.AuthTime{
			SignStartTime: now,
			SignEndTime:   now.Add(ttl),
			KeyStartTime:  now,
			KeyEndTime:    now.Add(ttl),
		},
	}
	presigned, err := s.client.Object.GetPresignedURL2(
		ctx, http.MethodGet, key, ttl, options,
	)
	if err != nil {
		return domain.PresignedURL{}, err
	}
	return domain.PresignedURL{URL: presigned.String(), ExpiresAt: now.Add(ttl)}, nil
}

func (s *COSStore) Delete(ctx context.Context, key string) error {
	_, err := s.client.Object.Delete(ctx, key)
	if cos.IsNotFoundError(err) {
		return nil
	}
	return err
}

func (s *COSStore) Stat(ctx context.Context, key string) (int64, error) {
	response, err := s.client.Object.Head(ctx, key, nil)
	if cos.IsNotFoundError(err) {
		return 0, apperr.ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	return response.ContentLength, nil
}

func (s *COSStore) ReadRange(
	ctx context.Context, key string, offset, length int64,
) ([]byte, int64, error) {
	total, err := s.Stat(ctx, key)
	if err != nil {
		return nil, 0, err
	}
	if offset < 0 || length < 0 || offset > total {
		return nil, 0, apperr.ErrInvalidArgument
	}
	if offset == total || length == 0 {
		return []byte{}, total, nil
	}
	if remaining := total - offset; length > remaining {
		length = remaining
	}
	response, err := s.client.Object.Get(ctx, key, &cos.ObjectGetOptions{
		Range: fmt.Sprintf("bytes=%d-%d", offset, offset+length-1),
	})
	if cos.IsNotFoundError(err) {
		return nil, 0, apperr.ErrNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, length))
	if err != nil {
		return nil, 0, err
	}
	return data, total, nil
}

func (s *COSStore) Prune(ctx context.Context, olderThan time.Time) (int, error) {
	deleted := 0
	marker := ""
	for {
		result, _, err := s.client.Bucket.Get(ctx, &cos.BucketGetOptions{
			Prefix:  cosPrunePrefix,
			MaxKeys: 1000,
			Marker:  marker,
		})
		if err != nil {
			return deleted, err
		}
		for _, object := range result.Contents {
			modified, err := time.Parse(time.RFC3339, object.LastModified)
			if err != nil || !modified.Before(olderThan) {
				continue
			}
			_, err = s.client.Object.Delete(ctx, object.Key)
			if err != nil && !cos.IsNotFoundError(err) {
				return deleted, err
			}
			if err == nil {
				deleted++
			}
		}
		if !result.IsTruncated {
			return deleted, nil
		}
		marker = result.NextMarker
		if marker == "" && len(result.Contents) > 0 {
			marker = result.Contents[len(result.Contents)-1].Key
		}
		if marker == "" {
			return deleted, errors.New("cos listing truncated without marker")
		}
	}
}

var _ domain.Store = (*COSStore)(nil)
