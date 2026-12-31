package repo

import (
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	authdomain "server/internal/auth/domain"
	"server/pkg/apperr"
	"server/pkg/db"
)

// TokenRepo 是 refresh token/会话仓储单例。
var TokenRepo = new(tokenRepo)

type tokenRepo struct{}

func toSession(row accessTokenRow) *authdomain.Session {
	return &authdomain.Session{
		TokenHash:      row.TokenHash,
		SessionID:      row.SessionID,
		UserID:         row.UserID,
		Kind:           authdomain.SessionKind(row.Kind),
		CreatedAt:      row.CreatedAt,
		UpdatedAt:      row.UpdatedAt,
		ExpiresAt:      row.ExpiresAt,
		UsedAt:         row.UsedAt,
		ReplacedByHash: row.ReplacedByHash,
		RevokedAt:      row.RevokedAt,
		RevokedReason:  row.RevokedReason,
	}
}

// Create 插入一条 refresh token 记录。
func (r *tokenRepo) Create(q *gorm.DB, session *authdomain.Session) error {
	return q.Create(&accessTokenRow{
		TokenHash:      session.TokenHash,
		SessionID:      session.SessionID,
		UserID:         session.UserID,
		Kind:           string(session.Kind),
		CreatedAt:      session.CreatedAt,
		UpdatedAt:      session.UpdatedAt,
		ExpiresAt:      session.ExpiresAt,
		UsedAt:         session.UsedAt,
		ReplacedByHash: session.ReplacedByHash,
		RevokedAt:      session.RevokedAt,
		RevokedReason:  session.RevokedReason,
	}).Error
}

// FindByHash 按 refresh token 摘要读取记录；forUpdate 为真时加行锁。
func (r *tokenRepo) FindByHash(q *gorm.DB, tokenHash string, forUpdate bool) (*authdomain.Session, error) {
	var row accessTokenRow
	query := q.Where("token_hash = ?", tokenHash)
	if forUpdate {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	if err := query.First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toSession(row), nil
}

// FindCurrentBySessionID 读取会话当前未使用、未撤销且未过期的 refresh 行。
func (r *tokenRepo) FindCurrentBySessionID(
	q *gorm.DB, sessionID string, now int64,
) (*authdomain.Session, error) {
	var row accessTokenRow
	if err := q.Where(
		"session_id = ? AND used_at = 0 AND revoked_at = 0 AND expires_at > ?",
		sessionID, now,
	).First(&row).Error; err != nil {
		return nil, db.MapNotFound(err, apperr.ErrNotFound)
	}
	return toSession(row), nil
}

// MarkUsed 标记 refresh token 已使用并记录后继摘要。
func (r *tokenRepo) MarkUsed(q *gorm.DB, tokenHash string, usedAt int64, replacedByHash string) error {
	return q.Model(&accessTokenRow{}).Where("token_hash = ?", tokenHash).Updates(map[string]any{
		"used_at":          usedAt,
		"updated_at":       usedAt,
		"replaced_by_hash": replacedByHash,
	}).Error
}

// RevokeSessions 撤销指定会话，返回受影响的会话 ID。
func (r *tokenRepo) RevokeSessions(
	q *gorm.DB, sessionID, reason string, revokedAt int64,
) ([]string, error) {
	const condition = "session_id = ? AND revoked_at = 0"
	var sessionIDs []string
	if err := q.Model(&accessTokenRow{}).
		Where(condition, sessionID).
		Distinct().
		Pluck("session_id", &sessionIDs).Error; err != nil {
		return nil, err
	}
	if len(sessionIDs) == 0 {
		return nil, nil
	}
	if err := q.Model(&accessTokenRow{}).Where(condition, sessionID).Updates(map[string]any{
		"revoked_at":     revokedAt,
		"updated_at":     revokedAt,
		"revoked_reason": reason,
	}).Error; err != nil {
		return nil, err
	}
	return sessionIDs, nil
}

// DeleteExpired 清理已过期的 refresh 行。
func (r *tokenRepo) DeleteExpired(q *gorm.DB, now int64) error {
	return q.Where("expires_at < ?", now).Delete(&accessTokenRow{}).Error
}
