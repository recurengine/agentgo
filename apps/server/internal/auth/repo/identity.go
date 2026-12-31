package repo

import (
	"gorm.io/gorm"

	authdomain "server/internal/auth/domain"
	"server/pkg/apperr"
	"server/pkg/db"
)

// IdentityRepo 是第三方登录身份仓储单例。
var IdentityRepo = new(identityRepo)

type identityRepo struct{}

func toIdentity(row userIdentityRow) *authdomain.Identity {
	email := ""
	if row.ProviderEmail != nil {
		email = *row.ProviderEmail
	}
	return &authdomain.Identity{
		Provider:       authdomain.ProviderID(row.Provider),
		ProviderUserID: row.ProviderUserID,
		UserID:         row.UserID,
		ProviderLogin:  row.ProviderLogin,
		ProviderEmail:  email,
		CreatedAt:      row.CreatedAt,
	}
}

func emailValue(email string) *string {
	if email == "" {
		return nil
	}
	value := email
	return &value
}

func (r *identityRepo) FindByProviderUser(q *gorm.DB, provider authdomain.ProviderID, providerUserID string) (*authdomain.Identity, error) {
	var row userIdentityRow
	if err := q.Where("provider = ? AND provider_user_id = ?", uint8(provider), providerUserID).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toIdentity(row), nil
}

func (r *identityRepo) ListByProviderEmail(q *gorm.DB, email string) ([]authdomain.Identity, error) {
	if email == "" {
		return []authdomain.Identity{}, nil
	}
	var rows []userIdentityRow
	if err := q.Where("provider_email = ?", email).Order("created_at ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	identities := make([]authdomain.Identity, 0, len(rows))
	for _, row := range rows {
		identities = append(identities, *toIdentity(row))
	}
	return identities, nil
}

func (r *identityRepo) Create(q *gorm.DB, identity *authdomain.Identity) error {
	return q.Create(&userIdentityRow{
		Provider:       uint8(identity.Provider),
		ProviderUserID: identity.ProviderUserID,
		CreatedAt:      identity.CreatedAt,
		UserID:         identity.UserID,
		ProviderLogin:  identity.ProviderLogin,
		ProviderEmail:  emailValue(identity.ProviderEmail),
	}).Error
}

func (r *identityRepo) UpdateEmail(q *gorm.DB, provider authdomain.ProviderID, providerUserID, email string) error {
	return q.Model(&userIdentityRow{}).
		Where("provider = ? AND provider_user_id = ?", uint8(provider), providerUserID).
		Update("provider_email", emailValue(email)).Error
}

// ListEmailsByUserIDs 返回每个用户的首个非空已验证邮箱。
func (r *identityRepo) ListEmailsByUserIDs(q *gorm.DB, ids []uint64) (map[uint64]string, error) {
	if len(ids) == 0 {
		return map[uint64]string{}, nil
	}
	var rows []userIdentityRow
	if err := q.Where("user_id IN ? AND provider_email IS NOT NULL AND provider_email <> ''", ids).
		Order("created_at ASC, provider ASC, provider_user_id ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	emails := make(map[uint64]string, len(ids))
	for _, row := range rows {
		if _, exists := emails[row.UserID]; exists || row.ProviderEmail == nil {
			continue
		}
		emails[row.UserID] = *row.ProviderEmail
	}
	return emails, nil
}
