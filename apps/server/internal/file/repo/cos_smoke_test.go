package repo

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"server/internal/file/domain"
)

// TestCOSPresignSmoke 对真实 COS bucket 验证预签名 PUT/GET、Stat、Range 与 Delete。
// 默认跳过；设置 AGENTGO_SERVER_FILE_COS_SMOKE=1 并配置 COS_* 环境变量后运行。
func TestCOSPresignSmoke(t *testing.T) {
	if os.Getenv("AGENTGO_SERVER_FILE_COS_SMOKE") != "1" {
		t.Skip("set AGENTGO_SERVER_FILE_COS_SMOKE=1 to run against a real COS bucket")
	}
	bucketURL := strings.TrimRight(strings.TrimSpace(os.Getenv("AGENTGO_SERVER_FILE_COS_BUCKET_URL")), "/")
	if bucketURL == "" {
		bucket := strings.TrimSpace(os.Getenv("AGENTGO_SERVER_FILE_COS_BUCKET"))
		region := strings.TrimSpace(os.Getenv("AGENTGO_SERVER_FILE_COS_REGION"))
		if bucket == "" || region == "" {
			t.Fatal("COS bucket url or bucket+region is required")
		}
		bucketURL = fmt.Sprintf("https://%s.cos.%s.myqcloud.com", bucket, region)
	}
	store, err := NewCOS(COSConfig{
		BucketURL: bucketURL,
		SecretID:  strings.TrimSpace(os.Getenv("AGENTGO_SERVER_FILE_COS_SECRET_ID")),
		SecretKey: strings.TrimSpace(os.Getenv("AGENTGO_SERVER_FILE_COS_SECRET_KEY")),
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	payload := []byte(fmt.Sprintf("agentgo-cos-smoke-%d", time.Now().UnixNano()))
	digest := sha256.Sum256([]byte(strconv.FormatInt(time.Now().UnixNano(), 10)))
	key, err := domain.ObjectKey(
		1, 42, strings.Repeat("a", 32), hex.EncodeToString(digest[:]),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Delete(ctx, key) }()

	put, err := store.PresignPut(ctx, key, int64(len(payload)), 2*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, put.URL, bytes.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Length", strconv.Itoa(len(payload)))
	request.Header.Set("x-cos-forbid-overwrite", "true")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("presigned put status = %d", response.StatusCode)
	}

	size, err := store.Stat(ctx, key)
	if err != nil || size != int64(len(payload)) {
		t.Fatalf("stat: size=%d err=%v", size, err)
	}
	header, _, err := store.ReadRange(ctx, key, 0, 5)
	if err != nil || string(header) != string(payload[:5]) {
		t.Fatalf("range read: data=%q err=%v", header, err)
	}

	get, err := store.PresignGet(ctx, key, 2*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	request, err = http.NewRequestWithContext(ctx, http.MethodGet, get.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Range", "bytes=2-6")
	response, err = http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil || response.StatusCode != http.StatusPartialContent || !bytes.Equal(body, payload[2:7]) {
		t.Fatalf("presigned get: status=%d body=%q err=%v", response.StatusCode, body, err)
	}

	if err := store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Stat(ctx, key); err == nil {
		t.Fatal("object still exists after delete")
	}
}
