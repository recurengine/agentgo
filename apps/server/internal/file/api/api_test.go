package api_test

import (
	"context"
	"encoding/binary"
	"fmt"
	"strings"
	"testing"
	"time"

	authdomain "server/internal/auth/domain"
	fileapi "server/internal/file/api"
	fileapp "server/internal/file/app"
	"server/internal/file/domain"
	filerepo "server/internal/file/repo"
	mobileapp "server/internal/mobile/app"
	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
	"server/pkg/md"
	"server/pkg/testutil"
)

func session(user *authdomain.User, kind authdomain.SessionKind) *md.SessionInfo {
	return &md.SessionInfo{UserID: user.ID, Kind: string(kind)}
}

func testEnvelope() []byte {
	header := make([]byte, domain.EnvelopeHeaderSize)
	copy(header[0:4], domain.EnvelopeMagic)
	header[4] = domain.EnvelopeVersion
	binary.LittleEndian.PutUint32(header[5:9], domain.CanonicalEnvelopeChunkBytes)
	for index := 9; index < domain.EnvelopeHeaderSize; index++ {
		header[index] = 1
	}
	frame := make([]byte, 4+12+3+16)
	binary.LittleEndian.PutUint32(frame[0:4], 3)
	return append(header, frame...)
}

func testSHA256() string {
	return strings.Repeat("01", 32)
}

type directStore struct {
	objects map[string][]byte
	deleted []string
}

func newDirectStore() *directStore {
	return &directStore{objects: map[string][]byte{}}
}

func (s *directStore) Stat(_ context.Context, key string) (int64, error) {
	data, ok := s.objects[key]
	if !ok {
		return 0, apperr.ErrNotFound
	}
	return int64(len(data)), nil
}

func (s *directStore) ReadRange(
	_ context.Context, key string, offset, length int64,
) ([]byte, int64, error) {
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

func (s *directStore) Prune(context.Context, time.Time) (int, error) { return 0, nil }

func (s *directStore) PresignPut(
	_ context.Context, _ string, _ int64, ttl time.Duration,
) (domain.PresignedURL, error) {
	return domain.PresignedURL{URL: "https://cos.example/put", ExpiresAt: time.Now().Add(ttl)}, nil
}

func (s *directStore) PresignGet(
	_ context.Context, _ string, ttl time.Duration,
) (domain.PresignedURL, error) {
	return domain.PresignedURL{URL: "https://cos.example/get", ExpiresAt: time.Now().Add(ttl)}, nil
}

func (s *directStore) Delete(_ context.Context, key string) error {
	delete(s.objects, key)
	s.deleted = append(s.deleted, key)
	return nil
}

func setupPairing(t *testing.T) (*authdomain.User, uint64) {
	t.Helper()
	testutil.Setup(t)
	user, _ := testutil.SeedLogin(t, fmt.Sprintf("file-api-%d@example.com", time.Now().UnixNano()))
	computer, err := mobileapp.MobileApp.RegisterComputer(
		user.ID, fmt.Sprintf("computer-%d", time.Now().UnixNano()), "File API",
	)
	if err != nil {
		t.Fatal(err)
	}
	credential, _, err := mobileapp.MobileApp.CreateLoginCredential(user.ID, computer.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "device-1", "Pixel", 0,
	); err != nil {
		t.Fatal(err)
	}
	return user, computer.ID
}

func TestUploadAndPairedRead(t *testing.T) {
	user, computerID := setupPairing(t)
	store, err := filerepo.NewLocal(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := fileapp.Configure(store, fileapp.Options{StagingDir: t.TempDir()}); err != nil {
		t.Fatal(err)
	}

	envelope := testEnvelope()
	sha256 := testSHA256()
	keyID := strings.Repeat("a", 32)
	daemon := session(user, authdomain.SessionKindDaemon)
	mobile := session(user, authdomain.SessionKindMobile)

	begin, err := fileapi.FileAPI.BeginFileUpload(md.WithSession(context.Background(), daemon), &serverpb.BeginFileUploadRequest{
		ComputerId:    computerID,
		KeyId:         keyID,
		Sha256:        sha256,
		PlaintextSize: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	staged := begin.GetStaged()
	if staged == nil || staged.UploadId == "" {
		t.Fatalf("begin reply = %#v", begin)
	}
	if _, err := fileapi.FileAPI.AppendFileUpload(md.WithSession(context.Background(), daemon), &serverpb.AppendFileUploadRequest{
		UploadId: staged.UploadId,
		Offset:   0,
		Data:     envelope,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := fileapi.FileAPI.CommitFileUpload(md.WithSession(context.Background(), daemon), &serverpb.CommitFileUploadRequest{
		Source: &serverpb.CommitFileUploadRequest_UploadId{UploadId: staged.UploadId},
	}); err != nil {
		t.Fatal(err)
	}

	download, err := fileapi.FileAPI.GetFileDownloadURL(md.WithSession(context.Background(), mobile), &serverpb.GetFileDownloadURLRequest{
		ComputerId: computerID,
		DeviceId:   "device-1",
		KeyId:      keyID,
		Sha256:     sha256,
	})
	if err != nil {
		t.Fatal(err)
	}
	proxied := download.GetProxied()
	if proxied == nil || proxied.CiphertextSize != int64(len(envelope)) {
		t.Fatalf("download reply = %#v", download)
	}

	reply, err := fileapi.FileAPI.ReadFileChunk(md.WithSession(context.Background(), mobile), &serverpb.ReadFileChunkRequest{
		ComputerId: computerID,
		DeviceId:   "device-1",
		KeyId:      keyID,
		Sha256:     sha256,
		Offset:     0,
		Length:     5,
	})
	if err != nil {
		t.Fatal(err)
	}
	if string(reply.Data) != string(envelope[:5]) || reply.TotalSize != int64(len(envelope)) {
		t.Fatalf("read reply = %#v", reply)
	}

	if _, err := fileapi.FileAPI.ReadFileChunk(md.WithSession(context.Background(), mobile), &serverpb.ReadFileChunkRequest{
		ComputerId: computerID,
		DeviceId:   "other-device",
		KeyId:      keyID,
		Sha256:     sha256,
		Offset:     0,
		Length:     5,
	}); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_PAIRING_REQUIRED) {
		t.Fatalf("unpaired read err = %v, want pairing required", err)
	}
}

func TestStagedCommitRejectsMissingCiphertext(t *testing.T) {
	user, computerID := setupPairing(t)
	store, err := filerepo.NewLocal(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := fileapp.Configure(store, fileapp.Options{StagingDir: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	sha256 := testSHA256()
	keyID := strings.Repeat("a", 32)
	daemon := session(user, authdomain.SessionKindDaemon)
	objectKey, err := domain.ObjectKey(user.ID, computerID, keyID, sha256)
	if err != nil {
		t.Fatal(err)
	}

	assertRejected := func(t *testing.T, begin *serverpb.BeginFileUploadReply, appendData []byte) {
		t.Helper()
		staged := begin.GetStaged()
		if staged == nil || staged.UploadId == "" {
			t.Fatalf("begin reply = %#v", begin)
		}
		if appendData != nil {
			if _, err := fileapi.FileAPI.AppendFileUpload(md.WithSession(context.Background(), daemon), &serverpb.AppendFileUploadRequest{
				UploadId: staged.UploadId,
				Offset:   0,
				Data:     appendData,
			}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := fileapi.FileAPI.CommitFileUpload(md.WithSession(context.Background(), daemon), &serverpb.CommitFileUploadRequest{
			Source: &serverpb.CommitFileUploadRequest_UploadId{UploadId: staged.UploadId},
		}); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_INVALID) {
			t.Fatalf("commit err = %v, want invalid", err)
		}
		if _, err := store.Stat(context.Background(), objectKey); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
			t.Fatalf("stat after rejected commit err = %v, want not found", err)
		}
	}

	t.Run("zero-byte upload", func(t *testing.T) {
		begin, err := fileapi.FileAPI.BeginFileUpload(md.WithSession(context.Background(), daemon), &serverpb.BeginFileUploadRequest{
			ComputerId:    computerID,
			KeyId:         keyID,
			Sha256:        sha256,
			PlaintextSize: 0,
		})
		if err != nil {
			t.Fatal(err)
		}
		assertRejected(t, begin, nil)
	})

	t.Run("truncated envelope", func(t *testing.T) {
		envelope := testEnvelope()
		begin, err := fileapi.FileAPI.BeginFileUpload(md.WithSession(context.Background(), daemon), &serverpb.BeginFileUploadRequest{
			ComputerId:    computerID,
			KeyId:         keyID,
			Sha256:        sha256,
			PlaintextSize: 3,
		})
		if err != nil {
			t.Fatal(err)
		}
		assertRejected(t, begin, envelope[:domain.EnvelopeHeaderSize])
	})
}

func TestDirectUploadAndPairedDownload(t *testing.T) {
	user, computerID := setupPairing(t)
	store := newDirectStore()
	if err := fileapp.Configure(store, fileapp.Options{}); err != nil {
		t.Fatal(err)
	}

	envelope := testEnvelope()
	sha256 := testSHA256()
	keyID := strings.Repeat("a", 32)
	daemon := session(user, authdomain.SessionKindDaemon)
	mobile := session(user, authdomain.SessionKindMobile)

	begin, err := fileapi.FileAPI.BeginFileUpload(md.WithSession(context.Background(), daemon), &serverpb.BeginFileUploadRequest{
		ComputerId:    computerID,
		KeyId:         keyID,
		Sha256:        sha256,
		PlaintextSize: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	direct := begin.GetDirect()
	if direct == nil || direct.UploadUrl == "" || direct.CiphertextSize != int64(len(envelope)) {
		t.Fatalf("begin reply = %#v", begin)
	}

	key, err := domain.ObjectKey(user.ID, computerID, keyID, sha256)
	if err != nil {
		t.Fatal(err)
	}
	store.objects[key] = envelope
	commit, err := fileapi.FileAPI.CommitFileUpload(md.WithSession(context.Background(), daemon), &serverpb.CommitFileUploadRequest{
		Source: &serverpb.CommitFileUploadRequest_Direct{
			Direct: &serverpb.DirectUploadCommit{
				ComputerId:    computerID,
				KeyId:         keyID,
				Sha256:        sha256,
				PlaintextSize: 3,
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if commit.FileId != sha256 || commit.CiphertextSize != int64(len(envelope)) {
		t.Fatalf("commit reply = %#v", commit)
	}

	download, err := fileapi.FileAPI.GetFileDownloadURL(md.WithSession(context.Background(), mobile), &serverpb.GetFileDownloadURLRequest{
		ComputerId: computerID,
		DeviceId:   "device-1",
		KeyId:      keyID,
		Sha256:     sha256,
	})
	if err != nil {
		t.Fatal(err)
	}
	directDownload := download.GetDirect()
	if directDownload == nil || directDownload.DownloadUrl == "" ||
		directDownload.CiphertextSize != int64(len(envelope)) {
		t.Fatalf("download reply = %#v", download)
	}

	if _, err := fileapi.FileAPI.ReadFileChunk(md.WithSession(context.Background(), mobile), &serverpb.ReadFileChunkRequest{
		ComputerId: computerID,
		DeviceId:   "device-1",
		KeyId:      keyID,
		Sha256:     sha256,
		Offset:     0,
		Length:     5,
	}); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TRANSPORT_UNSUPPORTED) {
		t.Fatalf("direct read err = %v, want failed precondition", err)
	}

	if _, err := fileapi.FileAPI.GetFileDownloadURL(md.WithSession(context.Background(), mobile), &serverpb.GetFileDownloadURLRequest{
		ComputerId: computerID,
		DeviceId:   "other-device",
		KeyId:      keyID,
		Sha256:     sha256,
	}); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_PAIRING_REQUIRED) {
		t.Fatalf("unpaired download err = %v, want pairing required", err)
	}
}
