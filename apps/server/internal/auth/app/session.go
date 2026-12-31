package app

import (
	"sync"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	authdomain "server/internal/auth/domain"
	authrepo "server/internal/auth/repo"
	"server/pkg/apperr"
	"server/pkg/db"
	serverpb "server/pkg/gen/server"
	"server/pkg/tokenutil"
)

const (
	// RefreshReuseGracePeriod 是 refresh token 已使用后的重试宽限期。
	RefreshReuseGracePeriod = 30 * time.Second

	// RevokeReasonLogout 表示用户登出。
	RevokeReasonLogout = "logout"
	// RevokeReasonRefreshReuse 表示检测到 refresh token 宽限外重用。
	RevokeReasonRefreshReuse = "refresh_reuse"
	// RevokeReasonSessionReplaced 表示会话被新的会话替换。
	RevokeReasonSessionReplaced = "session_replaced"
)

// IssueSessionOptions 描述签发会话所需的绑定信息。
type IssueSessionOptions struct {
	Kind authdomain.SessionKind
}

var (
	revocationMu        sync.Mutex
	revocationListeners []func([]string)
)

// AddSessionRevocationListener 注册会话撤销监听器；监听器在事务提交后收到会话 ID。
func (a *authApp) AddSessionRevocationListener(listener func(sessionIDs []string)) {
	if listener == nil {
		return
	}
	revocationMu.Lock()
	defer revocationMu.Unlock()
	revocationListeners = append(revocationListeners, listener)
}

// notifyRevokedSessionIDs 通知监听器关闭被撤销会话对应的连接。
func notifyRevokedSessionIDs(sessionIDs []string) {
	if len(sessionIDs) == 0 {
		return
	}
	seen := make(map[string]struct{}, len(sessionIDs))
	unique := make([]string, 0, len(sessionIDs))
	for _, sessionID := range sessionIDs {
		if sessionID == "" {
			continue
		}
		if _, ok := seen[sessionID]; ok {
			continue
		}
		seen[sessionID] = struct{}{}
		unique = append(unique, sessionID)
	}
	if len(unique) == 0 {
		return
	}
	revocationMu.Lock()
	listeners := append([]func([]string){}, revocationListeners...)
	revocationMu.Unlock()
	for _, listener := range listeners {
		listener(unique)
	}
}

// IssueSession 签发一个新会话。
func (a *authApp) IssueSession(userID uint64, options IssueSessionOptions) (*authdomain.Tokens, error) {
	tokens, err := a.IssueSessionInTx(db.DB, userID, options)
	if err != nil {
		return nil, err
	}
	_ = authrepo.TokenRepo.DeleteExpired(db.DB, nowMS())
	return tokens, nil
}

// IssueSessionInTx 在给定事务内签发一个新会话。
func (a *authApp) IssueSessionInTx(
	q *gorm.DB, userID uint64, options IssueSessionOptions,
) (*authdomain.Tokens, error) {
	if userID == 0 || !options.Kind.Valid() {
		return nil, apperr.ErrInvalidArgument
	}

	now := nowMS()
	refreshExpiresAt := now + authdomain.RefreshTokenTTL().Milliseconds()

	sessionID := uuid.NewString()
	refreshToken, err := tokenutil.Generate()
	if err != nil {
		return nil, err
	}
	accessToken, accessExpiresAt, err := authdomain.IssueAccessToken(userID, sessionID, options.Kind, now)
	if err != nil {
		return nil, err
	}
	session := &authdomain.Session{
		TokenHash: tokenutil.Hash(refreshToken),
		SessionID: sessionID,
		UserID:    userID,
		Kind:      options.Kind,
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: refreshExpiresAt,
	}
	if err := authrepo.TokenRepo.Create(q, session); err != nil {
		return nil, err
	}
	return &authdomain.Tokens{
		SessionID:        sessionID,
		AccessToken:      accessToken,
		RefreshToken:     refreshToken,
		AccessExpiresAt:  accessExpiresAt,
		RefreshExpiresAt: refreshExpiresAt,
	}, nil
}

// Refresh 轮换 refresh token 并返回新的 access/refresh；检测到重用时撤销会话。
func (a *authApp) Refresh(refreshToken string) (*authdomain.Tokens, error) {
	if refreshToken == "" {
		return nil, apperr.ErrRefreshTokenInvalid
	}
	tokenHash := tokenutil.Hash(refreshToken)
	var (
		tokens    *authdomain.Tokens
		revoked   []string
		authError error
	)
	err := db.DB.Transaction(func(tx *gorm.DB) error {
		now := nowMS()
		current, err := authrepo.TokenRepo.FindByHash(tx, tokenHash, true)
		if err != nil {
			if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
				authError = apperr.ErrRefreshTokenInvalid
				return nil
			}
			return err
		}
		if current.RevokedAt != 0 || now >= current.ExpiresAt {
			authError = apperr.ErrRefreshTokenInvalid
			return nil
		}
		if current.UsedAt == 0 {
			tokens, revoked, authError = a.rotateSession(tx, current, now)
			return nil
		}

		if now-current.UsedAt > RefreshReuseGracePeriod.Milliseconds() || current.ReplacedByHash == "" {
			sessionIDs, revokeErr := authrepo.TokenRepo.RevokeSessions(
				tx, current.SessionID, RevokeReasonRefreshReuse, now,
			)
			if revokeErr != nil {
				return revokeErr
			}
			revoked = sessionIDs
			authError = apperr.ErrRefreshTokenInvalid
			return nil
		}

		successor, err := authrepo.TokenRepo.FindByHash(tx, current.ReplacedByHash, true)
		if err != nil {
			if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
				sessionIDs, revokeErr := authrepo.TokenRepo.RevokeSessions(
					tx, current.SessionID, RevokeReasonRefreshReuse, now,
				)
				if revokeErr != nil {
					return revokeErr
				}
				revoked = sessionIDs
				authError = apperr.ErrRefreshTokenInvalid
				return nil
			}
			return err
		}
		if successor.RevokedAt != 0 {
			authError = apperr.ErrRefreshTokenInvalid
			return nil
		}
		if successor.UsedAt != 0 {
			sessionIDs, revokeErr := authrepo.TokenRepo.RevokeSessions(
				tx, current.SessionID, RevokeReasonRefreshReuse, now,
			)
			if revokeErr != nil {
				return revokeErr
			}
			revoked = sessionIDs
			authError = apperr.ErrRefreshTokenInvalid
			return nil
		}
		if now >= successor.ExpiresAt {
			authError = apperr.ErrRefreshTokenInvalid
			return nil
		}
		tokens, revoked, authError = a.rotateSession(tx, successor, now)
		return nil
	})
	if err != nil {
		return nil, err
	}
	notifyRevokedSessionIDs(revoked)
	if authError != nil {
		return nil, authError
	}
	_ = authrepo.TokenRepo.DeleteExpired(db.DB, nowMS())
	return tokens, nil
}

// rotateSession 为 current 写入后继 refresh 行并签发新的 access token。
func (a *authApp) rotateSession(
	tx *gorm.DB, current *authdomain.Session, now int64,
) (*authdomain.Tokens, []string, error) {
	refreshExpiresAt := now + authdomain.RefreshTokenTTL().Milliseconds()

	refreshToken, err := tokenutil.Generate()
	if err != nil {
		return nil, nil, err
	}
	next := &authdomain.Session{
		TokenHash: tokenutil.Hash(refreshToken),
		SessionID: current.SessionID,
		UserID:    current.UserID,
		Kind:      current.Kind,
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: refreshExpiresAt,
	}
	if err := authrepo.TokenRepo.Create(tx, next); err != nil {
		return nil, nil, err
	}
	if err := authrepo.TokenRepo.MarkUsed(tx, current.TokenHash, now, next.TokenHash); err != nil {
		return nil, nil, err
	}
	accessToken, accessExpiresAt, err := authdomain.IssueAccessToken(
		current.UserID, current.SessionID, current.Kind, now,
	)
	if err != nil {
		return nil, nil, err
	}
	return &authdomain.Tokens{
		SessionID:        current.SessionID,
		AccessToken:      accessToken,
		RefreshToken:     refreshToken,
		AccessExpiresAt:  accessExpiresAt,
		RefreshExpiresAt: refreshExpiresAt,
	}, nil, nil
}

// Logout 撤销 refresh token 所属会话；缺省时按 Bearer 会话撤销。
func (a *authApp) Logout(refreshToken, bearerSessionID string) error {
	sessionID := bearerSessionID
	if refreshToken != "" {
		record, err := authrepo.TokenRepo.FindByHash(
			db.DB, tokenutil.Hash(refreshToken), false,
		)
		if err != nil {
			return apperr.ErrRefreshTokenInvalid
		}
		sessionID = record.SessionID
	}
	if sessionID == "" {
		return apperr.ErrUnauthenticated
	}
	return a.RevokeSession(sessionID, RevokeReasonLogout)
}

// RevokeSession 撤销指定会话。
func (a *authApp) RevokeSession(sessionID, reason string) error {
	if sessionID == "" {
		return apperr.ErrUnauthenticated
	}
	var revoked []string
	err := db.DB.Transaction(func(tx *gorm.DB) error {
		sessionIDs, err := authrepo.TokenRepo.RevokeSessions(tx, sessionID, reason, nowMS())
		if err != nil {
			return err
		}
		revoked = sessionIDs
		return nil
	})
	if err != nil {
		return err
	}
	notifyRevokedSessionIDs(revoked)
	return nil
}
