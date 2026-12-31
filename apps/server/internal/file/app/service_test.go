package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"server/internal/file/domain"
	"server/pkg/apperr"
	"server/pkg/clock"
	serverpb "server/pkg/gen/server"
)

const testComputerID uint64 = 1

type fakeObject struct {
	data     []byte
	modified time.Time
}

type fakeStore struct {
	mu      sync.Mutex
	objects map[string]fakeObject
}

func newFakeStore() *fakeStore {
	return &fakeStore{objects: map[string]fakeObject{}}
}

func (s *fakeStore) Put(
	_ context.Context, key string, size int64, reader io.Reader,
) (bool, error) {
	data, err := io.ReadAll(io.LimitReader(reader, size))
	if err != nil {
		return false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.objects[key]; exists {
		return false, nil
	}
	s.objects[key] = fakeObject{data: data, modified: clock.Now()}
	return true, nil
}

func (s *fakeStore) Stat(_ context.Context, key string) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	object, ok := s.objects[key]
	if !ok {
		return 0, apperr.ErrNotFound
	}
	return int64(len(object.data)), nil
}

func (s *fakeStore) ReadRange(
	_ context.Context, key string, offset, length int64,
) ([]byte, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	object, ok := s.objects[key]
	if !ok {
		return nil, 0, apperr.ErrNotFound
	}
	total := int64(len(object.data))
	if offset < 0 || length < 0 || offset > total {
		return nil, 0, apperr.ErrInvalidArgument
	}
	if remaining := total - offset; length > remaining {
		length = remaining
	}
	return append([]byte{}, object.data[offset:offset+length]...), total, nil
}

func (s *fakeStore) Prune(_ context.Context, olderThan time.Time) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	deleted := 0
	for key, object := range s.objects {
		if object.modified.Before(olderThan) {
			delete(s.objects, key)
			deleted++
		}
	}
	return deleted, nil
}

type fakeDirectStore struct {
	mu      sync.Mutex
	objects map[string][]byte
	deleted []string
}

func newFakeDirectStore() *fakeDirectStore {
	return &fakeDirectStore{objects: map[string][]byte{}}
}

func (s *fakeDirectStore) put(key string, data []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.objects[key] = append([]byte{}, data...)
}

func (s *fakeDirectStore) Stat(_ context.Context, key string) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, ok := s.objects[key]
	if !ok {
		return 0, apperr.ErrNotFound
	}
	return int64(len(data)), nil
}

func (s *fakeDirectStore) ReadRange(
	_ context.Context, key string, offset, length int64,
) ([]byte, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, ok := s.objects[key]
	if !ok {
		return nil, 0, apperr.ErrNotFound
	}
	total := int64(len(data))
	if offset < 0 || length < 0 || offset > total {
		return nil, 0, apperr.ErrInvalidArgument
	}
	if remaining := total - offset; length > remaining {
		length = remaining
	}
	return append([]byte{}, data[offset:offset+length]...), total, nil
}

func (s *fakeDirectStore) Prune(_ context.Context, _ time.Time) (int, error) {
	return 0, nil
}

func (s *fakeDirectStore) PresignPut(
	_ context.Context, _ string, _ int64, ttl time.Duration,
) (domain.PresignedURL, error) {
	return domain.PresignedURL{
		URL:       "https://cos.example/put",
		ExpiresAt: clock.Now().Add(ttl),
	}, nil
}

func (s *fakeDirectStore) PresignGet(
	_ context.Context, _ string, ttl time.Duration,
) (domain.PresignedURL, error) {
	return domain.PresignedURL{
		URL:       "https://cos.example/get",
		ExpiresAt: clock.Now().Add(ttl),
	}, nil
}

func (s *fakeDirectStore) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.objects, key)
	s.deleted = append(s.deleted, key)
	return nil
}

func testEnvelope(sha256 string, chunks ...[]byte) []byte {
	header := make([]byte, domain.EnvelopeHeaderSize)
	copy(header[0:4], domain.EnvelopeMagic)
	header[4] = domain.EnvelopeVersion
	binary.LittleEndian.PutUint32(header[5:9], domain.CanonicalEnvelopeChunkBytes)
	decoded, err := hex.DecodeString(sha256)
	if err != nil || len(decoded) != 32 {
		panic("invalid test sha256")
	}
	copy(header[9:41], decoded)
	output := append([]byte{}, header...)
	for _, chunk := range chunks {
		frame := make([]byte, 4+12+len(chunk)+16)
		binary.LittleEndian.PutUint32(frame[0:4], uint32(len(chunk)))
		output = append(output, frame...)
	}
	return output
}

const testUserID uint64 = 1

func configureTest(t *testing.T, store domain.Store, options Options) {
	t.Helper()
	if options.StagingDir == "" {
		options.StagingDir = t.TempDir()
	}
	if err := Configure(store, options); err != nil {
		t.Fatal(err)
	}
}

func objectKey(sha256 string) string {
	return "u/1/c/1/k/" + strings.Repeat("a", 32) + "/" + sha256
}

func uploadStagedObject(t *testing.T, sha256 string, plaintextSize int64, envelope []byte) {
	t.Helper()
	grant, err := FileApp.Begin(
		context.Background(),
		testUserID, testComputerID, strings.Repeat("a", 32), sha256, plaintextSize,
	)
	if err != nil {
		t.Fatal(err)
	}
	if grant.Direct || grant.UploadID == "" {
		t.Fatalf("grant = %+v, want staged", grant)
	}
	if _, err := FileApp.Append(testUserID, grant.UploadID, 0, envelope); err != nil {
		t.Fatal(err)
	}
	if _, _, err := FileApp.CommitStaged(context.Background(), testUserID, grant.UploadID); err != nil {
		t.Fatal(err)
	}
}

func TestUploadCommitAndRead(t *testing.T) {
	store := newFakeStore()
	configureTest(t, store, Options{})
	sha256 := strings.Repeat("b", 64)
	envelope := testEnvelope(sha256, []byte("hello"))
	uploadStagedObject(t, sha256, 5, envelope)

	key := objectKey(sha256)
	size, err := FileApp.Stat(context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256)
	if err != nil || size != int64(len(envelope)) {
		t.Fatalf("stat: size=%d err=%v", size, err)
	}
	data, total, err := FileApp.Read(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 0, 5,
	)
	if err != nil || total != int64(len(envelope)) || !bytes.Equal(data, envelope[:5]) {
		t.Fatalf("read: data=%q total=%d err=%v", data, total, err)
	}
	store.mu.Lock()
	_, exists := store.objects[key]
	store.mu.Unlock()
	if !exists {
		t.Fatal("expected object stored")
	}
}

func TestCommitRejectsPlaintext(t *testing.T) {
	store := newFakeStore()
	configureTest(t, store, Options{})
	grant, err := FileApp.Begin(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), strings.Repeat("b", 64), 5,
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := FileApp.Append(testUserID, grant.UploadID, 0, []byte("plain")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := FileApp.CommitStaged(context.Background(), testUserID, grant.UploadID); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_INVALID) {
		t.Fatalf("commit err = %v, want invalid", err)
	}
	store.mu.Lock()
	count := len(store.objects)
	store.mu.Unlock()
	if count != 0 {
		t.Fatalf("stored %d objects after invalid commit", count)
	}
}

func TestCommitStagedRejectsIncompleteCiphertext(t *testing.T) {
	sha256 := strings.Repeat("b", 64)
	header := testEnvelope(sha256, []byte("hello"))[:domain.EnvelopeHeaderSize]

	t.Run("zero-byte upload", func(t *testing.T) {
		store := newFakeStore()
		configureTest(t, store, Options{})
		grant, err := FileApp.Begin(
			context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 0,
		)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := FileApp.CommitStaged(context.Background(), testUserID, grant.UploadID); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_INVALID) {
			t.Fatalf("zero-byte commit err = %v, want invalid", err)
		}
		store.mu.Lock()
		count := len(store.objects)
		store.mu.Unlock()
		if count != 0 {
			t.Fatalf("stored %d objects after zero-byte commit", count)
		}
	})

	t.Run("truncated envelope", func(t *testing.T) {
		store := newFakeStore()
		configureTest(t, store, Options{})
		grant, err := FileApp.Begin(
			context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 5,
		)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := FileApp.Append(testUserID, grant.UploadID, 0, header); err != nil {
			t.Fatal(err)
		}
		if _, _, err := FileApp.CommitStaged(context.Background(), testUserID, grant.UploadID); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_INVALID) {
			t.Fatalf("truncated commit err = %v, want invalid", err)
		}
		store.mu.Lock()
		count := len(store.objects)
		store.mu.Unlock()
		if count != 0 {
			t.Fatalf("stored %d objects after truncated commit", count)
		}
	})

	t.Run("empty plaintext envelope", func(t *testing.T) {
		store := newFakeStore()
		configureTest(t, store, Options{})
		envelope := testEnvelope(sha256)
		grant, err := FileApp.Begin(
			context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 0,
		)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := FileApp.Append(testUserID, grant.UploadID, 0, envelope); err != nil {
			t.Fatal(err)
		}
		_, size, err := FileApp.CommitStaged(context.Background(), testUserID, grant.UploadID)
		if err != nil || size != domain.EnvelopeHeaderSize {
			t.Fatalf("empty commit size=%d err=%v", size, err)
		}
	})
}

func TestAppendIdempotent(t *testing.T) {
	configureTest(t, newFakeStore(), Options{})
	sha256 := strings.Repeat("b", 64)
	envelope := testEnvelope(sha256, []byte("hello"))
	grant, err := FileApp.Begin(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 5,
	)
	if err != nil {
		t.Fatal(err)
	}
	first, err := FileApp.Append(testUserID, grant.UploadID, 0, envelope)
	if err != nil || first != int64(len(envelope)) {
		t.Fatalf("first append: accepted=%d err=%v", first, err)
	}
	second, err := FileApp.Append(testUserID, grant.UploadID, 0, envelope)
	if err != nil || second != first {
		t.Fatalf("idempotent append: accepted=%d err=%v", second, err)
	}
	if _, err := FileApp.Append(testUserID, grant.UploadID, 0, []byte("different")); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_APPEND_CONFLICT) {
		t.Fatalf("conflicting append err = %v", err)
	}
}

func TestUploadLimits(t *testing.T) {
	configureTest(t, newFakeStore(), Options{
		MaxBytes:       10,
		MaxAppendBytes: 4,
		MaxUploads:     1,
	})
	if _, err := FileApp.Begin(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), strings.Repeat("b", 64), 11,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TOO_LARGE) {
		t.Fatalf("oversize begin err = %v", err)
	}
	grant, err := FileApp.Begin(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), strings.Repeat("b", 64), 10,
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := FileApp.Append(testUserID, grant.UploadID, 0, make([]byte, 5)); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OFFSET_INVALID) {
		t.Fatalf("oversize append err = %v", err)
	}
	if _, err := FileApp.Begin(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), strings.Repeat("c", 64), 10,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_UPLOAD_LIMIT_EXCEEDED) {
		t.Fatalf("max uploads err = %v", err)
	}
}

func TestKeyNamespace(t *testing.T) {
	store := newFakeStore()
	configureTest(t, store, Options{})
	sha256 := strings.Repeat("b", 64)
	envelope := testEnvelope(sha256, []byte("hello"))
	for _, keyID := range []string{strings.Repeat("a", 32), strings.Repeat("c", 32)} {
		grant, err := FileApp.Begin(context.Background(), testUserID, testComputerID, keyID, sha256, 5)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := FileApp.Append(testUserID, grant.UploadID, 0, envelope); err != nil {
			t.Fatal(err)
		}
		if _, _, err := FileApp.CommitStaged(context.Background(), testUserID, grant.UploadID); err != nil {
			t.Fatal(err)
		}
	}
	store.mu.Lock()
	count := len(store.objects)
	store.mu.Unlock()
	if count != 2 {
		t.Fatalf("stored objects = %d, want 2", count)
	}
}

func TestPruneExpired(t *testing.T) {
	now := time.Now()
	originalClock := clock.Now
	clock.Now = func() time.Time { return now }
	t.Cleanup(func() { clock.Now = originalClock })

	store := newFakeStore()
	configureTest(t, store, Options{TTL: time.Hour})
	sha256 := strings.Repeat("b", 64)
	uploadStagedObject(t, sha256, 5, testEnvelope(sha256, []byte("hello")))
	now = now.Add(2 * time.Hour)
	if err := FileApp.PruneExpired(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := FileApp.Stat(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_NOT_FOUND) {
		t.Fatalf("stat after prune err = %v", err)
	}
}

func TestDefaultAppendAllowsFullCiphertextChunk(t *testing.T) {
	store := newFakeStore()
	configureTest(t, store, Options{})
	sha256 := strings.Repeat("b", 64)
	chunks := make([][]byte, 8)
	for index := range chunks {
		chunks[index] = bytes.Repeat([]byte{byte(index + 1)}, 64*1024)
	}
	envelope := testEnvelope(sha256, chunks...)
	plaintextSize := int64(512 * 1024)
	grant, err := FileApp.Begin(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, plaintextSize,
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := FileApp.Append(testUserID, grant.UploadID, 0, envelope[:domain.EnvelopeHeaderSize]); err != nil {
		t.Fatal(err)
	}
	frames := envelope[domain.EnvelopeHeaderSize:]
	if len(frames) <= 512*1024 {
		t.Fatalf("test frame bundle = %d, want > 512 KiB", len(frames))
	}
	if _, err := FileApp.Append(
		testUserID, grant.UploadID, int64(domain.EnvelopeHeaderSize), frames,
	); err != nil {
		t.Fatalf("append encrypted 512 KiB chunk: %v", err)
	}
	if _, _, err := FileApp.CommitStaged(context.Background(), testUserID, grant.UploadID); err != nil {
		t.Fatalf("commit: %v", err)
	}
}

func TestBeginDirectReturnsPresignedURL(t *testing.T) {
	store := newFakeDirectStore()
	configureTest(t, store, Options{})
	grant, err := FileApp.Begin(
		context.Background(),
		testUserID, testComputerID, strings.Repeat("a", 32), strings.Repeat("b", 64), 1000,
	)
	if err != nil {
		t.Fatal(err)
	}
	expected, err := domain.CanonicalCiphertextSize(1000)
	if err != nil {
		t.Fatal(err)
	}
	if !grant.Direct || grant.URL != "https://cos.example/put" ||
		grant.CiphertextSize != expected || grant.UploadID != "" {
		t.Fatalf("grant = %+v", grant)
	}
	if !grant.ExpiresAt.After(clock.Now()) {
		t.Fatalf("expires at = %v", grant.ExpiresAt)
	}
	store.mu.Lock()
	count := len(store.objects)
	store.mu.Unlock()
	if count != 0 {
		t.Fatalf("direct begin created %d objects", count)
	}
}

func TestCommitDirectVerifiesObject(t *testing.T) {
	store := newFakeDirectStore()
	configureTest(t, store, Options{})
	sha256 := strings.Repeat("b", 64)
	envelope := testEnvelope(sha256, []byte("hello"))
	store.put(objectKey(sha256), envelope)

	fileID, size, err := FileApp.CommitDirect(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 5,
	)
	if err != nil || fileID != sha256 || size != int64(len(envelope)) {
		t.Fatalf("commit: file=%q size=%d err=%v", fileID, size, err)
	}
	if _, _, err := FileApp.CommitDirect(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 6,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_INVALID) {
		t.Fatalf("size mismatch err = %v", err)
	}
}

func TestCommitDirectDeletesInvalidObject(t *testing.T) {
	store := newFakeDirectStore()
	configureTest(t, store, Options{})
	sha256 := strings.Repeat("b", 64)
	key := objectKey(sha256)

	store.put(key, []byte("plain"))
	if _, _, err := FileApp.CommitDirect(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 5,
	); err == nil {
		t.Fatal("plaintext commit must fail")
	}
	store.mu.Lock()
	_, exists := store.objects[key]
	deleted := len(store.deleted)
	store.mu.Unlock()
	if exists || deleted != 1 {
		t.Fatalf("object exists=%v deleted=%d", exists, deleted)
	}

	badMagic := testEnvelope(sha256, []byte("hello"))
	badMagic[0] = 'X'
	store.put(key, badMagic)
	if _, _, err := FileApp.CommitDirect(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256, 5,
	); err == nil {
		t.Fatal("bad magic commit must fail")
	}
}

func TestDirectRejectsChunkedOperations(t *testing.T) {
	store := newFakeDirectStore()
	configureTest(t, store, Options{})
	if _, err := FileApp.Append(testUserID, "upload", 0, []byte("x")); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TRANSPORT_UNSUPPORTED) {
		t.Fatalf("append err = %v", err)
	}
	if err := FileApp.Abort(testUserID, "upload"); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TRANSPORT_UNSUPPORTED) {
		t.Fatalf("abort err = %v", err)
	}
	if _, _, err := FileApp.Read(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), strings.Repeat("b", 64), 0, 1,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TRANSPORT_UNSUPPORTED) {
		t.Fatalf("read err = %v", err)
	}
}

func TestDownloadURLModes(t *testing.T) {
	staged := newFakeStore()
	configureTest(t, staged, Options{})
	sha256 := strings.Repeat("b", 64)
	envelope := testEnvelope(sha256, []byte("hello"))
	uploadStagedObject(t, sha256, 5, envelope)
	grant, err := FileApp.DownloadURL(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256,
	)
	if err != nil || grant.Direct || grant.CiphertextSize != int64(len(envelope)) {
		t.Fatalf("staged download grant = %+v err=%v", grant, err)
	}

	direct := newFakeDirectStore()
	configureTest(t, direct, Options{})
	direct.put(objectKey(sha256), envelope)
	grant, err = FileApp.DownloadURL(
		context.Background(), testUserID, testComputerID, strings.Repeat("a", 32), sha256,
	)
	if err != nil || !grant.Direct || grant.URL != "https://cos.example/get" {
		t.Fatalf("direct download grant = %+v err=%v", grant, err)
	}
}

type plainStore struct{}

func (*plainStore) Stat(context.Context, string) (int64, error) {
	return 0, apperr.ErrNotFound
}
func (*plainStore) ReadRange(context.Context, string, int64, int64) ([]byte, int64, error) {
	return nil, 0, apperr.ErrNotFound
}
func (*plainStore) Prune(context.Context, time.Time) (int, error) { return 0, nil }

type hybridStore struct{ *fakeStore }

func (s *hybridStore) PresignPut(context.Context, string, int64, time.Duration) (domain.PresignedURL, error) {
	return domain.PresignedURL{}, nil
}
func (s *hybridStore) PresignGet(context.Context, string, time.Duration) (domain.PresignedURL, error) {
	return domain.PresignedURL{}, nil
}
func (s *hybridStore) Delete(context.Context, string) error { return nil }

func TestConfigureRequiresExactlyOneCapability(t *testing.T) {
	if err := Configure(&plainStore{}, Options{}); err == nil {
		t.Fatal("store without capability must fail")
	}
	if err := Configure(&hybridStore{fakeStore: newFakeStore()}, Options{}); err == nil {
		t.Fatal("store with both capabilities must fail")
	}
}
