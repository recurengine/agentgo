package repo

import (
	"bytes"
	"context"
	"fmt"
	"hash/crc64"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
)

type cosObject struct {
	data     []byte
	modified time.Time
}

type cosFake struct {
	mu      sync.Mutex
	objects map[string]cosObject
}

func newCOSFakeServer(t *testing.T) (*httptest.Server, *cosFake) {
	t.Helper()
	fake := &cosFake{objects: map[string]cosObject{}}
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		key := strings.TrimPrefix(request.URL.Path, "/bucket/")
		key = strings.TrimPrefix(key, "/")
		fake.mu.Lock()
		defer fake.mu.Unlock()

		switch request.Method {
		case http.MethodPut:
			body, err := io.ReadAll(request.Body)
			if err != nil {
				writer.WriteHeader(http.StatusBadRequest)
				return
			}
			if _, exists := fake.objects[key]; exists &&
				request.Header.Get("x-cos-forbid-overwrite") == "true" {
				writer.WriteHeader(http.StatusConflict)
				_, _ = writer.Write([]byte(`<Error><Code>FileAlreadyExists</Code></Error>`))
				return
			}
			fake.objects[key] = cosObject{data: body, modified: time.Now()}
			hash := crc64.New(crc64.MakeTable(crc64.ECMA))
			_, _ = hash.Write(body)
			writer.Header().Set("x-cos-hash-crc64ecma", strconv.FormatUint(hash.Sum64(), 10))
			writer.WriteHeader(http.StatusOK)
		case http.MethodHead:
			object, ok := fake.objects[key]
			if !ok {
				writer.WriteHeader(http.StatusNotFound)
				return
			}
			writer.Header().Set("Content-Length", strconv.Itoa(len(object.data)))
			writer.WriteHeader(http.StatusOK)
		case http.MethodGet:
			prefix := request.URL.Query().Get("prefix")
			if prefix != "" {
				var contents strings.Builder
				for objectKey, object := range fake.objects {
					if !strings.HasPrefix(objectKey, prefix) {
						continue
					}
					fmt.Fprintf(
						&contents,
						"<Contents><Key>%s</Key><Size>%d</Size><LastModified>%s</LastModified></Contents>",
						objectKey,
						len(object.data),
						object.modified.UTC().Format(time.RFC3339),
					)
				}
				writer.Header().Set("Content-Type", "application/xml")
				_, _ = writer.Write([]byte(
					`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>bucket</Name><IsTruncated>false</IsTruncated>` +
						contents.String() + `</ListBucketResult>`,
				))
				return
			}
			object, ok := fake.objects[key]
			if !ok {
				writer.WriteHeader(http.StatusNotFound)
				_, _ = writer.Write([]byte(`<Error><Code>NoSuchKey</Code></Error>`))
				return
			}
			data := object.data
			status := http.StatusOK
			if rangeHeader := request.Header.Get("Range"); rangeHeader != "" {
				start, end := parseRange(t, rangeHeader, len(data))
				data = data[start : end+1]
				status = http.StatusPartialContent
				writer.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(object.data)))
			}
			writer.Header().Set("Content-Length", strconv.Itoa(len(data)))
			writer.WriteHeader(status)
			_, _ = writer.Write(data)
		case http.MethodDelete:
			delete(fake.objects, key)
			writer.WriteHeader(http.StatusNoContent)
		default:
			writer.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	t.Cleanup(server.Close)
	return server, fake
}

func parseRange(t *testing.T, header string, size int) (int, int) {
	t.Helper()
	var start, end int
	if _, err := fmt.Sscanf(header, "bytes=%d-%d", &start, &end); err != nil {
		t.Fatalf("parse range %q: %v", header, err)
	}
	if end >= size {
		end = size - 1
	}
	return start, end
}

func TestCOSStorePresignAndRoundTrip(t *testing.T) {
	server, fake := newCOSFakeServer(t)
	store, err := NewCOS(COSConfig{
		BucketURL:  server.URL,
		SecretID:   "secret-id",
		SecretKey:  "secret-key",
		HTTPClient: server.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	key := testObjectKey()
	payload := []byte("encrypted bytes")

	put, err := store.PresignPut(ctx, key, int64(len(payload)), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	putURL, err := url.Parse(put.URL)
	if err != nil {
		t.Fatal(err)
	}
	headerList := putURL.Query().Get("q-header-list")
	if !strings.Contains(headerList, "content-length") ||
		!strings.Contains(headerList, "x-cos-forbid-overwrite") {
		t.Fatalf("put header list = %q", headerList)
	}
	if putURL.Query().Get("q-sign-algorithm") == "" || putURL.Query().Get("q-signature") == "" {
		t.Fatal("put url is missing signature parameters")
	}

	putObject := func() *http.Response {
		request, err := http.NewRequest(http.MethodPut, put.URL, bytes.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("x-cos-forbid-overwrite", "true")
		request.Header.Set("Content-Length", strconv.Itoa(len(payload)))
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		return response
	}
	first := putObject()
	_ = first.Body.Close()
	if first.StatusCode != http.StatusOK {
		t.Fatalf("first put status = %d", first.StatusCode)
	}
	second := putObject()
	_ = second.Body.Close()
	if second.StatusCode != http.StatusConflict {
		t.Fatalf("second put status = %d, want 409", second.StatusCode)
	}

	size, err := store.Stat(ctx, key)
	if err != nil || size != int64(len(payload)) {
		t.Fatalf("stat: size=%d err=%v", size, err)
	}
	data, total, err := store.ReadRange(ctx, key, 2, 4)
	if err != nil || total != int64(len(payload)) || string(data) != "cryp" {
		t.Fatalf("read range: data=%q total=%d err=%v", data, total, err)
	}
	if _, err := store.Stat(ctx, "missing"); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		t.Fatalf("missing stat err = %v", err)
	}

	get, err := store.PresignGet(ctx, key, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	getURL, err := url.Parse(get.URL)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(getURL.Query().Get("q-header-list"), "range") {
		t.Fatal("get url must not sign range")
	}
	request, err := http.NewRequest(http.MethodGet, get.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Range", "bytes=2-5")
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil || response.StatusCode != http.StatusPartialContent || string(body) != "cryp" {
		t.Fatalf("range get: status=%d body=%q err=%v", response.StatusCode, body, err)
	}

	if err := store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Stat(ctx, key); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		t.Fatalf("stat after delete err = %v", err)
	}
	if err := store.Delete(ctx, key); err != nil {
		t.Fatalf("idempotent delete err = %v", err)
	}

	fake.mu.Lock()
	fake.objects[key] = cosObject{
		data:     payload,
		modified: time.Now().Add(-2 * time.Hour),
	}
	fake.mu.Unlock()
	deleted, err := store.Prune(ctx, time.Now().Add(-time.Hour))
	if err != nil || deleted != 1 {
		t.Fatalf("prune: deleted=%d err=%v", deleted, err)
	}
}

func TestNewCOSRequiresConfig(t *testing.T) {
	if _, err := NewCOS(COSConfig{}); err == nil {
		t.Fatal("missing config must fail")
	}
	if _, err := NewCOS(COSConfig{
		BucketURL: "ftp://insecure.example.com",
		SecretID:  "id",
		SecretKey: "key",
	}); err == nil {
		t.Fatal("non-https bucket url must fail")
	}
}
