package repo

import (
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	mobiledomain "server/internal/mobile/domain"
	"server/pkg/apperr"
	"server/pkg/db"
)

// LoginCredentialRepo 是移动登录凭证仓储单例。
var LoginCredentialRepo = new(loginCredentialRepo)

type loginCredentialRepo struct{}

// SaveForComputer 写入指定电脑的唯一登录凭证；已有记录时整行替换，旧凭证立即失效。
func (r *loginCredentialRepo) SaveForComputer(
	q *gorm.DB,
	credential *mobiledomain.LoginCredential,
) error {
	row := loginCredentialRow{
		CredentialHash: credential.CredentialHash,
		CreatedAt:      credential.CreatedAt,
		UserID:         credential.UserID,
		ComputerID:     credential.ComputerID,
		ExpiresAt:      credential.ExpiresAt,
		UsedAt:         credential.UsedAt,
		Permanent:      credential.Permanent,
	}
	return q.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "computer_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"credential_hash", "created_at", "user_id", "expires_at", "used_at", "permanent",
		}),
	}).Create(&row).Error
}

// DeleteForComputer 删除电脑当前的登录凭证；本来不存在时也视为成功。
func (r *loginCredentialRepo) DeleteForComputer(q *gorm.DB, computerID uint64) error {
	return q.Where("computer_id = ?", computerID).Delete(&loginCredentialRow{}).Error
}

// IsPermanent 返回电脑当前唯一凭证是否为永久凭证。
func (r *loginCredentialRepo) IsPermanent(q *gorm.DB, computerID uint64) (bool, error) {
	var row loginCredentialRow
	err := q.Select("permanent").Where("computer_id = ?", computerID).First(&row).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return false, nil
		}
		return false, err
	}
	return row.Permanent, nil
}

// Redeem 按摘要兑换凭证：一次性凭证原子地标记为已使用；永久凭证不改变状态。
// 不存在、一次性凭证已使用或已过期时返回 LOGIN_CREDENTIAL_INVALID 业务错误。
func (r *loginCredentialRepo) Redeem(
	q *gorm.DB,
	credentialHash string,
	now int64,
) (*mobiledomain.LoginCredential, error) {
	result := q.Model(&loginCredentialRow{}).
		Where(
			"credential_hash = ? AND permanent = ? AND used_at = 0 AND expires_at > ?",
			credentialHash, false, now,
		).
		Update("used_at", now)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected > 0 {
		return r.findByHash(q, credentialHash)
	}

	var row loginCredentialRow
	if err := q.Where("credential_hash = ? AND permanent = ?", credentialHash, true).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrLoginCredentialInvalid)
	}
	return toLoginCredential(row), nil
}

func (r *loginCredentialRepo) findByHash(
	q *gorm.DB,
	credentialHash string,
) (*mobiledomain.LoginCredential, error) {
	var row loginCredentialRow
	if err := q.Where("credential_hash = ?", credentialHash).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrLoginCredentialInvalid)
	}
	return toLoginCredential(row), nil
}

func toLoginCredential(row loginCredentialRow) *mobiledomain.LoginCredential {
	return &mobiledomain.LoginCredential{
		CredentialHash: row.CredentialHash,
		CreatedAt:      row.CreatedAt,
		UserID:         row.UserID,
		ComputerID:     row.ComputerID,
		ExpiresAt:      row.ExpiresAt,
		UsedAt:         row.UsedAt,
		Permanent:      row.Permanent,
	}
}
