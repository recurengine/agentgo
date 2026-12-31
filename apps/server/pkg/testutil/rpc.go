package testutil

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"connectrpc.com/vanguard/vanguardgrpc"
	"google.golang.org/grpc"
)

// NewRPCServer 启动 connect-go + vanguard 的测试服务端。
func NewRPCServer(
	t *testing.T,
	register func(grpc.ServiceRegistrar),
	interceptors ...connect.ServerInterceptor,
) *httptest.Server {
	t.Helper()
	server := connect.NewServer(interceptors...)
	register(vanguardgrpc.NewServiceRegistrar(server))
	mux := http.NewServeMux()
	connecthttp.Mount(mux, server)
	httpServer := httptest.NewServer(mux)
	t.Cleanup(httpServer.Close)
	return httpServer
}
