package repo

type userRow struct {
	ID        uint64 `gorm:"primaryKey;autoIncrement"`
	CreatedAt int64  `gorm:"autoCreateTime:false"`
	Name      string `gorm:"size:200"`
}

func (userRow) TableName() string { return "user" }

type userIdentityRow struct {
	Provider       uint8   `gorm:"primaryKey;not null"`
	ProviderUserID string  `gorm:"primaryKey;size:64;not null"`
	CreatedAt      int64   `gorm:"autoCreateTime:false"`
	UserID         uint64  `gorm:"index;not null"`
	ProviderLogin  string  `gorm:"size:200"`
	ProviderEmail  *string `gorm:"index;size:320"`
}

func (userIdentityRow) TableName() string { return "user_identity" }

type loginSessionRow struct {
	SessionHash     string `gorm:"primaryKey;size:64"`
	CreatedAt       int64  `gorm:"autoCreateTime:false"`
	Provider        uint8  `gorm:"not null"`
	DeviceCode      string `gorm:"size:255;not null"`
	IntervalSeconds int    `gorm:"not null"`
	LastPolledAt    int64
	ExpiresAt       int64 `gorm:"not null;index"`
	UsedAt          int64
}

func (loginSessionRow) TableName() string { return "login_session" }

type accessTokenRow struct {
	TokenHash      string `gorm:"primaryKey;size:64"`
	CreatedAt      int64  `gorm:"autoCreateTime:false"`
	UpdatedAt      int64  `gorm:"autoUpdateTime:false"`
	SessionID      string `gorm:"index:idx_access_token_session_id_used_at,priority:1;size:64;not null"`
	UserID         uint64 `gorm:"index;not null"`
	Kind           string `gorm:"size:20;not null"`
	ExpiresAt      int64  `gorm:"index;not null"`
	UsedAt         int64  `gorm:"index:idx_access_token_session_id_used_at,priority:2"`
	ReplacedByHash string `gorm:"size:64"`
	RevokedAt      int64
	RevokedReason  string `gorm:"size:64"`
}

func (accessTokenRow) TableName() string { return "access_token" }
