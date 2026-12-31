package api

import (
	"testing"
	"time"
)

func TestLoginLimiterPerIPBurstAndRefill(t *testing.T) {
	limiter := newLoginLimiter(LoginRateLimitConfig{
		IPBurst:      2,
		IPRefill:     time.Second,
		GlobalBurst:  100,
		GlobalRefill: time.Millisecond,
	})
	now := time.Unix(100, 0)
	if !limiter.allow("203.0.113.1", now) || !limiter.allow("203.0.113.1", now) {
		t.Fatal("burst requests should be allowed")
	}
	if limiter.allow("203.0.113.1", now) {
		t.Fatal("burst exhausted request should be rejected")
	}
	if !limiter.allow("203.0.113.2", now) {
		t.Fatal("another IP should have its own bucket")
	}
	if !limiter.allow("203.0.113.1", now.Add(time.Second)) {
		t.Fatal("refilled token should be allowed")
	}
}

func TestLoginLimiterGlobalBucket(t *testing.T) {
	limiter := newLoginLimiter(LoginRateLimitConfig{
		IPBurst:      10,
		IPRefill:     time.Second,
		GlobalBurst:  2,
		GlobalRefill: time.Second,
	})
	now := time.Unix(100, 0)
	if !limiter.allow("203.0.113.1", now) || !limiter.allow("203.0.113.2", now) {
		t.Fatal("global burst should be allowed")
	}
	if limiter.allow("203.0.113.3", now) {
		t.Fatal("global exhausted request should be rejected")
	}
	if !limiter.allow("203.0.113.3", now.Add(time.Second)) {
		t.Fatal("global refilled token should be allowed")
	}
}
