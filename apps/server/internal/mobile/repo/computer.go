package repo

import (
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	mobiledomain "server/internal/mobile/domain"
	"server/pkg/apperr"
	"server/pkg/db"
)

// ComputerRepo 是电脑仓储单例。
var ComputerRepo = new(computerRepo)

type computerRepo struct{}

func toComputer(row computerRow) *mobiledomain.Computer {
	return &mobiledomain.Computer{
		ID:          row.ID,
		DeviceID:    row.DeviceID,
		OwnerUserID: row.OwnerUserID,
		Name:        row.Name,
		Online:      row.Online,
		LastSeenAt:  row.LastSeenAt,
		CreatedAt:   row.CreatedAt,
		UpdatedAt:   row.UpdatedAt,
	}
}

// FindByDeviceID 按客户端设备标识读取电脑。
func (r *computerRepo) FindByDeviceID(q *gorm.DB, key string) (*mobiledomain.Computer, error) {
	var row computerRow
	if err := q.Where("device_id = ?", key).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toComputer(row), nil
}

// FindByDeviceIDForUpdate 按客户端设备标识读取电脑并加行锁。
func (r *computerRepo) FindByDeviceIDForUpdate(q *gorm.DB, key string) (*mobiledomain.Computer, error) {
	var row computerRow
	if err := q.Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("device_id = ?", key).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toComputer(row), nil
}

// FindByID 按内部主键读取电脑。
func (r *computerRepo) FindByID(q *gorm.DB, id uint64) (*mobiledomain.Computer, error) {
	var row computerRow
	if err := q.Where("id = ?", id).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toComputer(row), nil
}

func (r *computerRepo) Create(q *gorm.DB, computer *mobiledomain.Computer) error {
	row := computerRow{
		DeviceID:    computer.DeviceID,
		OwnerUserID: computer.OwnerUserID,
		Name:        computer.Name,
		Online:      computer.Online,
		LastSeenAt:  computer.LastSeenAt,
		CreatedAt:   computer.CreatedAt,
		UpdatedAt:   computer.UpdatedAt,
	}
	if err := q.Create(&row).Error; err != nil {
		return err
	}
	computer.ID = row.ID
	return nil
}

func (r *computerRepo) UpdateFields(q *gorm.DB, id uint64, fields map[string]any, updatedAt int64) error {
	updates := make(map[string]any, len(fields)+1)
	for key, value := range fields {
		updates[key] = value
	}
	updates["updated_at"] = updatedAt
	return q.Model(&computerRow{}).Where("id = ?", id).Updates(updates).Error
}

func (r *computerRepo) ListByIDs(q *gorm.DB, ids []uint64) ([]mobiledomain.Computer, error) {
	if len(ids) == 0 {
		return []mobiledomain.Computer{}, nil
	}
	var rows []computerRow
	if err := q.Where("id IN ?", ids).Order("name ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	computers := make([]mobiledomain.Computer, 0, len(rows))
	for _, row := range rows {
		computers = append(computers, *toComputer(row))
	}
	return computers, nil
}

func (r *computerRepo) SetOnline(q *gorm.DB, id uint64, online bool, now int64) error {
	updates := map[string]any{"online": online, "updated_at": now}
	if online {
		updates["last_seen_at"] = now
	}
	return q.Model(&computerRow{}).Where("id = ?", id).Updates(updates).Error
}

func (r *computerRepo) MarkAllOffline(q *gorm.DB, now int64) error {
	return q.Model(&computerRow{}).Where("online = ?", true).
		Updates(map[string]any{"online": false, "updated_at": now}).Error
}
