package repo

import (
	"gorm.io/gorm"

	authdomain "server/internal/auth/domain"
	"server/pkg/apperr"
	"server/pkg/db"
)

// LoginSessionRepo 是第三方登录会话仓储单例。
var LoginSessionRepo = new(loginSessionRepo)

type loginSessionRepo struct{}

func toLoginSession(row loginSessionRow) *authdomain.LoginSession {
	return &authdomain.LoginSession{
		SessionHash:     row.SessionHash,
		Provider:        authdomain.ProviderID(row.Provider),
		DeviceCode:      row.DeviceCode,
		IntervalSeconds: row.IntervalSeconds,
		LastPolledAt:    row.LastPolledAt,
		ExpiresAt:       row.ExpiresAt,
		UsedAt:          row.UsedAt,
		CreatedAt:       row.CreatedAt,
	}
}

func (r *loginSessionRepo) Create(q *gorm.DB, session *authdomain.LoginSession) error {
	return q.Create(&loginSessionRow{
		SessionHash:     session.SessionHash,
		CreatedAt:       session.CreatedAt,
		Provider:        uint8(session.Provider),
		DeviceCode:      session.DeviceCode,
		IntervalSeconds: session.IntervalSeconds,
		LastPolledAt:    session.LastPolledAt,
		ExpiresAt:       session.ExpiresAt,
		UsedAt:          session.UsedAt,
	}).Error
}

func (r *loginSessionRepo) FindByHash(q *gorm.DB, hash string) (*authdomain.LoginSession, error) {
	var row loginSessionRow
	if err := q.Where("session_hash = ?", hash).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toLoginSession(row), nil
}

func (r *loginSessionRepo) TouchPoll(q *gorm.DB, hash string, at int64) error {
	return q.Model(&loginSessionRow{}).Where("session_hash = ?", hash).
		Update("last_polled_at", at).Error
}

func (r *loginSessionRepo) UpdateInterval(q *gorm.DB, hash string, seconds int) error {
	return q.Model(&loginSessionRow{}).Where("session_hash = ?", hash).
		Update("interval_seconds", seconds).Error
}

// Claim 原子标记会话已消费；返回是否由本次调用抢到。
func (r *loginSessionRepo) Claim(q *gorm.DB, hash string, at int64) (bool, error) {
	result := q.Model(&loginSessionRow{}).
		Where("session_hash = ? AND used_at = 0", hash).
		Update("used_at", at)
	if result.Error != nil {
		return false, result.Error
	}
	return result.RowsAffected == 1, nil
}

func (r *loginSessionRepo) Delete(q *gorm.DB, hash string) error {
	return q.Where("session_hash = ?", hash).Delete(&loginSessionRow{}).Error
}

// CountActive 统计未消费且未过期的登录会话数。
func (r *loginSessionRepo) CountActive(q *gorm.DB, now int64) (int64, error) {
	var count int64
	err := q.Model(&loginSessionRow{}).
		Where("used_at = 0 AND expires_at > ?", now).
		Count(&count).Error
	return count, err
}

func (r *loginSessionRepo) DeleteExpired(q *gorm.DB, now int64) error {
	return q.Where("expires_at <= ?", now).Delete(&loginSessionRow{}).Error
}
