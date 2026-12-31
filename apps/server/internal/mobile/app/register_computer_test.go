package app_test

import (
	"fmt"
	"testing"
	"time"

	mobileapp "server/internal/mobile/app"
	mobilerepo "server/internal/mobile/repo"
	"server/pkg/apperr"
	"server/pkg/db"
	serverpb "server/pkg/gen/server"
	"server/pkg/testutil"
)

// Scenario: mobile-remote-access/computer-registration
func TestRegisterComputerDoesNotIssueSession(t *testing.T) {
	testutil.Setup(t)
	owner := user(t, "register-computer-owner")
	other := user(t, "register-computer-other")
	computerID := fmt.Sprintf("register-computer-%d", time.Now().UnixNano())

	var before int64
	if err := db.DB.Raw(
		"SELECT COUNT(*) FROM access_token WHERE user_id = ?", owner.id,
	).Scan(&before).Error; err != nil {
		t.Fatal(err)
	}
	created, err := mobileapp.MobileApp.RegisterComputer(
		owner.id, computerID, "Desktop",
	)
	if err != nil {
		t.Fatal(err)
	}
	computer, err := mobilerepo.ComputerRepo.FindByDeviceID(db.DB, computerID)
	if err != nil {
		t.Fatal(err)
	}
	if created.ID != computer.ID || created.ID == 0 {
		t.Fatalf("register returned unexpected computer: %+v", created)
	}
	if computer.OwnerUserID != owner.id || computer.Name != "Desktop" {
		t.Fatalf("unexpected computer: %+v", computer)
	}
	if _, err := mobileapp.MobileApp.RegisterComputer(
		owner.id, computerID, "Desktop 2",
	); err != nil {
		t.Fatal(err)
	}
	computer, err = mobilerepo.ComputerRepo.FindByDeviceID(db.DB, computerID)
	if err != nil {
		t.Fatal(err)
	}
	if computer.Name != "Desktop 2" {
		t.Fatalf("computer was not updated: %+v", computer)
	}
	if _, err := mobileapp.MobileApp.RegisterComputer(
		other.id, computerID, "Hijack",
	); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_COMPUTER_NOT_OWNED) {
		t.Fatalf("non-owner registration error = %v, want permission", err)
	}
	var after int64
	if err := db.DB.Raw(
		"SELECT COUNT(*) FROM access_token WHERE user_id = ?", owner.id,
	).Scan(&after).Error; err != nil {
		t.Fatal(err)
	}
	if after != before {
		t.Fatalf("register computer created sessions: before=%d after=%d", before, after)
	}
}
