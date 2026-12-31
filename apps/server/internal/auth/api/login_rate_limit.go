package api

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"server/pkg/clock"
	serverpb "server/pkg/gen/server"
	"server/pkg/httpx"
)

// LoginRateLimitConfig 描述公开登录 RPC 的令牌桶参数；Login 与 PollLogin 共享额度。
type LoginRateLimitConfig struct {
	IPBurst      int
	IPRefill     time.Duration
	GlobalBurst  int
	GlobalRefill time.Duration
}

var defaultLoginRateLimit = LoginRateLimitConfig{
	IPBurst:      20,
	IPRefill:     2 * time.Second,
	GlobalBurst:  200,
	GlobalRefill: 200 * time.Millisecond,
}

var loginRateLimiter atomic.Pointer[loginLimiter]

func init() {
	ConfigureLoginRateLimit(defaultLoginRateLimit)
}

// ConfigureLoginRateLimit 替换进程级登录限流器；服务启动时由配置装配，测试用于注入确定参数。
func ConfigureLoginRateLimit(cfg LoginRateLimitConfig) {
	if cfg.IPBurst <= 0 {
		cfg.IPBurst = defaultLoginRateLimit.IPBurst
	}
	if cfg.IPRefill <= 0 {
		cfg.IPRefill = defaultLoginRateLimit.IPRefill
	}
	if cfg.GlobalBurst <= 0 {
		cfg.GlobalBurst = defaultLoginRateLimit.GlobalBurst
	}
	if cfg.GlobalRefill <= 0 {
		cfg.GlobalRefill = defaultLoginRateLimit.GlobalRefill
	}
	loginRateLimiter.Store(newLoginLimiter(cfg))
}

// ResetLoginRateLimit 恢复默认限流参数并清空桶状态。
func ResetLoginRateLimit() {
	ConfigureLoginRateLimit(defaultLoginRateLimit)
}

func isRateLimitedLoginProcedure(procedure string) bool {
	return procedure == serverpb.AuthService_Login_FullMethodName ||
		procedure == serverpb.AuthService_PollLogin_FullMethodName
}

func allowLoginRequest(ctx context.Context) bool {
	limiter := loginRateLimiter.Load()
	if limiter == nil {
		return true
	}
	return limiter.allow(httpx.ClientIP(ctx), clock.Now())
}

type loginLimiter struct {
	mu        sync.Mutex
	cfg       LoginRateLimitConfig
	global    tokenBucket
	perIP     map[string]*tokenBucket
	callCount int
}

type tokenBucket struct {
	tokens float64
	last   time.Time
}

func newLoginLimiter(cfg LoginRateLimitConfig) *loginLimiter {
	return &loginLimiter{cfg: cfg, perIP: make(map[string]*tokenBucket)}
}

func (l *loginLimiter) allow(ip string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	l.refill(&l.global, l.cfg.GlobalBurst, l.cfg.GlobalRefill, now)
	if l.global.tokens < 1 {
		return false
	}
	if ip != "" {
		bucket := l.perIP[ip]
		if bucket == nil {
			bucket = &tokenBucket{}
			l.perIP[ip] = bucket
		}
		l.refill(bucket, l.cfg.IPBurst, l.cfg.IPRefill, now)
		if bucket.tokens < 1 {
			return false
		}
		bucket.tokens--
		l.prune(now)
	}
	l.global.tokens--
	return true
}

func (l *loginLimiter) refill(bucket *tokenBucket, burst int, interval time.Duration, now time.Time) {
	if bucket.last.IsZero() {
		bucket.tokens = float64(burst)
		bucket.last = now
		return
	}
	if now.After(bucket.last) {
		bucket.tokens += now.Sub(bucket.last).Seconds() / interval.Seconds()
		if max := float64(burst); bucket.tokens > max {
			bucket.tokens = max
		}
		bucket.last = now
	}
}

// prune 周期性移除已回满的 IP 桶，避免大量来源地址让内存随访问历史增长。
func (l *loginLimiter) prune(now time.Time) {
	l.callCount++
	if l.callCount%256 != 0 || len(l.perIP) < 1024 {
		return
	}
	for ip, bucket := range l.perIP {
		l.refill(bucket, l.cfg.IPBurst, l.cfg.IPRefill, now)
		if bucket.tokens >= float64(l.cfg.IPBurst) {
			delete(l.perIP, ip)
		}
	}
}
