package app

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"gorm.io/gorm"

	"server/config"
	authdomain "server/internal/auth/domain"
	"server/internal/auth/provider"
	authrepo "server/internal/auth/repo"
	"server/pkg/apperr"
	"server/pkg/db"
	serverpb "server/pkg/gen/server"
	"server/pkg/tokenutil"
)

const (
	defaultLoginExpiry           = 15 * time.Minute
	defaultLoginInterval         = 5 * time.Second
	defaultMaxActiveLoginSession = 1000
)

var errSessionConsumed = errors.New("login session already consumed")

// LoginStart 是发起登录后的设备码信息。
type LoginStart struct {
	SessionID       string
	UserCode        string
	VerificationURI string
	ExpiresAt       int64
	IntervalSeconds int
}

// LoginResult 是一次登录轮询的结果。
type LoginResult struct {
	Status          authdomain.LoginStatus
	User            *authdomain.User
	Tokens          *authdomain.Tokens
	IntervalSeconds int
}

// Login 发起第三方设备码登录。
func (a *authApp) Login(ctx context.Context, providerID authdomain.ProviderID) (*LoginStart, error) {
	prov, ok := providerByID(providerID)
	if !ok {
		if providerID == authdomain.ProviderGitHub {
			return nil, apperr.ErrProviderNotConfigured
		}
		return nil, apperr.ErrInvalidArgument
	}
	if providerID == authdomain.ProviderGitHub && config.Current.GitHubClientID == "" {
		return nil, apperr.ErrProviderNotConfigured
	}
	maxSessions := config.Current.LoginMaxActiveSessions
	if maxSessions <= 0 {
		maxSessions = defaultMaxActiveLoginSession
	}
	active, err := authrepo.LoginSessionRepo.CountActive(db.DB, nowMS())
	if err != nil {
		return nil, err
	}
	if active >= int64(maxSessions) {
		return nil, apperr.ErrTooManyRequests
	}
	orgRestricted := config.Current.GitHubAllowedOrg != ""
	flow, err := prov.StartDeviceFlow(ctx, prov.Scopes(orgRestricted))
	if err != nil {
		if errors.Is(err, provider.ErrRateLimited) {
			slog.Warn("github device flow rate limited", "error", err)
			return nil, apperr.ErrProviderRateLimited
		}
		slog.Warn("start github device flow failed", "error", err)
		return nil, apperr.ErrProviderUnavailable
	}
	expiresIn := flow.ExpiresIn
	if expiresIn <= 0 {
		expiresIn = defaultLoginExpiry
	}
	interval := flow.Interval
	if interval <= 0 {
		interval = defaultLoginInterval
	}
	sessionID, err := tokenutil.Generate()
	if err != nil {
		return nil, err
	}
	now := nowMS()
	session := &authdomain.LoginSession{
		SessionHash:     tokenutil.Hash(sessionID),
		Provider:        providerID,
		DeviceCode:      flow.DeviceCode,
		IntervalSeconds: intervalSeconds(interval),
		ExpiresAt:       now + expiresIn.Milliseconds(),
		CreatedAt:       now,
	}
	if err := authrepo.LoginSessionRepo.Create(db.DB, session); err != nil {
		return nil, err
	}
	_ = authrepo.LoginSessionRepo.DeleteExpired(db.DB, now)
	return &LoginStart{
		SessionID:       sessionID,
		UserCode:        flow.UserCode,
		VerificationURI: flow.VerificationURI,
		ExpiresAt:       session.ExpiresAt,
		IntervalSeconds: session.IntervalSeconds,
	}, nil
}

// PollLogin 轮询登录会话；授权成功后签发访问令牌。
func (a *authApp) PollLogin(ctx context.Context, sessionID string) (*LoginResult, error) {
	if sessionID == "" {
		return nil, apperr.ErrLoginSessionInvalid
	}
	hash := tokenutil.Hash(sessionID)
	session, err := authrepo.LoginSessionRepo.FindByHash(db.DB, hash)
	if err != nil {
		return nil, apperr.ErrLoginSessionInvalid
	}
	now := nowMS()
	if now >= session.ExpiresAt {
		_ = authrepo.LoginSessionRepo.Delete(db.DB, hash)
		return &LoginResult{Status: authdomain.LoginStatusExpired}, nil
	}
	if session.UsedAt != 0 {
		_ = authrepo.LoginSessionRepo.Delete(db.DB, hash)
		return nil, apperr.ErrLoginSessionInvalid
	}
	interval := time.Duration(session.IntervalSeconds) * time.Second
	if session.LastPolledAt != 0 && now < session.LastPolledAt+interval.Milliseconds() {
		return &LoginResult{
			Status:          authdomain.LoginStatusPending,
			IntervalSeconds: session.IntervalSeconds,
		}, nil
	}
	if err := authrepo.LoginSessionRepo.TouchPoll(db.DB, hash, now); err != nil {
		return nil, err
	}
	prov, ok := providerByID(session.Provider)
	if !ok {
		_ = authrepo.LoginSessionRepo.Delete(db.DB, hash)
		return &LoginResult{Status: authdomain.LoginStatusFailed}, nil
	}
	poll, err := prov.PollDeviceToken(ctx, session.DeviceCode)
	if err != nil {
		if errors.Is(err, provider.ErrRateLimited) {
			slog.Warn("github device token poll rate limited", "error", err)
			return nil, apperr.ErrProviderRateLimited
		}
		// 瞬时网络故障不终止登录：保留会话，等客户端下一个轮询间隔再试。
		slog.Warn("poll github device token failed; keeping login pending", "error", err)
		return &LoginResult{
			Status:          authdomain.LoginStatusPending,
			IntervalSeconds: session.IntervalSeconds,
		}, nil
	}
	switch poll.Kind {
	case provider.PollPending:
		return &LoginResult{
			Status:          authdomain.LoginStatusPending,
			IntervalSeconds: session.IntervalSeconds,
		}, nil
	case provider.PollSlowDown:
		next := intervalSeconds(poll.Interval)
		if next <= session.IntervalSeconds {
			next = session.IntervalSeconds + 5
		}
		if err := authrepo.LoginSessionRepo.UpdateInterval(db.DB, hash, next); err != nil {
			return nil, err
		}
		return &LoginResult{
			Status:          authdomain.LoginStatusSlowDown,
			IntervalSeconds: next,
		}, nil
	case provider.PollExpired:
		_ = authrepo.LoginSessionRepo.Delete(db.DB, hash)
		return &LoginResult{Status: authdomain.LoginStatusExpired}, nil
	case provider.PollDenied:
		_ = authrepo.LoginSessionRepo.Delete(db.DB, hash)
		return &LoginResult{Status: authdomain.LoginStatusDenied}, nil
	case provider.PollFailed:
		_ = authrepo.LoginSessionRepo.Delete(db.DB, hash)
		return &LoginResult{Status: authdomain.LoginStatusFailed}, nil
	case provider.PollAuthorized:
		if poll.AccessToken == "" {
			_ = authrepo.LoginSessionRepo.Delete(db.DB, hash)
			return &LoginResult{Status: authdomain.LoginStatusFailed}, nil
		}
		return a.completeLogin(ctx, prov, session, poll.AccessToken)
	default:
		_ = authrepo.LoginSessionRepo.Delete(db.DB, hash)
		return &LoginResult{Status: authdomain.LoginStatusFailed}, nil
	}
}

func (a *authApp) completeLogin(
	ctx context.Context,
	prov provider.Provider,
	session *authdomain.LoginSession,
	accessToken string,
) (*LoginResult, error) {
	identity, err := prov.FetchIdentity(ctx, accessToken)
	if err != nil {
		slog.Warn("fetch github identity failed", "error", err)
		return nil, apperr.ErrProviderUnavailable
	}
	if config.Current.GitHubAllowedOrg != "" {
		member, err := prov.IsOrgMember(ctx, accessToken, config.Current.GitHubAllowedOrg, identity.Login)
		if err != nil {
			slog.Warn("check github organization membership failed", "error", err)
			return nil, apperr.ErrProviderUnavailable
		}
		if !member {
			_ = authrepo.LoginSessionRepo.Delete(db.DB, session.SessionHash)
			return &LoginResult{Status: authdomain.LoginStatusOrgNotAllowed}, nil
		}
	}
	email, err := prov.FetchVerifiedEmail(ctx, accessToken)
	if err != nil {
		slog.Warn("fetch github verified email failed", "error", err)
		return nil, apperr.ErrProviderUnavailable
	}
	email = authdomain.NormalizeEmail(email)

	var user *authdomain.User
	var tokens *authdomain.Tokens
	err = db.DB.Transaction(func(tx *gorm.DB) error {
		claimed, err := authrepo.LoginSessionRepo.Claim(tx, session.SessionHash, nowMS())
		if err != nil {
			return err
		}
		if !claimed {
			return errSessionConsumed
		}
		resolved, err := a.resolveUser(tx, session.Provider, identity, email)
		if err != nil {
			return err
		}
		issued, err := a.IssueSessionInTx(tx, resolved.ID, IssueSessionOptions{
			Kind: authdomain.SessionKindDaemon,
		})
		if err != nil {
			return err
		}
		if err := authrepo.LoginSessionRepo.Delete(tx, session.SessionHash); err != nil {
			return err
		}
		user = resolved
		tokens = issued
		return nil
	})
	if errors.Is(err, errSessionConsumed) {
		return nil, apperr.ErrLoginSessionInvalid
	}
	if err != nil {
		return nil, err
	}
	if email != "" {
		user.Email = email
	} else if err := a.hydrateEmails(db.DB, []*authdomain.User{user}); err != nil {
		return nil, err
	}
	return &LoginResult{
		Status: authdomain.LoginStatusAuthorized,
		User:   user,
		Tokens: tokens,
	}, nil
}

func (a *authApp) resolveUser(
	tx *gorm.DB,
	providerID authdomain.ProviderID,
	identity provider.Identity,
	email string,
) (*authdomain.User, error) {
	existing, err := authrepo.IdentityRepo.FindByProviderUser(tx, providerID, identity.ProviderUserID)
	if err == nil {
		user, err := authrepo.UserRepo.FindByID(tx, existing.UserID)
		if err != nil {
			return nil, err
		}
		if email != "" && email != existing.ProviderEmail {
			if err := authrepo.IdentityRepo.UpdateEmail(tx, providerID, identity.ProviderUserID, email); err != nil {
				return nil, err
			}
		}
		if email != "" {
			user.Email = email
		} else {
			user.Email = existing.ProviderEmail
		}
		return user, nil
	}
	if !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		return nil, err
	}

	user, createdUser, err := a.findOrCreateUser(tx, identity, email)
	if err != nil {
		return nil, err
	}
	newIdentity := &authdomain.Identity{
		Provider:       providerID,
		ProviderUserID: identity.ProviderUserID,
		UserID:         user.ID,
		ProviderLogin:  identity.Login,
		ProviderEmail:  email,
		CreatedAt:      nowMS(),
	}
	if err := authrepo.IdentityRepo.Create(tx, newIdentity); err != nil {
		if raced, lookupErr := authrepo.IdentityRepo.FindByProviderUser(tx, providerID, identity.ProviderUserID); lookupErr == nil {
			if createdUser {
				_ = authrepo.UserRepo.Delete(tx, user.ID)
			}
			user, lookupErr = authrepo.UserRepo.FindByID(tx, raced.UserID)
			if lookupErr != nil {
				return nil, lookupErr
			}
			user.Email = raced.ProviderEmail
			return user, nil
		}
		return nil, err
	}
	user.Email = email
	return user, nil
}

func (a *authApp) findOrCreateUser(
	tx *gorm.DB,
	identity provider.Identity,
	email string,
) (*authdomain.User, bool, error) {
	if email != "" {
		identities, err := authrepo.IdentityRepo.ListByProviderEmail(tx, email)
		if err != nil {
			return nil, false, err
		}
		userIDs := distinctUserIDs(identities)
		switch len(userIDs) {
		case 1:
			user, err := authrepo.UserRepo.FindByID(tx, userIDs[0])
			if err != nil {
				return nil, false, err
			}
			return user, false, nil
		case 0:
			user, err := a.createUser(tx, identity)
			return user, true, err
		default:
			slog.Warn(
				"verified email maps to multiple users; creating a new user",
				"users", len(userIDs),
				"provider_login", identity.Login,
			)
			user, err := a.createUser(tx, identity)
			return user, true, err
		}
	}
	user, err := a.createUser(tx, identity)
	return user, true, err
}

func (a *authApp) createUser(tx *gorm.DB, identity provider.Identity) (*authdomain.User, error) {
	name := strings.TrimSpace(identity.Name)
	if name == "" {
		name = strings.TrimSpace(identity.Login)
	}
	if runes := []rune(name); len(runes) > 200 {
		name = string(runes[:200])
	}
	user := &authdomain.User{
		Name:      name,
		CreatedAt: nowMS(),
	}
	if err := authrepo.UserRepo.Create(tx, user); err != nil {
		return nil, err
	}
	return user, nil
}

func distinctUserIDs(identities []authdomain.Identity) []uint64 {
	seen := make(map[uint64]struct{}, len(identities))
	ids := make([]uint64, 0, len(identities))
	for _, identity := range identities {
		if identity.UserID == 0 {
			continue
		}
		if _, ok := seen[identity.UserID]; ok {
			continue
		}
		seen[identity.UserID] = struct{}{}
		ids = append(ids, identity.UserID)
	}
	return ids
}

func intervalSeconds(interval time.Duration) int {
	seconds := int(interval / time.Second)
	if seconds < 1 {
		return 1
	}
	return seconds
}
