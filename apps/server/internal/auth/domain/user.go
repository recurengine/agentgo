package domain

// User 是登录用户。Email 是读取时从身份表投影出的首个已验证邮箱，
// 不写入 user 表；没有已验证邮箱时为空。
type User struct {
	ID        uint64
	CreatedAt int64
	Email     string
	Name      string
}
