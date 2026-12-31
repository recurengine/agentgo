package repo

import (
	"gorm.io/gorm"

	authdomain "server/internal/auth/domain"
	"server/pkg/apperr"
	"server/pkg/db"
)

// UserRepo 是用户仓储单例。
var UserRepo = new(userRepo)

type userRepo struct{}

func toUser(row userRow) *authdomain.User {
	return &authdomain.User{
		ID:        row.ID,
		Name:      row.Name,
		CreatedAt: row.CreatedAt,
	}
}

func (r *userRepo) FindByID(q *gorm.DB, id uint64) (*authdomain.User, error) {
	var row userRow
	if err := q.Where("id = ?", id).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toUser(row), nil
}

func (r *userRepo) Create(q *gorm.DB, user *authdomain.User) error {
	row := userRow{
		Name:      user.Name,
		CreatedAt: user.CreatedAt,
	}
	if err := q.Create(&row).Error; err != nil {
		return err
	}
	user.ID = row.ID
	return nil
}

func (r *userRepo) Delete(q *gorm.DB, id uint64) error {
	return q.Where("id = ?", id).Delete(&userRow{}).Error
}
