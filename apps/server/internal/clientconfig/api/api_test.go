package api_test

import (
	"context"
	"testing"

	clientconfigapi "server/internal/clientconfig/api"
	fileapp "server/internal/file/app"
	filerepo "server/internal/file/repo"
	serverpb "server/pkg/gen/server"
)

func configureFiles(t *testing.T, maxBytes int64) {
	t.Helper()
	store, err := filerepo.NewLocal(t.TempDir())
	if err != nil {
		t.Fatalf("new local store: %v", err)
	}
	if err := fileapp.Configure(store, fileapp.Options{
		StagingDir: t.TempDir(),
		MaxBytes:   maxBytes,
	}); err != nil {
		t.Fatalf("configure file app: %v", err)
	}
}

func TestGetConfigReturnsEffectiveFileLimit(t *testing.T) {
	configureFiles(t, 64<<10)
	reply, err := clientconfigapi.ClientConfigAPI.GetConfig(context.Background(), &serverpb.GetConfigRequest{})
	if err != nil {
		t.Fatalf("get config: %v", err)
	}
	if got := reply.GetConfig().GetFileStorage().GetMaxPlaintextBytes(); got != 64<<10 {
		t.Fatalf("max plaintext bytes = %d, want %d", got, 64<<10)
	}
}

func TestGetConfigDefaultsToFileDefaultMaxBytes(t *testing.T) {
	configureFiles(t, 0)
	reply, err := clientconfigapi.ClientConfigAPI.GetConfig(context.Background(), &serverpb.GetConfigRequest{})
	if err != nil {
		t.Fatalf("get config: %v", err)
	}
	if got := reply.GetConfig().GetFileStorage().GetMaxPlaintextBytes(); got != fileapp.DefaultMaxBytes {
		t.Fatalf("max plaintext bytes = %d, want %d", got, fileapp.DefaultMaxBytes)
	}
}
