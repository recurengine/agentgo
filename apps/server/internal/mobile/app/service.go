package app

import (
	"strings"

	"gorm.io/gorm"

	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	mobiledomain "server/internal/mobile/domain"
	mobilerepo "server/internal/mobile/repo"
	"server/pkg/apperr"
	"server/pkg/clock"
	"server/pkg/db"
	serverpb "server/pkg/gen/server"
	"server/pkg/tokenutil"
)

// MobileApp 是手机远程接入用例的进程级单例。
var MobileApp = new(mobileApp)

// nowMS 返回当前 Unix 毫秒时间；测试通过替换 clock.Now 控制它。
func nowMS() int64 { return clock.Now().UnixMilli() }

type mobileApp struct{}

func (a *mobileApp) computer(userID uint64, computerID uint64) (*mobiledomain.Computer, error) {
	computer, err := mobilerepo.ComputerRepo.FindByID(db.DB, computerID)
	if err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
			return nil, apperr.ErrComputerNotFound
		}
		return nil, err
	}
	if computer.OwnerUserID != userID {
		return nil, apperr.ErrComputerNotOwned
	}
	return computer, nil
}

// upsertComputer 在事务内注册或更新电脑，并校验归属。
func upsertComputer(tx *gorm.DB, userID uint64, deviceID, name string, now int64) (*mobiledomain.Computer, error) {
	existing, err := mobilerepo.ComputerRepo.FindByDeviceIDForUpdate(tx, deviceID)
	if err != nil && !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		return nil, err
	}
	if err == nil && existing.OwnerUserID != userID {
		return nil, apperr.ErrComputerNotOwned
	}
	if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		computer := &mobiledomain.Computer{
			DeviceID:    deviceID,
			OwnerUserID: userID,
			Name:        name,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		if err := mobilerepo.ComputerRepo.Create(tx, computer); err != nil {
			return nil, err
		}
		return computer, nil
	}
	if err := mobilerepo.ComputerRepo.UpdateFields(tx, existing.ID, map[string]any{
		"name": name,
	}, now); err != nil {
		return nil, err
	}
	existing.Name = name
	existing.UpdatedAt = now
	return existing, nil
}

// RegisterComputer 注册或更新电脑；只维护电脑归属，不签发会话。
func (a *mobileApp) RegisterComputer(
	userID uint64, deviceID, name string,
) (*mobiledomain.Computer, error) {
	deviceID = strings.TrimSpace(deviceID)
	name = strings.TrimSpace(name)
	if deviceID == "" || name == "" {
		return nil, apperr.ErrInvalidArgument
	}
	now := nowMS()
	var computer *mobiledomain.Computer
	err := db.DB.Transaction(func(tx *gorm.DB) error {
		var err error
		computer, err = upsertComputer(tx, userID, deviceID, name, now)
		return err
	})
	if err != nil {
		return nil, err
	}
	return computer, nil
}

// AuthorizeComputer 校验电脑归属。
func (a *mobileApp) AuthorizeComputer(userID uint64, computerID uint64) error {
	_, err := a.computer(userID, computerID)
	return err
}

// ensurePairing 在事务内建立或更新手机与电脑的配对。
func ensurePairing(
	tx *gorm.DB,
	computerID uint64, userID uint64, deviceID, deviceName string, now int64,
) (*mobiledomain.Pairing, error) {
	existing, err := mobilerepo.PairingRepo.Find(tx, computerID, userID, deviceID)
	if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		pairing := mobiledomain.Pairing{
			ComputerID: computerID,
			UserID:     userID,
			DeviceID:   deviceID,
			DeviceName: deviceName,
			CreatedAt:  now,
			UpdatedAt:  now,
		}
		if err := mobilerepo.PairingRepo.Create(tx, &pairing); err != nil {
			return nil, err
		}
		return &pairing, nil
	}
	if err != nil {
		return nil, err
	}
	if err := mobilerepo.PairingRepo.UpdateFields(tx, existing.ID, map[string]any{
		"device_name": deviceName,
	}, now); err != nil {
		return nil, err
	}
	existing.DeviceName = deviceName
	existing.UpdatedAt = now
	return existing, nil
}

// CreateLoginCredential 生成并替换电脑的一次性登录凭证；服务端只保存摘要，明文仅返回一次。
func (a *mobileApp) CreateLoginCredential(userID uint64, computerID uint64) (string, int64, error) {
	return a.replaceLoginCredential(userID, computerID, false)
}

// CreatePermanentLoginCredential 生成并替换电脑的永久登录凭证；凭证不会被消费或过期。
func (a *mobileApp) CreatePermanentLoginCredential(userID uint64, computerID uint64) (string, int64, error) {
	return a.replaceLoginCredential(userID, computerID, true)
}

func (a *mobileApp) replaceLoginCredential(
	userID uint64, computerID uint64, permanent bool,
) (string, int64, error) {
	computer, err := a.computer(userID, computerID)
	if err != nil {
		return "", 0, err
	}
	credential, err := tokenutil.Generate()
	if err != nil {
		return "", 0, err
	}
	now := nowMS()
	expiresAt := int64(0)
	if !permanent {
		expiresAt = now + mobiledomain.LoginCredentialTTL.Milliseconds()
	}
	if err := mobilerepo.LoginCredentialRepo.SaveForComputer(db.DB, &mobiledomain.LoginCredential{
		CredentialHash: tokenutil.Hash(credential),
		UserID:         userID,
		ComputerID:     computer.ID,
		CreatedAt:      now,
		ExpiresAt:      expiresAt,
		UsedAt:         0,
		Permanent:      permanent,
	}); err != nil {
		return "", 0, err
	}
	return credential, expiresAt, nil
}

// RevokeLoginCredential 删除电脑当前的登录凭证；已有配对不受影响。
func (a *mobileApp) RevokeLoginCredential(userID uint64, computerID uint64) error {
	if _, err := a.computer(userID, computerID); err != nil {
		return err
	}
	return mobilerepo.LoginCredentialRepo.DeleteForComputer(db.DB, computerID)
}

// HasPermanentLoginCredential 返回电脑当前唯一凭证是否为永久凭证。
func (a *mobileApp) HasPermanentLoginCredential(userID uint64, computerID uint64) (bool, error) {
	if _, err := a.computer(userID, computerID); err != nil {
		return false, err
	}
	return mobilerepo.LoginCredentialRepo.IsPermanent(db.DB, computerID)
}

// RedeemLoginCredential 兑换登录凭证：一次性凭证消费一次，永久凭证可重复兑换。
// authenticatedUserID 为 0 时签发手机根会话并自动绑定电脑；非 0 时仅绑定电脑，
// 不签发新令牌，且凭证必须属于该账号，否则拒绝并回滚消费。
func (a *mobileApp) RedeemLoginCredential(
	credential, deviceID, deviceName string, authenticatedUserID uint64,
) (*authdomain.User, *authdomain.Tokens, *mobiledomain.Computer, *mobiledomain.Pairing, error) {
	credential = strings.TrimSpace(credential)
	deviceID = strings.TrimSpace(deviceID)
	deviceName = strings.TrimSpace(deviceName)
	if credential == "" || deviceID == "" {
		return nil, nil, nil, nil, apperr.ErrInvalidArgument
	}
	var user *authdomain.User
	var tokens *authdomain.Tokens
	var computer mobiledomain.Computer
	var pairing *mobiledomain.Pairing
	now := nowMS()
	err := db.DB.Transaction(func(tx *gorm.DB) error {
		record, err := mobilerepo.LoginCredentialRepo.Redeem(tx, tokenutil.Hash(credential), now)
		if err != nil {
			return err
		}
		if authenticatedUserID != 0 && record.UserID != authenticatedUserID {
			// 回滚一次性凭证的消费；凭证仍可由所属账号兑换。
			return apperr.ErrLoginCredentialOtherAccount
		}
		found, err := mobilerepo.ComputerRepo.FindByID(tx, record.ComputerID)
		if err != nil {
			if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
				return apperr.ErrComputerNotFound
			}
			return err
		}
		if found.OwnerUserID != record.UserID {
			return apperr.ErrComputerNotOwned
		}
		computer = *found
		pairing, err = ensurePairing(tx, record.ComputerID, record.UserID, deviceID, deviceName, now)
		if err != nil {
			return err
		}
		user, err = authapp.AuthApp.UserByIDInTx(tx, record.UserID)
		if err != nil {
			return err
		}
		if authenticatedUserID != 0 {
			return nil
		}
		tokens, err = authapp.AuthApp.IssueSessionInTx(tx, record.UserID, authapp.IssueSessionOptions{
			Kind: authdomain.SessionKindMobile,
		})
		return err
	})
	if err != nil {
		return nil, nil, nil, nil, err
	}
	return user, tokens, &computer, pairing, nil
}

// ListComputers 列出账号已配对的电脑。
func (a *mobileApp) ListComputers(userID uint64) ([]mobiledomain.Computer, error) {
	pairings, err := mobilerepo.PairingRepo.ListByUser(db.DB, userID)
	if err != nil {
		return nil, err
	}
	ids := make([]uint64, 0, len(pairings))
	for _, pairing := range pairings {
		ids = append(ids, pairing.ComputerID)
	}
	if len(ids) == 0 {
		return []mobiledomain.Computer{}, nil
	}
	return mobilerepo.ComputerRepo.ListByIDs(db.DB, ids)
}

// ListPairedDevices 列出电脑上已配对的手机。
func (a *mobileApp) ListPairedDevices(userID uint64, computerID uint64) ([]mobiledomain.Pairing, error) {
	if _, err := a.computer(userID, computerID); err != nil {
		return nil, err
	}
	return mobilerepo.PairingRepo.ListByComputer(db.DB, computerID)
}

// RevokePairing 撤销设备配对。
func (a *mobileApp) RevokePairing(userID uint64, computerID uint64, deviceID string) error {
	computer, err := mobilerepo.ComputerRepo.FindByID(db.DB, computerID)
	if err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
			return apperr.ErrComputerNotFound
		}
		return err
	}
	allowed := computer.OwnerUserID == userID
	if !allowed {
		_, err := mobilerepo.PairingRepo.Find(db.DB, computer.ID, userID, deviceID)
		allowed = err == nil
	}
	if !allowed {
		return apperr.ErrComputerNotOwned
	}
	rows, err := mobilerepo.PairingRepo.Delete(db.DB, computer.ID, deviceID)
	if err != nil {
		return err
	}
	if rows == 0 {
		return apperr.ErrPairingNotFound
	}
	return nil
}

// AuthorizeMobile 校验手机配对关系。
func (a *mobileApp) AuthorizeMobile(userID uint64, computerID uint64, deviceID string) error {
	if deviceID == "" {
		return apperr.ErrPairingRequired
	}
	if _, err := mobilerepo.PairingRepo.Find(db.DB, computerID, userID, deviceID); err != nil {
		if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
			return apperr.ErrPairingRequired
		}
		return err
	}
	return nil
}

// SetOnline 更新电脑在线状态。
func (a *mobileApp) SetOnline(computerID uint64, online bool) error {
	return mobilerepo.ComputerRepo.SetOnline(db.DB, computerID, online, nowMS())
}

// MarkAllOffline 在进程启动时把所有电脑置为离线。
func (a *mobileApp) MarkAllOffline() error {
	return mobilerepo.ComputerRepo.MarkAllOffline(db.DB, nowMS())
}
