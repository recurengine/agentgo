package app_test

import (
	"fmt"
	"sync"
	"testing"
	"time"

	authapp "server/internal/auth/app"
	authdomain "server/internal/auth/domain"
	mobileapp "server/internal/mobile/app"
	"server/pkg/apperr"
	"server/pkg/clock"
	"server/pkg/db"
	serverpb "server/pkg/gen/server"
	"server/pkg/testutil"
	"server/pkg/tokenutil"
)

func TestLoginCredentialLifecycle(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "credential-owner")
	deviceID := fmt.Sprintf("credential-computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	credential, expiresAt, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	if len(credential) != 64 || expiresAt <= time.Now().UnixMilli() {
		t.Fatalf("unexpected credential %q %v", credential, expiresAt)
	}
	if ttl := time.Duration(expiresAt-time.Now().UnixMilli()) * time.Millisecond; ttl > 6*time.Minute {
		t.Fatalf("credential TTL too long: %v", ttl)
	}
	var stored string
	if err := db.DB.Raw(
		"SELECT credential_hash FROM mobile_login_credential WHERE credential_hash = ?",
		tokenutil.Hash(credential),
	).Scan(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if stored != tokenutil.Hash(credential) {
		t.Fatal("credential must be stored as a hash")
	}
	var plaintext int64
	if err := db.DB.Raw(
		"SELECT COUNT(*) FROM mobile_login_credential WHERE credential_hash = ?",
		credential,
	).Scan(&plaintext).Error; err != nil {
		t.Fatal(err)
	}
	if plaintext != 0 {
		t.Fatal("plaintext credential must not be stored")
	}

	user, tokens, computer, pairing, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "credential-device", "Pixel", 0,
	)
	if err != nil {
		t.Fatal(err)
	}
	if user.ID != owner.id || tokens == nil || tokens.AccessToken == "" ||
		tokens.RefreshToken == "" || computer.DeviceID != deviceID || computer.ID != computerID || pairing.ID == 0 {
		t.Fatalf("unexpected redeem result %#v %#v %#v %#v", user, tokens, computer, pairing)
	}
	authenticated, err := authapp.AuthApp.AuthenticateWithSession(tokens.AccessToken)
	if err != nil || authenticated.UserID != owner.id ||
		authenticated.Kind != string(authdomain.SessionKindMobile) {
		t.Fatalf("issued token must authenticate owner as mobile: %#v %v", authenticated, err)
	}
	computers, err := mobileapp.MobileApp.ListComputers(owner.id)
	if err != nil || len(computers) != 1 || computers[0].DeviceID != deviceID || computers[0].ID != computerID {
		t.Fatalf("redeem must pair the computer: %#v %v", computers, err)
	}
	devices, err := mobileapp.MobileApp.ListPairedDevices(owner.id, computerID)
	if err != nil || len(devices) != 1 || devices[0].DeviceID != "credential-device" {
		t.Fatalf("redeem must create a device pairing: %#v %v", devices, err)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "credential-device-2", "Other", 0,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
		t.Fatalf("one-time credential must be rejected, got %v", err)
	}
}

func TestLoginCredentialExpiryAndOwnership(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "credential-expiry-owner")
	other := user(t, "credential-expiry-other")
	deviceID := fmt.Sprintf("credential-expiry-computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	if _, _, err := mobileapp.MobileApp.CreateLoginCredential(other.id, computerID); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_COMPUTER_NOT_OWNED) {
		t.Fatalf("non-owner must not create a credential, got %v", err)
	}
	credential, _, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		"unknown-credential", "d1", "Pixel", 0,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
		t.Fatalf("unknown credential must be rejected, got %v", err)
	}
	clock.Now = func() time.Time { return time.Now().Add(6 * time.Minute) }
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "d1", "Pixel", 0,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
		t.Fatalf("expired credential must be rejected, got %v", err)
	}
}

func TestLoginCredentialAuthenticatedAddComputer(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "credential-auth-owner")
	deviceID := fmt.Sprintf("credential-auth-computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	testutil.SeedMobileSession(t, owner.id)
	var before int64
	if err := db.DB.Raw("SELECT COUNT(*) FROM access_token WHERE user_id = ?", owner.id).Scan(&before).Error; err != nil {
		t.Fatal(err)
	}
	credential, _, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	user, tokens, computer, pairing, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "auth-device", "Pixel", owner.id,
	)
	if err != nil {
		t.Fatal(err)
	}
	if user.ID != owner.id || tokens != nil || computer.DeviceID != deviceID || computer.ID != computerID || pairing.ID == 0 {
		t.Fatalf("unexpected authenticated redeem result %#v %#v %#v %#v", user, tokens, computer, pairing)
	}
	var after int64
	if err := db.DB.Raw("SELECT COUNT(*) FROM access_token WHERE user_id = ?", owner.id).Scan(&after).Error; err != nil {
		t.Fatal(err)
	}
	if after != before {
		t.Fatalf("authenticated redeem must not issue a session: before=%d after=%d", before, after)
	}
	devices, err := mobileapp.MobileApp.ListPairedDevices(owner.id, computerID)
	if err != nil || len(devices) != 1 || devices[0].DeviceID != "auth-device" {
		t.Fatalf("authenticated redeem must pair the device: %#v %v", devices, err)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "auth-device-2", "Other", 0,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
		t.Fatalf("consumed credential must be rejected, got %v", err)
	}
}

func TestLoginCredentialAccountMismatchKeepsCredential(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "credential-mismatch-owner")
	other := user(t, "credential-mismatch-other")
	deviceID := fmt.Sprintf("credential-mismatch-computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	credential, _, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "mismatch-device", "Pixel", other.id,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_OTHER_ACCOUNT) {
		t.Fatalf("cross-account redeem must be rejected, got %v", err)
	}
	var used int64
	if err := db.DB.Raw(
		"SELECT COUNT(*) FROM mobile_login_credential WHERE credential_hash = ? AND used_at <> 0",
		tokenutil.Hash(credential),
	).Scan(&used).Error; err != nil {
		t.Fatal(err)
	}
	if used != 0 {
		t.Fatal("cross-account redeem must not consume the credential")
	}
	user, tokens, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "owner-device", "Pixel", 0,
	)
	if err != nil {
		t.Fatal(err)
	}
	if user.ID != owner.id || tokens == nil {
		t.Fatalf("owner must still redeem the credential: %#v %#v", user, tokens)
	}
}

func TestLoginCredentialConcurrentRedeem(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "credential-concurrent-owner")
	deviceID := fmt.Sprintf("credential-concurrent-computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	credential, _, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make([]error, 2)
	for index := range results {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			_, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
				credential, fmt.Sprintf("device-%d", index), "Pixel", 0,
			)
			results[index] = err
		}(index)
	}
	wg.Wait()
	successes := 0
	for _, err := range results {
		if err == nil {
			successes++
			continue
		}
		if !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
			t.Fatalf("unexpected concurrent redeem error: %v", err)
		}
	}
	if successes != 1 {
		t.Fatalf("exactly one concurrent redeem must succeed, got %d", successes)
	}
}

func TestLoginCredentialRefreshReplacesPrevious(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "credential-refresh-owner")
	deviceID := fmt.Sprintf("credential-refresh-computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	first, _, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	second, expiresAt, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	if first == second || expiresAt <= time.Now().UnixMilli() {
		t.Fatalf("unexpected refreshed credential %q %q %v", first, second, expiresAt)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		first, "refresh-device-old", "Pixel", 0,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
		t.Fatalf("replaced credential must be rejected, got %v", err)
	}
	if _, tokens, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		second, "refresh-device-new", "Pixel", 0,
	); err != nil || tokens == nil {
		t.Fatalf("current credential must redeem: %#v %v", tokens, err)
	}
	hasPermanent, err := mobileapp.MobileApp.HasPermanentLoginCredential(owner.id, computerID)
	if err != nil || hasPermanent {
		t.Fatalf("one-time credential must not be permanent: %v %v", hasPermanent, err)
	}
}

func TestPermanentLoginCredentialIsReusableAndRevocable(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "permanent-credential-owner")
	deviceID := fmt.Sprintf("permanent-credential-computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	oneTime, _, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	permanent, expiresAt, err := mobileapp.MobileApp.CreatePermanentLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	if expiresAt != 0 {
		t.Fatalf("permanent credential must not expire: %v", expiresAt)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		oneTime, "permanent-old-device", "Pixel", 0,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
		t.Fatalf("replaced one-time credential must be rejected, got %v", err)
	}

	clock.Now = func() time.Time { return time.Now().Add(24 * time.Hour) }
	for index := 0; index < 3; index++ {
		user, tokens, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
			permanent, fmt.Sprintf("permanent-device-%d", index), "Pixel", 0,
		)
		if err != nil || user.ID != owner.id || tokens == nil {
			t.Fatalf("permanent credential redeem %d failed: %#v %v", index, tokens, err)
		}
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		permanent, "permanent-other-account", "Pixel", owner.id+1000000,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_OTHER_ACCOUNT) {
		t.Fatalf("cross-account redeem must be rejected, got %v", err)
	}
	var usedAt, storedExpiresAt int64
	var storedPermanent bool
	if err := db.DB.Raw(
		"SELECT used_at, expires_at, permanent FROM mobile_login_credential WHERE computer_id = ?",
		computerID,
	).Row().Scan(&usedAt, &storedExpiresAt, &storedPermanent); err != nil {
		t.Fatal(err)
	}
	if usedAt != 0 || storedExpiresAt != 0 || !storedPermanent {
		t.Fatalf("permanent record changed: used=%d expires=%d permanent=%v", usedAt, storedExpiresAt, storedPermanent)
	}
	hasPermanent, err := mobileapp.MobileApp.HasPermanentLoginCredential(owner.id, computerID)
	if err != nil || !hasPermanent {
		t.Fatalf("computer must report permanent credential: %v %v", hasPermanent, err)
	}
	var count int64
	if err := db.DB.Raw(
		"SELECT COUNT(*) FROM mobile_login_credential WHERE computer_id = ?",
		computerID,
	).Scan(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("computer must keep exactly one credential, got %d", count)
	}

	if err := mobileapp.MobileApp.RevokeLoginCredential(owner.id, computerID); err != nil {
		t.Fatal(err)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		permanent, "permanent-after-revoke", "Pixel", 0,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
		t.Fatalf("revoked permanent credential must be rejected, got %v", err)
	}
	hasPermanent, err = mobileapp.MobileApp.HasPermanentLoginCredential(owner.id, computerID)
	if err != nil || hasPermanent {
		t.Fatalf("revoked credential must not report permanent: %v %v", hasPermanent, err)
	}
	if err := mobileapp.MobileApp.RevokeLoginCredential(owner.id, computerID); err != nil {
		t.Fatalf("revoking an absent credential must succeed: %v", err)
	}
}

func TestPermanentLoginCredentialConcurrentRedeem(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "permanent-concurrent-owner")
	deviceID := fmt.Sprintf("permanent-concurrent-computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	credential, _, err := mobileapp.MobileApp.CreatePermanentLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make([]error, 4)
	for index := range results {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			_, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
				credential, fmt.Sprintf("permanent-concurrent-device-%d", index), "Pixel", 0,
			)
			results[index] = err
		}(index)
	}
	wg.Wait()
	for index, err := range results {
		if err != nil {
			t.Fatalf("concurrent permanent redeem %d failed: %v", index, err)
		}
	}
}
