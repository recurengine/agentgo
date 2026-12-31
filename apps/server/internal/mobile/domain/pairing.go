package domain

// Pairing 是手机与电脑的配对关系。
type Pairing struct {
	ID         uint64
	CreatedAt  int64
	UpdatedAt  int64
	ComputerID uint64
	UserID     uint64
	DeviceID   string
	DeviceName string
}
