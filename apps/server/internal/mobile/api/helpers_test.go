package api_test

import (
	"context"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/grpc"

	authapi "server/internal/auth/api"
	mobileapi "server/internal/mobile/api"
	mobileapp "server/internal/mobile/app"
	"server/pkg/connectx"
	serverpb "server/pkg/gen/server"
	serverconnect "server/pkg/gen/server/serverconnect"
	"server/pkg/testutil"
)

type authUser struct {
	id    uint64
	email string
}

func user(t *testing.T, prefix string) *authUser {
	t.Helper()
	email := fmt.Sprintf("%s-%d@example.com", prefix, time.Now().UnixNano())
	user, _ := testutil.SeedLogin(t, email)
	return &authUser{id: user.ID, email: user.Email}
}

func loginToken(t *testing.T, email string) string {
	t.Helper()
	_, token := testutil.SeedLogin(t, email)
	return token
}

func newMobileServiceServer(t *testing.T) *httptest.Server {
	t.Helper()
	return testutil.NewRPCServer(t, func(registrar grpc.ServiceRegistrar) {
		serverpb.RegisterMobileServiceServer(registrar, mobileapi.MobileAPI)
	}, connectx.ErrorInterceptor, authapi.Interceptor)
}

func mobileServiceClient(
	server *httptest.Server,
	token string,
) serverconnect.MobileServiceClient {
	if token == "" {
		return serverconnect.NewMobileServiceClient(server.Client(), server.URL)
	}
	return serverconnect.NewMobileServiceClient(
		server.Client(),
		server.URL,
		connect.WithInterceptors(connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
			return func(ctx context.Context, request connect.AnyRequest) (connect.AnyResponse, error) {
				request.Header().Set("Authorization", "Bearer "+token)
				return next(ctx, request)
			}
		})),
	)
}

func registerComputerRPC(
	t *testing.T,
	client serverconnect.MobileServiceClient,
	deviceID, name string,
) uint64 {
	t.Helper()
	reply, err := client.RegisterComputer(context.Background(), connect.NewRequest(
		&serverpb.RegisterComputerRequest{DeviceId: deviceID, Name: name},
	))
	if err != nil {
		t.Fatal(err)
	}
	return reply.Msg.ComputerId
}

// pairDevice 用一次性登录凭证匿名绑定设备，供中继等测试准备配对关系。
func pairDevice(t *testing.T, userID, computerID uint64, deviceID, deviceName string) {
	t.Helper()
	credential, _, err := mobileapp.MobileApp.CreateLoginCredential(userID, computerID)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, _, err := mobileapp.MobileApp.RedeemLoginCredential(
		credential, deviceID, deviceName, 0,
	); err != nil {
		t.Fatal(err)
	}
}
