package domain

// SessionKind 标识会话类型；JWT 的 kind claim 与 access_token.kind 使用同一组值。
type SessionKind string

const (
	// SessionKindDaemon 是 Daemon 云会话（用户登录根会话）。
	SessionKindDaemon SessionKind = "daemon"
	// SessionKindMobile 是手机凭证登录根会话。
	SessionKindMobile SessionKind = "mobile"
)

// Valid 判断会话类型是否受支持。
func (k SessionKind) Valid() bool {
	switch k {
	case SessionKindDaemon, SessionKindMobile:
		return true
	default:
		return false
	}
}

// Session 是一条 refresh token 记录及其所属会话元数据；时间均为 Unix 毫秒，UsedAt/RevokedAt 为 0 表示未发生。
type Session struct {
	TokenHash      string
	SessionID      string
	UserID         uint64
	Kind           SessionKind
	CreatedAt      int64
	UpdatedAt      int64
	ExpiresAt      int64
	UsedAt         int64
	ReplacedByHash string
	RevokedAt      int64
	RevokedReason  string
}

// Tokens 是一次签发/刷新得到的 access 与 refresh 会话令牌。
type Tokens struct {
	SessionID        string
	AccessToken      string
	RefreshToken     string
	AccessExpiresAt  int64
	RefreshExpiresAt int64
}
