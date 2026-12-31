package forward

import (
	"context"
	"errors"
	"net/http"
	"time"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"connectrpc.com/vanguard"

	serverpb "server/pkg/gen/server"
	"server/pkg/httpx"
)

const (
	appUpdateServiceName = "AppUpdateService"
	// serverAddrHeader 是转发请求携带的本服务端地址请求头（scheme://host[:port]）。
	serverAddrHeader = "x-agentgo-server-addr"
)

// Register 把应用服务的 AppUpdateService 转发到官网的 Connect 服务。
// 应用服务不解析请求、不判断版本，只负责透传。
func Register(rpcServer *connect.Server, baseURL string, timeout time.Duration) error {
	if rpcServer == nil {
		return errors.New("connect server is required")
	}
	if baseURL == "" {
		return errors.New("app update website URL is required")
	}
	service := serverpb.File_server_app_update_proto.Services().ByName(appUpdateServiceName)
	if service == nil {
		return errors.New("app update service descriptor not found")
	}
	httpClient := &http.Client{Timeout: timeout}
	baseTransport := connecthttp.NewTransport(
		httpClient, baseURL,
		connecthttp.WithSendCodec(connect.CodecNameProto),
	)
	upstream := connect.NewClient(
		procedureTransport{
			base:       baseTransport,
			procedures: websiteProcedures,
		},
		withServerAddr(),
	)
	rpcServer.Register(vanguard.ForwardService(upstream, service)...)
	return nil
}

// websiteProcedures 把应用服务公开协议的方法映射到官网同语义的 Connect 方法。
var websiteProcedures = map[string]string{
	"/server.AppUpdateService/CheckForcedUpdate": "/website.ReleaseService/CheckForcedUpdate",
	"/server.AppUpdateService/CheckUpdate":       "/website.ReleaseService/CheckUpdate",
}

// withServerAddr 在转发请求头中写入本服务端的对外地址；客户端伪造的同名请求头会被覆盖或删除。
func withServerAddr() connect.ClientInterceptor {
	return func(next connect.ClientFunc) connect.ClientFunc {
		return func(ctx context.Context, spec connect.Spec) (connect.ClientStream, error) {
			if info, ok := connect.CallInfoForClientContext(ctx); ok {
				if origin := httpx.RequestOrigin(ctx); origin != "" {
					info.RequestHeader().Set(serverAddrHeader, origin)
				} else {
					info.RequestHeader().Delete(serverAddrHeader)
				}
			}
			return next(ctx, spec)
		}
	}
}

// procedureTransport 只改写出站 RPC 路径，请求和响应消息仍按公共协议原样转发。
type procedureTransport struct {
	base       connect.Transport
	procedures map[string]string
}

func (t procedureTransport) NewClientStream(ctx context.Context, spec connect.Spec) (connect.ClientStream, error) {
	if procedure, ok := t.procedures[spec.Procedure]; ok {
		spec.Procedure = procedure
	}
	return t.base.NewClientStream(ctx, spec)
}
