package domain

// ProviderID 是登录提供方的稳定数值标识；数据库用 TINYINT 存储。
type ProviderID uint8

const (
	// ProviderGitHub 是 GitHub OAuth App Device Flow。
	ProviderGitHub ProviderID = 1
)

// String 返回可读的提供方名称，用于日志。
func (p ProviderID) String() string {
	switch p {
	case ProviderGitHub:
		return "github"
	default:
		return "unknown"
	}
}

// Identity 是用户绑定的第三方登录身份。
type Identity struct {
	Provider       ProviderID
	ProviderUserID string
	UserID         uint64
	ProviderLogin  string
	ProviderEmail  string
	CreatedAt      int64
}

// LoginSession 是一次设备码登录会话；时间均为 Unix 毫秒，LastPolledAt/UsedAt 为 0 表示未发生。
type LoginSession struct {
	SessionHash     string
	Provider        ProviderID
	DeviceCode      string
	IntervalSeconds int
	LastPolledAt    int64
	ExpiresAt       int64
	UsedAt          int64
	CreatedAt       int64
}

// LoginStatus 是轮询登录会话的结果状态。
type LoginStatus int

const (
	LoginStatusPending LoginStatus = iota
	LoginStatusSlowDown
	LoginStatusAuthorized
	LoginStatusExpired
	LoginStatusDenied
	LoginStatusOrgNotAllowed
	LoginStatusFailed
)
