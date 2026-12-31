package app_test

import (
	"fmt"
	"testing"
	"time"

	mobileapp "server/internal/mobile/app"
	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
	"server/pkg/testutil"
)

func user(t *testing.T, prefix string) *authUser {
	t.Helper()
	email := fmt.Sprintf("%s-%d@example.com", prefix, time.Now().UnixNano())
	user, _ := testutil.SeedLogin(t, email)
	return &authUser{id: user.ID, email: user.Email}
}

type authUser struct {
	id    uint64
	email string
}

func TestPairingLifecycle(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "mobile-owner")
	deviceID := fmt.Sprintf("computer-%d", time.Now().UnixNano())
	computerID := registerComputer(t, owner.id, deviceID, "Desktop").ID
	credential, _, err := mobileapp.MobileApp.CreateLoginCredential(owner.id, computerID)
	if err != nil {
		t.Fatal(err)
	}
	_, _, computer, pairing, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "device-1", "Pixel", 0,
	)
	if err != nil {
		t.Fatal(err)
	}
	if computer.DeviceID != deviceID || computer.ID != computerID || pairing.ID == 0 {
		t.Fatalf("unexpected pairing result %#v %#v", computer, pairing)
	}
	computers, err := mobileapp.MobileApp.ListComputers(owner.id)
	if err != nil || len(computers) != 1 || computers[0].DeviceID != deviceID || computers[0].ID != computerID {
		t.Fatalf("list computers: %#v %v", computers, err)
	}
	devices, err := mobileapp.MobileApp.ListPairedDevices(owner.id, computerID)
	if err != nil || len(devices) != 1 || devices[0].DeviceID != "device-1" {
		t.Fatalf("list devices: %#v %v", devices, err)
	}
	if err := mobileapp.MobileApp.AuthorizeMobile(owner.id, computerID, "device-1"); err != nil {
		t.Fatalf("authorize paired device: %v", err)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, "device-2", "Other", 0,
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID) {
		t.Fatalf("one-time credential must be rejected, got %v", err)
	}
	if err := mobileapp.MobileApp.RevokePairing(owner.id, computerID, "device-1"); err != nil {
		t.Fatal(err)
	}
	if err := mobileapp.MobileApp.AuthorizeMobile(owner.id, computerID, "device-1"); err == nil {
		t.Fatal("revoked device must not authorize")
	}
}
