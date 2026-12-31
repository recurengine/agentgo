// Package md 提供请求级共享元数据：已认证会话快照经 context 在拦截器与 handler 间传递。
//
// 容器每请求一份且可就地更新：日志拦截器位于鉴权拦截器外层，必须在 handler 返回后
// 读取内层写入的身份，因此使用可变容器而不是不可变的 context 值。约定鉴权拦截器
// 只写一次，其余调用方只读；容器内部加锁以兼容 handler 派生的 goroutine。
package md

import (
	"context"
	"sync"
)

// SessionInfo 是已认证请求的会话快照；只含鉴权所需的会话字段，
// 用户资料由需要它的 handler 按需加载。
type SessionInfo struct {
	UserID    uint64
	SessionID string
	// Kind 是 authdomain.SessionKind 的字符串值；pkg 不依赖 internal。
	Kind string
}

type requestContext struct {
	mu      sync.RWMutex
	session *SessionInfo
}

type requestContextKey struct{}

// InitContext 初始化请求级共享容器；重复调用复用已有容器，不清空已写入的身份。
func InitContext(ctx context.Context) context.Context {
	if _, ok := ctx.Value(requestContextKey{}).(*requestContext); ok {
		return ctx
	}
	return context.WithValue(ctx, requestContextKey{}, new(requestContext))
}

// WithSession 把已认证会话写入请求级容器；ctx 中没有容器时先初始化。
// 返回的 context 与原 ctx 共享同一容器，外层调用方在 handler 返回后可读取。
func WithSession(ctx context.Context, session *SessionInfo) context.Context {
	if session == nil {
		return ctx
	}
	ctx = InitContext(ctx)
	container := ctx.Value(requestContextKey{}).(*requestContext)
	container.mu.Lock()
	container.session = session
	container.mu.Unlock()
	return ctx
}

// GetSession 读取 context 中的会话；缺失时返回 nil。
func GetSession(ctx context.Context) *SessionInfo {
	container, ok := ctx.Value(requestContextKey{}).(*requestContext)
	if !ok {
		return nil
	}
	container.mu.RLock()
	defer container.mu.RUnlock()
	return container.session
}

// GetUserID 读取当前会话的用户 ID；缺失时返回 0。
// 受保护 RPC 的鉴权由拦截器保证，handler 只消费身份，不用 0 做鉴权判断。
func GetUserID(ctx context.Context) uint64 {
	if session := GetSession(ctx); session != nil {
		return session.UserID
	}
	return 0
}
