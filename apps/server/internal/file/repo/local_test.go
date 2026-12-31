package repo

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
)

func testObjectKey() string {
	return "u/user-1/c/computer-1/k/" + strings.Repeat("a", 32) + "/" + strings.Repeat("b", 64)
}

func TestLocalStorePutStatRead(t *testing.T) {
	store, err := NewLocal(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	key := testObjectKey()
	payload := []byte("ciphertext bytes")

	created, err := store.Put(ctx, key, int64(len(payload)), bytes.NewReader(payload))
	if err != nil || !created {
		t.Fatalf("put: created=%v err=%v", created, err)
	}
	created, err = store.Put(ctx, key, int64(len(payload)), bytes.NewReader(payload))
	if err != nil || created {
		t.Fatalf("second put: created=%v err=%v", created, err)
	}

	size, err := store.Stat(ctx, key)
	if err != nil || size != int64(len(payload)) {
		t.Fatalf("stat: size=%d err=%v", size, err)
	}

	data, total, err := store.ReadRange(ctx, key, 3, 5)
	if err != nil || total != int64(len(payload)) || string(data) != "herte" {
		t.Fatalf("read range: data=%q total=%d err=%v", data, total, err)
	}
	data, total, err = store.ReadRange(ctx, key, int64(len(payload)), 10)
	if err != nil || total != int64(len(payload)) || len(data) != 0 {
		t.Fatalf("read at end: data=%q total=%d err=%v", data, total, err)
	}
	if _, _, err := store.ReadRange(ctx, key, -1, 1); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("negative offset err = %v", err)
	}

	if _, err := store.Stat(ctx, "missing"); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		t.Fatalf("missing stat err = %v", err)
	}
}

func TestLocalStoreRejectsUnsafeKey(t *testing.T) {
	store, err := NewLocal(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"../escape", "/absolute", "u/../../x"} {
		if _, err := store.Put(context.Background(), key, 1, bytes.NewReader([]byte("x"))); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
			t.Fatalf("key %q err = %v, want invalid", key, err)
		}
	}
}

func TestLocalStorePrune(t *testing.T) {
	root := t.TempDir()
	store, err := NewLocal(root)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	key := testObjectKey()
	if _, err := store.Put(ctx, key, 3, bytes.NewReader([]byte("abc"))); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, filepath.FromSlash(key))
	old := time.Now().Add(-2 * time.Hour)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	staging := filepath.Join(root, localStagingDir)
	if err := os.MkdirAll(staging, 0o700); err != nil {
		t.Fatal(err)
	}
	staged := filepath.Join(staging, "upload-1")
	if err := os.WriteFile(staged, []byte("staged"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(staged, old, old); err != nil {
		t.Fatal(err)
	}
	deleted, err := store.Prune(ctx, time.Now().Add(-time.Hour))
	if err != nil || deleted != 1 {
		t.Fatalf("prune: deleted=%d err=%v", deleted, err)
	}
	if _, err := store.Stat(ctx, key); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		t.Fatalf("stat after prune err = %v", err)
	}
	if _, err := os.Stat(staged); err != nil {
		t.Fatalf("staging must survive object prune: %v", err)
	}
}
