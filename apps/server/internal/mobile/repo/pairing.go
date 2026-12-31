package repo

import (
	"gorm.io/gorm"

	mobiledomain "server/internal/mobile/domain"
	"server/pkg/apperr"
	"server/pkg/db"
)

// PairingRepo 是手机配对准入仓储单例。
var PairingRepo = new(pairingRepo)

type pairingRepo struct{}

func toPairing(row pairingRow) *mobiledomain.Pairing {
	return &mobiledomain.Pairing{
		ID:         row.ID,
		ComputerID: row.ComputerID,
		UserID:     row.UserID,
		DeviceID:   row.DeviceID,
		DeviceName: row.DeviceName,
		CreatedAt:  row.CreatedAt,
		UpdatedAt:  row.UpdatedAt,
	}
}

func (r *pairingRepo) Find(q *gorm.DB, computerID uint64, userID uint64, deviceID string) (*mobiledomain.Pairing, error) {
	var row pairingRow
	err := q.Where("computer_id = ? AND user_id = ? AND device_id = ?", computerID, userID, deviceID).
		First(&row).Error
	if err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toPairing(row), nil
}

func (r *pairingRepo) Create(q *gorm.DB, pairing *mobiledomain.Pairing) error {
	row := pairingRow{
		ComputerID: pairing.ComputerID,
		UserID:     pairing.UserID,
		DeviceID:   pairing.DeviceID,
		DeviceName: pairing.DeviceName,
		CreatedAt:  pairing.CreatedAt,
		UpdatedAt:  pairing.UpdatedAt,
	}
	if err := q.Create(&row).Error; err != nil {
		return err
	}
	pairing.ID = row.ID
	return nil
}

func (r *pairingRepo) UpdateFields(q *gorm.DB, id uint64, fields map[string]any, updatedAt int64) error {
	updates := make(map[string]any, len(fields)+1)
	for key, value := range fields {
		updates[key] = value
	}
	updates["updated_at"] = updatedAt
	return q.Model(&pairingRow{}).Where("id = ?", id).Updates(updates).Error
}

func (r *pairingRepo) ListByUser(q *gorm.DB, userID uint64) ([]mobiledomain.Pairing, error) {
	var rows []pairingRow
	if err := q.Where("user_id = ?", userID).Find(&rows).Error; err != nil {
		return nil, err
	}
	pairings := make([]mobiledomain.Pairing, 0, len(rows))
	for _, row := range rows {
		pairings = append(pairings, *toPairing(row))
	}
	return pairings, nil
}

func (r *pairingRepo) ListByComputer(q *gorm.DB, computerID uint64) ([]mobiledomain.Pairing, error) {
	var rows []pairingRow
	if err := q.Where("computer_id = ?", computerID).Order("created_at ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	pairings := make([]mobiledomain.Pairing, 0, len(rows))
	for _, row := range rows {
		pairings = append(pairings, *toPairing(row))
	}
	return pairings, nil
}

func (r *pairingRepo) Delete(q *gorm.DB, computerID uint64, deviceID string) (int64, error) {
	result := q.Where("computer_id = ? AND device_id = ?", computerID, deviceID).
		Delete(&pairingRow{})
	return result.RowsAffected, result.Error
}
