package provider

import (
	"context"
	"errors"
	"time"

	authdomain "server/internal/auth/domain"
)

// ErrRateLimited 表示提供方限流，调用方可映射为 resource_exhausted。
var ErrRateLimited = errors.New("provider rate limited")

// DeviceFlow 是第三方设备码登录的发起结果。
type DeviceFlow struct {
	DeviceCode      string
	UserCode        string
	VerificationURI string
	ExpiresIn       time.Duration
	Interval        time.Duration
}

// PollKind 是设备码轮询结果类别。
type PollKind int

const (
	PollPending PollKind = iota
	PollSlowDown
	PollAuthorized
	PollExpired
	PollDenied
	PollFailed
)

// TokenPoll 是一次设备码轮询结果。
type TokenPoll struct {
	Kind        PollKind
	AccessToken string
	Interval    time.Duration
}

// Identity 是提供方用户身份；不含邮箱。
type Identity struct {
	ProviderUserID string
	Login          string
	Name           string
}

// Provider 是登录提供方抽象。
type Provider interface {
	ID() authdomain.ProviderID
	Scopes(orgRestricted bool) []string
	StartDeviceFlow(ctx context.Context, scopes []string) (DeviceFlow, error)
	PollDeviceToken(ctx context.Context, deviceCode string) (TokenPoll, error)
	FetchIdentity(ctx context.Context, accessToken string) (Identity, error)
	FetchVerifiedEmail(ctx context.Context, accessToken string) (string, error)
	IsOrgMember(ctx context.Context, accessToken, org, login string) (bool, error)
}
