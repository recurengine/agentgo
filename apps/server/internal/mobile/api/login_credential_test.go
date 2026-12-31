package api_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/grpc"

	authapi "server/internal/auth/api"
	mobileapi "server/internal/mobile/api"
	"server/pkg/connectx"
	serverpb "server/pkg/gen/server"
	serverconnect "server/pkg/gen/server/serverconnect"
	"server/pkg/testutil"
)

func TestRedeemLoginCredentialAuthenticatedAddComputer(t *testing.T) {
	testutil.Setup(t)
	server := newMobileServiceServer(t)
	owner, daemonToken := testutil.SeedLogin(
		t,
		fmt.Sprintf("credential-auth-api-%d@example.com", time.Now().UnixNano()),
	)
	daemonClient := mobileServiceClient(server, daemonToken)
	deviceID := fmt.Sprintf("credential-auth-api-computer-%d", time.Now().UnixNano())
	computerID := registerComputerRPC(t, daemonClient, deviceID, "Desktop")
	created, err := daemonClient.CreateLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.CreateLoginCredentialRequest{ComputerId: computerID},
	))
	if err != nil {
		t.Fatal(err)
	}
	mobileToken := testutil.SeedMobileSession(t, owner.ID)
	authenticated := mobileServiceClient(server, mobileToken.AccessToken)
	redeemed, err := authenticated.RedeemLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RedeemLoginCredentialRequest{
			Credential: created.Msg.Credential,
			DeviceId:   "auth-api-device",
			DeviceName: "Pixel",
		},
	))
	if err != nil {
		t.Fatal(err)
	}
	if redeemed.Msg.Tokens != nil || redeemed.Msg.Computer == nil || redeemed.Msg.User == nil {
		t.Fatalf("authenticated redeem must bind without tokens: %#v", redeemed.Msg)
	}
	anonymous := mobileServiceClient(server, "")
	if _, err := anonymous.RedeemLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RedeemLoginCredentialRequest{
			Credential: created.Msg.Credential,
			DeviceId:   "auth-api-device-2",
			DeviceName: "Other",
		},
	)); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID {
		t.Fatalf("used credential must be rejected, got %v", err)
	}
}

func TestRedeemLoginCredentialAccountMismatch(t *testing.T) {
	testutil.Setup(t)
	server := newMobileServiceServer(t)
	owner, daemonToken := testutil.SeedLogin(
		t,
		fmt.Sprintf("credential-mismatch-api-%d@example.com", time.Now().UnixNano()),
	)
	other, _ := testutil.SeedLogin(
		t,
		fmt.Sprintf("credential-mismatch-other-%d@example.com", time.Now().UnixNano()),
	)
	daemonClient := mobileServiceClient(server, daemonToken)
	deviceID := fmt.Sprintf("credential-mismatch-api-computer-%d", time.Now().UnixNano())
	computerID := registerComputerRPC(t, daemonClient, deviceID, "Desktop")
	created, err := daemonClient.CreateLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.CreateLoginCredentialRequest{ComputerId: computerID},
	))
	if err != nil {
		t.Fatal(err)
	}
	otherMobile := testutil.SeedMobileSession(t, other.ID)
	otherClient := mobileServiceClient(server, otherMobile.AccessToken)
	if _, err := otherClient.RedeemLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RedeemLoginCredentialRequest{
			Credential: created.Msg.Credential,
			DeviceId:   "other-device",
			DeviceName: "Other",
		},
	)); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_OTHER_ACCOUNT {
		t.Fatalf("cross-account redeem must be denied, got %v", err)
	}
	anonymous := mobileServiceClient(server, "")
	redeemed, err := anonymous.RedeemLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RedeemLoginCredentialRequest{
			Credential: created.Msg.Credential,
			DeviceId:   "owner-device",
			DeviceName: "Pixel",
		},
	))
	if err != nil {
		t.Fatal(err)
	}
	if redeemed.Msg.Tokens == nil || redeemed.Msg.User == nil || redeemed.Msg.User.Id != owner.ID {
		t.Fatalf("credential must remain redeemable by its owner: %#v", redeemed.Msg)
	}
}

func TestRedeemLoginCredentialStrictOptionalAuth(t *testing.T) {
	testutil.Setup(t)
	server := newMobileServiceServer(t)
	_, daemonToken := testutil.SeedLogin(
		t,
		fmt.Sprintf("credential-strict-auth-%d@example.com", time.Now().UnixNano()),
	)
	daemonClient := mobileServiceClient(server, daemonToken)
	deviceID := fmt.Sprintf("credential-strict-auth-computer-%d", time.Now().UnixNano())
	computerID := registerComputerRPC(t, daemonClient, deviceID, "Desktop")
	created, err := daemonClient.CreateLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.CreateLoginCredentialRequest{ComputerId: computerID},
	))
	if err != nil {
		t.Fatal(err)
	}
	request := &serverpb.RedeemLoginCredentialRequest{
		Credential: created.Msg.Credential,
		DeviceId:   "strict-auth-device",
		DeviceName: "Pixel",
	}
	invalid := mobileServiceClient(server, "invalid-token")
	if _, err := invalid.RedeemLoginCredential(
		context.Background(), connect.NewRequest(request),
	); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED {
		t.Fatalf("invalid bearer must return unauthenticated, got %v", err)
	}
	if _, err := daemonClient.RedeemLoginCredential(
		context.Background(), connect.NewRequest(request),
	); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_PERMISSION_DENIED {
		t.Fatalf("daemon session must be rejected, got %v", err)
	}
	anonymous := mobileServiceClient(server, "")
	redeemed, err := anonymous.RedeemLoginCredential(context.Background(), connect.NewRequest(request))
	if err != nil {
		t.Fatal(err)
	}
	if redeemed.Msg.Tokens == nil {
		t.Fatal("failed authenticated attempts must not consume the credential")
	}
}

func TestLoginCredentialRPC(t *testing.T) {
	testutil.Setup(t)
	server := testutil.NewRPCServer(t, func(registrar grpc.ServiceRegistrar) {
		serverpb.RegisterMobileServiceServer(registrar, mobileapi.MobileAPI)
	}, connectx.ErrorInterceptor, authapi.Interceptor)

	email := fmt.Sprintf("credential-api-%d@example.com", time.Now().UnixNano())
	_, token := testutil.SeedLogin(t, email)
	client := serverconnect.NewMobileServiceClient(
		server.Client(),
		server.URL,
		connect.WithInterceptors(connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
			return func(ctx context.Context, request connect.AnyRequest) (connect.AnyResponse, error) {
				request.Header().Set("Authorization", "Bearer "+token)
				return next(ctx, request)
			}
		})),
	)
	anonymous := serverconnect.NewMobileServiceClient(server.Client(), server.URL)

	deviceID := fmt.Sprintf("credential-api-computer-%d", time.Now().UnixNano())
	computerID := registerComputerRPC(t, client, deviceID, "Credential Desktop")
	if _, err := anonymous.CreateLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.CreateLoginCredentialRequest{ComputerId: computerID},
	)); err == nil {
		t.Fatal("anonymous create must be rejected")
	}
	created, err := client.CreateLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.CreateLoginCredentialRequest{ComputerId: computerID},
	))
	if err != nil {
		t.Fatal(err)
	}
	if len(created.Msg.Credential) != 64 || created.Msg.ExpiresAt == 0 {
		t.Fatalf("unexpected credential: %#v", created.Msg)
	}
	redeemed, err := anonymous.RedeemLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RedeemLoginCredentialRequest{
			Credential: created.Msg.Credential,
			DeviceId:   "credential-device",
			DeviceName: "Pixel",
		},
	))
	if err != nil {
		t.Fatal(err)
	}
	if redeemed.Msg.Tokens == nil || redeemed.Msg.Tokens.AccessToken == "" ||
		redeemed.Msg.Tokens.RefreshToken == "" ||
		redeemed.Msg.User == nil || redeemed.Msg.Computer == nil {
		t.Fatalf("unexpected redeem reply: %#v", redeemed.Msg)
	}
	mobileClient := serverconnect.NewMobileServiceClient(
		server.Client(),
		server.URL,
		connect.WithInterceptors(connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
			return func(ctx context.Context, request connect.AnyRequest) (connect.AnyResponse, error) {
				request.Header().Set("Authorization", "Bearer "+redeemed.Msg.Tokens.AccessToken)
				return next(ctx, request)
			}
		})),
	)
	computers, err := mobileClient.ListComputers(context.Background(), connect.NewRequest(
		&serverpb.ListComputersRequest{},
	))
	if err != nil || len(computers.Msg.Computers) != 1 || computers.Msg.Computers[0].ComputerId != computerID {
		t.Fatalf("redeemed token must list the paired computer: %#v %v", computers, err)
	}
	if _, err := mobileClient.RegisterComputer(context.Background(), connect.NewRequest(
		&serverpb.RegisterComputerRequest{DeviceId: deviceID, Name: "x"},
	)); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_PERMISSION_DENIED {
		t.Fatalf("mobile session must not register computers, got %v", err)
	}
	var replayError error
	_, replayError = anonymous.RedeemLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RedeemLoginCredentialRequest{
			Credential: created.Msg.Credential,
			DeviceId:   "credential-device-2",
			DeviceName: "Other",
		},
	))
	if replayError == nil {
		t.Fatal("replayed credential must be rejected")
	}
	if got := testutil.ServerError(t, replayError).GetCode(); got != serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID {
		t.Fatalf("replayed credential must map to credential invalid, got %v", got)
	}
}

func TestPermanentLoginCredentialRPC(t *testing.T) {
	testutil.Setup(t)
	server := newMobileServiceServer(t)
	_, daemonToken := testutil.SeedLogin(
		t,
		fmt.Sprintf("permanent-api-%d@example.com", time.Now().UnixNano()),
	)
	daemonClient := mobileServiceClient(server, daemonToken)
	deviceID := fmt.Sprintf("permanent-api-computer-%d", time.Now().UnixNano())
	computerID := registerComputerRPC(t, daemonClient, deviceID, "Desktop")
	created, err := daemonClient.CreateLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.CreateLoginCredentialRequest{ComputerId: computerID, Permanent: true},
	))
	if err != nil {
		t.Fatal(err)
	}
	if created.Msg.ExpiresAt != 0 || created.Msg.Credential == "" {
		t.Fatalf("unexpected permanent credential reply: %#v", created.Msg)
	}
	paired, err := daemonClient.ListPairedDevices(context.Background(), connect.NewRequest(
		&serverpb.ListPairedDevicesRequest{ComputerId: computerID},
	))
	if err != nil {
		t.Fatal(err)
	}
	if !paired.Msg.HasPermanentCredential {
		t.Fatal("list paired devices must report the permanent credential")
	}
	anonymous := mobileServiceClient(server, "")
	for index := 0; index < 2; index++ {
		redeemed, err := anonymous.RedeemLoginCredential(context.Background(), connect.NewRequest(
			&serverpb.RedeemLoginCredentialRequest{
				Credential: created.Msg.Credential,
				DeviceId:   fmt.Sprintf("permanent-api-device-%d", index),
				DeviceName: "Pixel",
			},
		))
		if err != nil {
			t.Fatal(err)
		}
		if redeemed.Msg.Tokens == nil {
			t.Fatalf("permanent credential redeem %d must issue tokens", index)
		}
	}
	if _, err := daemonClient.RevokeLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RevokeLoginCredentialRequest{ComputerId: computerID},
	)); err != nil {
		t.Fatal(err)
	}
	paired, err = daemonClient.ListPairedDevices(context.Background(), connect.NewRequest(
		&serverpb.ListPairedDevicesRequest{ComputerId: computerID},
	))
	if err != nil {
		t.Fatal(err)
	}
	if paired.Msg.HasPermanentCredential {
		t.Fatal("revoked credential must not report permanent")
	}
	if _, err := anonymous.RedeemLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RedeemLoginCredentialRequest{
			Credential: created.Msg.Credential,
			DeviceId:   "permanent-api-device-after-revoke",
			DeviceName: "Pixel",
		},
	)); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID {
		t.Fatalf("revoked credential must be rejected, got %v", err)
	}
}
