package app

import (
	"strconv"

	"gorm.io/gorm"

	authdomain "server/internal/auth/domain"
	authrepo "server/internal/auth/repo"
	"server/pkg/apperr"
	"server/pkg/clock"
	"server/pkg/db"
	"server/pkg/md"
)

// nowMS 返回当前 Unix 毫秒时间；测试通过替换 clock.Now 控制它。
func nowMS() int64 { return clock.Now().UnixMilli() }

// AuthApp 是用户与登录用例的进程级单例。
var AuthApp = new(authApp)

type authApp struct{}

// AuthenticateWithSession 校验 JWT access token 与会话状态，并返回会话快照。
func (a *authApp) AuthenticateWithSession(token string) (*md.SessionInfo, error) {
	if token == "" {
		return nil, apperr.ErrUnauthenticated
	}
	claims, err := authdomain.ParseAccessToken(token)
	if err != nil {
		return nil, apperr.ErrUnauthenticated
	}
	record, err := authrepo.TokenRepo.FindCurrentBySessionID(db.DB, claims.SessionID, nowMS())
	if err != nil {
		return nil, apperr.ErrUnauthenticated
	}
	userID, err := strconv.ParseUint(claims.Subject, 10, 64)
	if err != nil || userID == 0 || record.UserID != userID || string(record.Kind) != claims.Kind {
		return nil, apperr.ErrUnauthenticated
	}
	return &md.SessionInfo{
		UserID:    record.UserID,
		SessionID: record.SessionID,
		Kind:      string(record.Kind),
	}, nil
}

// UserByID 读取用户及其投影邮箱。
func (a *authApp) UserByID(id uint64) (*authdomain.User, error) {
	return a.UserByIDInTx(db.DB, id)
}

// UserByIDInTx 在给定事务内按 ID 读取用户。
func (a *authApp) UserByIDInTx(q *gorm.DB, id uint64) (*authdomain.User, error) {
	user, err := authrepo.UserRepo.FindByID(q, id)
	if err != nil {
		return nil, err
	}
	if err := a.hydrateEmails(q, []*authdomain.User{user}); err != nil {
		return nil, err
	}
	return user, nil
}

// hydrateEmails 用身份表的首个已验证邮箱填充用户的只读 Email 字段。
func (a *authApp) hydrateEmails(q *gorm.DB, users []*authdomain.User) error {
	if len(users) == 0 {
		return nil
	}
	ids := make([]uint64, 0, len(users))
	for _, user := range users {
		if user != nil {
			ids = append(ids, user.ID)
		}
	}
	emails, err := authrepo.IdentityRepo.ListEmailsByUserIDs(q, ids)
	if err != nil {
		return err
	}
	for _, user := range users {
		if user == nil {
			continue
		}
		user.Email = emails[user.ID]
	}
	return nil
}
