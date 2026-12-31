package app_test

import (
	"fmt"
	"testing"
	"time"

	mobileapp "server/internal/mobile/app"
	mobiledomain "server/internal/mobile/domain"
	"server/pkg/clock"
	"server/pkg/db"
	"server/pkg/testutil"
	"server/pkg/tokenutil"
)

func TestMobileTimestampsUseUnixMilliseconds(t *testing.T) {
	testutil.Setup(t)
	base := time.Date(2026, 5, 6, 7, 8, 9, 456_000_000, time.UTC)
	now := base
	clock.Now = func() time.Time { return now }
	owner := user(t, "millis-mobile")
	deviceID := fmt.Sprintf("millis-computer-%d", time.Now().UnixNano())

	computer := registerComputer(t, owner.id, deviceID, "Desktop")
	type computerTimes struct {
		CreatedAt  int64
		UpdatedAt  int64
		LastSeenAt int64
	}
	readComputer := func() computerTimes {
		t.Helper()
		var row computerTimes
		if err := db.DB.Raw(
			"SELECT created_at, updated_at, last_seen_at FROM computer WHERE id = ?", computer.ID,
		).Scan(&row).Error; err != nil {
			t.Fatal(err)
		}
		return row
	}
	created := now.UnixMilli()
	row := readComputer()
	if row.CreatedAt != created || row.UpdatedAt != created || row.LastSeenAt != 0 {
		t.Fatalf("created computer timestamps = %+v", row)
	}

	now = base.Add(time.Second)
	registerComputer(t, owner.id, deviceID, "Desktop 2")
	row = readComputer()
	if row.CreatedAt != created || row.UpdatedAt != now.UnixMilli() || row.LastSeenAt != 0 {
		t.Fatalf("updated computer timestamps = %+v", row)
	}

	credential, expiresAt, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computer.ID)
	if err != nil {
		t.Fatal(err)
	}
	if expiresAt != now.UnixMilli()+mobiledomain.LoginCredentialTTL.Milliseconds() {
		t.Fatalf("credential expiry = %d", expiresAt)
	}
	var credCreated, credUsed int64
	if err := db.DB.Raw(
		"SELECT created_at, used_at FROM mobile_login_credential WHERE credential_hash = ?",
		tokenutil.Hash(credential),
	).Row().Scan(&credCreated, &credUsed); err != nil {
		t.Fatal(err)
	}
	if credCreated != now.UnixMilli() || credUsed != 0 {
		t.Fatalf("credential timestamps = %d/%d", credCreated, credUsed)
	}

	now = base.Add(2 * time.Second)
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "millis-device", "Pixel", owner.id,
	); err != nil {
		t.Fatal(err)
	}
	var pairingCreated, pairingUpdated int64
	if err := db.DB.Raw(
		"SELECT created_at, updated_at FROM mobile_pairing WHERE computer_id = ? AND device_id = ?",
		computer.ID, "millis-device",
	).Row().Scan(&pairingCreated, &pairingUpdated); err != nil {
		t.Fatal(err)
	}
	if pairingCreated != now.UnixMilli() || pairingUpdated != now.UnixMilli() {
		t.Fatalf("pairing timestamps = %d/%d", pairingCreated, pairingUpdated)
	}

	if err := mobileapp.MobileApp.SetOnline(computer.ID, true); err != nil {
		t.Fatal(err)
	}
	row = readComputer()
	if row.UpdatedAt != now.UnixMilli() || row.LastSeenAt != now.UnixMilli() {
		t.Fatalf("online timestamps = %+v", row)
	}
	now = base.Add(3 * time.Second)
	if err := mobileapp.MobileApp.SetOnline(computer.ID, false); err != nil {
		t.Fatal(err)
	}
	row = readComputer()
	if row.UpdatedAt != now.UnixMilli() || row.LastSeenAt != base.Add(2*time.Second).UnixMilli() {
		t.Fatalf("offline timestamps = %+v", row)
	}
}
