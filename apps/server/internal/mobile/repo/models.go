package repo

type computerRow struct {
	ID          uint64 `gorm:"primaryKey;autoIncrement"`
	CreatedAt   int64  `gorm:"autoCreateTime:false"`
	UpdatedAt   int64  `gorm:"autoUpdateTime:false"`
	DeviceID    string `gorm:"column:device_id;uniqueIndex:idx_computer_device_id;size:128;not null"`
	OwnerUserID uint64 `gorm:"index;not null"`
	Name        string `gorm:"size:200;not null"`
	Online      bool
	LastSeenAt  int64
}

func (computerRow) TableName() string { return "computer" }

type pairingRow struct {
	ID         uint64 `gorm:"primaryKey;autoIncrement"`
	CreatedAt  int64  `gorm:"autoCreateTime:false"`
	UpdatedAt  int64  `gorm:"autoUpdateTime:false"`
	ComputerID uint64 `gorm:"uniqueIndex:idx_mobile_pairing;not null"`
	UserID     uint64 `gorm:"uniqueIndex:idx_mobile_pairing;not null"`
	DeviceID   string `gorm:"uniqueIndex:idx_mobile_pairing;size:128;not null"`
	DeviceName string `gorm:"size:200"`
}

func (pairingRow) TableName() string { return "mobile_pairing" }

type loginCredentialRow struct {
	CredentialHash string `gorm:"primaryKey;size:64"`
	CreatedAt      int64  `gorm:"autoCreateTime:false"`
	UserID         uint64 `gorm:"index;not null"`
	ComputerID     uint64 `gorm:"uniqueIndex:uq_mobile_login_credential_computer;not null"`
	ExpiresAt      int64  `gorm:"not null"`
	UsedAt         int64
	Permanent      bool `gorm:"not null;default:false"`
}

func (loginCredentialRow) TableName() string { return "mobile_login_credential" }
