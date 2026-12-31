package app_test

import (
	"testing"

	mobileapp "server/internal/mobile/app"
	mobiledomain "server/internal/mobile/domain"
)

func registerComputer(
	t *testing.T, userID uint64, deviceID, name string,
) *mobiledomain.Computer {
	t.Helper()
	computer, err := mobileapp.MobileApp.RegisterComputer(userID, deviceID, name)
	if err != nil {
		t.Fatal(err)
	}
	return computer
}
