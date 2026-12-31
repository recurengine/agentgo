package md_test

import (
	"context"
	"sync"
	"testing"

	"server/pkg/md"
)

func TestInitContextIsIdempotent(t *testing.T) {
	ctx := md.InitContext(context.Background())
	if md.InitContext(ctx) != ctx {
		t.Fatal("InitContext 应复用已有容器")
	}
	if md.GetSession(ctx) != nil || md.GetUserID(ctx) != 0 {
		t.Fatal("新容器不应包含会话")
	}
}

func TestSessionWrittenByInnerContextIsVisibleToOuter(t *testing.T) {
	outer := md.InitContext(context.Background())
	inner, cancel := context.WithCancel(outer)
	defer cancel()

	session := &md.SessionInfo{UserID: 7, SessionID: "sid-1", Kind: "daemon"}
	if md.WithSession(inner, session) != inner {
		t.Fatal("WithSession 应复用已有容器并返回原 context")
	}
	if got := md.GetSession(outer); got != session {
		t.Fatalf("外层应读到内层写入的会话: %+v", got)
	}
	if got := md.GetUserID(outer); got != 7 {
		t.Fatalf("GetUserID = %d, want 7", got)
	}
}

func TestWithSessionWithoutPrepare(t *testing.T) {
	base := context.Background()
	ctx := md.WithSession(base, &md.SessionInfo{UserID: 42})
	if got := md.GetUserID(ctx); got != 42 {
		t.Fatalf("GetUserID = %d, want 42", got)
	}
	if md.GetSession(base) != nil {
		t.Fatal("未初始化的外层 context 不应共享会话")
	}
}

func TestMissingSession(t *testing.T) {
	if session := md.GetSession(context.Background()); session != nil {
		t.Fatalf("无容器时 GetSession = %+v, want nil", session)
	}
	if userID := md.GetUserID(context.Background()); userID != 0 {
		t.Fatalf("无容器时 GetUserID = %d, want 0", userID)
	}
	if userID := md.GetUserID(md.InitContext(context.Background())); userID != 0 {
		t.Fatalf("空容器 GetUserID = %d, want 0", userID)
	}
}

func TestSessionConcurrentAccess(t *testing.T) {
	ctx := md.InitContext(context.Background())
	var workers sync.WaitGroup
	workers.Add(2)
	go func() {
		defer workers.Done()
		for index := range 100 {
			md.WithSession(ctx, &md.SessionInfo{UserID: uint64(index + 1)})
		}
	}()
	go func() {
		defer workers.Done()
		for range 100 {
			_ = md.GetSession(ctx)
			_ = md.GetUserID(ctx)
		}
	}()
	workers.Wait()
}
