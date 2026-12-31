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

func TestMobileServiceRPC(t *testing.T) {
	testutil.Setup(t)
	server := testutil.NewRPCServer(t, func(registrar grpc.ServiceRegistrar) {
		serverpb.RegisterMobileServiceServer(registrar, mobileapi.MobileAPI)
	}, connectx.ErrorInterceptor, authapi.Interceptor)

	email := fmt.Sprintf("mobile-api-%d@example.com", time.Now().UnixNano())
	user, token := testutil.SeedLogin(t, email)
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

	deviceID := fmt.Sprintf("api-computer-%d", time.Now().UnixNano())
	computerID := registerComputerRPC(t, client, deviceID, "API Desktop")
	mobileToken := testutil.SeedMobileSession(t, user.ID)
	mobileClient := serverconnect.NewMobileServiceClient(
		server.Client(),
		server.URL,
		connect.WithInterceptors(connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
			return func(ctx context.Context, request connect.AnyRequest) (connect.AnyResponse, error) {
				request.Header().Set("Authorization", "Bearer "+mobileToken.AccessToken)
				return next(ctx, request)
			}
		})),
	)
	if _, err := mobileClient.RegisterComputer(context.Background(), connect.NewRequest(
		&serverpb.RegisterComputerRequest{
			DeviceId: deviceID,
			Name:     "Hijack",
		},
	)); testutil.ServerError(t, err).GetCode() != serverpb.ServerErrorCode_SERVER_ERROR_CODE_PERMISSION_DENIED {
		t.Fatalf("mobile session must not register computers, got %v", err)
	}
	credentialResponse, err := client.CreateLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.CreateLoginCredentialRequest{ComputerId: computerID},
	))
	if err != nil {
		t.Fatal(err)
	}
	redeemed, err := mobileClient.RedeemLoginCredential(context.Background(), connect.NewRequest(
		&serverpb.RedeemLoginCredentialRequest{
			Credential: credentialResponse.Msg.Credential,
			DeviceId:   "device-api",
			DeviceName: "Pixel",
		},
	))
	if err != nil {
		t.Fatal(err)
	}
	if redeemed.Msg.Computer == nil || redeemed.Msg.Tokens != nil ||
		redeemed.Msg.Computer.ComputerId != computerID {
		t.Fatalf("authenticated redeem must bind without tokens: %#v", redeemed.Msg)
	}
	computers, err := client.ListComputers(context.Background(), connect.NewRequest(
		&serverpb.ListComputersRequest{},
	))
	if err != nil || len(computers.Msg.Computers) != 1 {
		t.Fatalf("list computers: %#v %v", computers, err)
	}
	devices, err := client.ListPairedDevices(context.Background(), connect.NewRequest(
		&serverpb.ListPairedDevicesRequest{ComputerId: computerID},
	))
	if err != nil || len(devices.Msg.Devices) != 1 {
		t.Fatalf("list devices: %#v %v", devices, err)
	}
	if _, err := client.RevokePairing(context.Background(), connect.NewRequest(
		&serverpb.RevokePairingRequest{ComputerId: computerID, DeviceId: "device-api"},
	)); err != nil {
		t.Fatal(err)
	}
	if _, err := anonymous.ListComputers(context.Background(), connect.NewRequest(
		&serverpb.ListComputersRequest{},
	)); err == nil {
		t.Fatal("unauthenticated request must fail")
	}
}
