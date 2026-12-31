package forward

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"
	connectv2 "connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"

	serverpb "server/pkg/gen/server"
	"server/pkg/gen/server/serverconnect"
	"server/pkg/httpx"
)

type fakeWebsite struct {
	mu          sync.Mutex
	paths       []string
	deviceID    string
	serverAddr  string
	forcedReply *serverpb.CheckForcedUpdateReply
	updateReply *serverpb.CheckUpdateReply
	err         error
}

func (f *fakeWebsite) CheckForcedUpdate(
	_ context.Context, req *connect.Request[serverpb.CheckForcedUpdateRequest],
) (*connect.Response[serverpb.CheckForcedUpdateReply], error) {
	f.mu.Lock()
	f.deviceID = req.Header().Get("x-device-id")
	f.serverAddr = req.Header().Get("x-agentgo-server-addr")
	f.mu.Unlock()
	if f.err != nil {
		return nil, f.err
	}
	return connect.NewResponse(f.forcedReply), nil
}

func (f *fakeWebsite) CheckUpdate(
	_ context.Context, req *connect.Request[serverpb.CheckUpdateRequest],
) (*connect.Response[serverpb.CheckUpdateReply], error) {
	_ = req
	if f.err != nil {
		return nil, f.err
	}
	return connect.NewResponse(f.updateReply), nil
}

func (f *fakeWebsite) notePath(path string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.paths = append(f.paths, path)
}

func (f *fakeWebsite) snapshot() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.paths...)
}

func newForwardServer(t *testing.T, website *fakeWebsite) (*httptest.Server, *httptest.Server) {
	t.Helper()
	_, publicHandler := serverconnect.NewAppUpdateServiceHandler(website)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		website.notePath(r.URL.Path)
		switch r.URL.Path {
		case "/website.ReleaseService/CheckForcedUpdate":
			r.URL.Path = serverconnect.AppUpdateServiceCheckForcedUpdateProcedure
		case "/website.ReleaseService/CheckUpdate":
			r.URL.Path = serverconnect.AppUpdateServiceCheckUpdateProcedure
		}
		publicHandler.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)

	rpcServer := connectv2.NewServer()
	if err := Register(rpcServer, upstream.URL, time.Second); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	connecthttp.Mount(mux, rpcServer)
	proxy := httptest.NewServer(httpx.WithRequestOrigin(mux, nil))
	t.Cleanup(proxy.Close)
	return upstream, proxy
}

func TestForwardCheckForcedUpdateRewritesPath(t *testing.T) {
	website := &fakeWebsite{forcedReply: &serverpb.CheckForcedUpdateReply{
		Required: true,
		Latest: &serverpb.AppUpdateTarget{
			Version: "1.2.3", Tag: "v1.2.3", Arch: "arm64", Format: "apk",
			FileName: "agentgo.apk", SizeBytes: 42,
			Sha256:      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			DownloadUrl: "https://downloads.example.com/agentgo.apk",
		},
	}}
	_, proxy := newForwardServer(t, website)
	client := serverconnect.NewAppUpdateServiceClient(http.DefaultClient, proxy.URL)
	req := connect.NewRequest(&serverpb.CheckForcedUpdateRequest{
		Platform: serverpb.AppPlatform_APP_PLATFORM_ANDROID,
		Arch:     "arm64", Format: "apk", CurrentVersion: "1.0.0",
	})
	req.Header().Set("x-device-id", "device-1")
	resp, err := client.CheckForcedUpdate(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	if !resp.Msg.Required || resp.Msg.Latest.GetVersion() != "1.2.3" {
		t.Fatalf("reply = %+v", resp.Msg)
	}
	paths := website.snapshot()
	if len(paths) != 1 || paths[0] != "/website.ReleaseService/CheckForcedUpdate" {
		t.Fatalf("upstream paths = %v", paths)
	}
	if website.deviceID != "device-1" {
		t.Fatalf("forwarded device id = %q", website.deviceID)
	}
	if website.serverAddr != proxy.URL {
		t.Fatalf("forwarded server addr = %q, want %q", website.serverAddr, proxy.URL)
	}
}

func TestForwardCheckUpdateSupportsGRPCWebClient(t *testing.T) {
	website := &fakeWebsite{updateReply: &serverpb.CheckUpdateReply{UpdateAvailable: true}}
	_, proxy := newForwardServer(t, website)
	client := serverconnect.NewAppUpdateServiceClient(http.DefaultClient, proxy.URL, connect.WithGRPCWeb())
	req := connect.NewRequest(&serverpb.CheckUpdateRequest{
		Platform: serverpb.AppPlatform_APP_PLATFORM_ANDROID,
		Arch:     "arm64", Format: "apk", CurrentVersion: "1.0.0",
	})
	resp, err := client.CheckUpdate(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	if !resp.Msg.UpdateAvailable {
		t.Fatalf("reply = %+v", resp.Msg)
	}
	paths := website.snapshot()
	if len(paths) != 1 || paths[0] != "/website.ReleaseService/CheckUpdate" {
		t.Fatalf("upstream paths = %v", paths)
	}
}

func TestForwardPassesUpstreamError(t *testing.T) {
	website := &fakeWebsite{err: connect.NewError(connect.CodeInvalidArgument, errors.New("bad target"))}
	_, proxy := newForwardServer(t, website)
	client := serverconnect.NewAppUpdateServiceClient(http.DefaultClient, proxy.URL)
	req := connect.NewRequest(&serverpb.CheckUpdateRequest{
		Platform: serverpb.AppPlatform_APP_PLATFORM_ANDROID,
		Arch:     "x64", Format: "apk", CurrentVersion: "1.0.0",
	})
	_, err := client.CheckUpdate(context.Background(), req)
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("code = %v, err = %v", connect.CodeOf(err), err)
	}
}
