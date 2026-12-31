package domain

// Computer 是已注册的桌面电脑；LastSeenAt 为最后在线时间（Unix 毫秒），0 表示尚未在线。
type Computer struct {
	ID          uint64
	DeviceID    string
	CreatedAt   int64
	UpdatedAt   int64
	OwnerUserID uint64
	Name        string
	Online      bool
	LastSeenAt  int64
}
