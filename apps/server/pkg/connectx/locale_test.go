package connectx

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connectproto"

	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
	"server/pkg/i18n"
)

const testProcedure = "/test.Service/Get"

func newTestServer(handler connect.ServerFunc) *connect.Server {
	server := connect.NewServer(LocaleInterceptor, ErrorInterceptor)
	server.Register(connect.Method{
		Spec:    connect.Spec{Procedure: testProcedure},
		Handler: handler,
	})
	return server
}

func callTestServer(t *testing.T, server *connect.Server, acceptLanguage string) error {
	t.Helper()
	info := &connect.CallInfo{}
	if acceptLanguage != "" {
		info.RequestHeader().Set("Accept-Language", acceptLanguage)
	}
	return server.Call(context.Background(), testProcedure, info, &fakeStream{})
}

func TestErrorInterceptorLocalizesByRequestLanguage(t *testing.T) {
	code := serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED
	server := newTestServer(func(context.Context, connect.Spec, connect.ServerStream) error {
		return apperr.ErrUnauthenticated
	})

	cases := []struct {
		name           string
		acceptLanguage string
		wantMessage    string
	}{
		{name: "zh-CN", acceptLanguage: "zh-CN,zh;q=0.9,en;q=0.8", wantMessage: "未认证或会话已失效"},
		{name: "en", acceptLanguage: "en-US,en;q=0.9", wantMessage: "unauthenticated"},
		{name: "missing", acceptLanguage: "", wantMessage: "unauthenticated"},
		{name: "unsupported", acceptLanguage: "fr-FR", wantMessage: "unauthenticated"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			err := callTestServer(t, server, testCase.acceptLanguage)
			var connectErr *connect.Error
			if !errors.As(err, &connectErr) {
				t.Fatalf("error = %v, want connect error", err)
			}
			if connectErr.Code() != connect.Code(code) {
				t.Fatalf("code = %v, want %v", connectErr.Code(), code)
			}
			if connectErr.Message() != testCase.wantMessage {
				t.Fatalf("message = %q, want %q", connectErr.Message(), testCase.wantMessage)
			}
			details := connectErr.Details()
			if len(details) != 1 || details[0].Type != "server.ServerErrorDetail" {
				t.Fatalf("details = %#v", details)
			}
			decoded, decodeErr := connectproto.UnmarshalErrorDetail(details[0])
			if decodeErr != nil {
				t.Fatal(decodeErr)
			}
			business, ok := decoded.(*serverpb.ServerErrorDetail)
			if !ok || business.GetCode() != code || business.GetMessage() != testCase.wantMessage {
				t.Fatalf("detail = %#v", decoded)
			}
			if !apperr.Is(err, code) {
				t.Fatal("converted error must keep the business code through its cause")
			}
		})
	}
}

func TestErrorInterceptorLocalizesNonBusinessError(t *testing.T) {
	server := newTestServer(func(context.Context, connect.Spec, connect.ServerStream) error {
		return errors.New("boom")
	})
	err := callTestServer(t, server, "zh-CN")
	var connectErr *connect.Error
	if !errors.As(err, &connectErr) {
		t.Fatalf("error = %v, want connect error", err)
	}
	if connectErr.Code() != connect.CodeInternal {
		t.Fatalf("code = %v, want internal", connectErr.Code())
	}
	if connectErr.Message() != "服务器内部错误" {
		t.Fatalf("message = %q", connectErr.Message())
	}
	if len(connectErr.Details()) != 0 {
		t.Fatalf("details = %#v, want none", connectErr.Details())
	}
}

func TestLocaleInterceptorExposesLanguageToHandler(t *testing.T) {
	var got i18n.Locale
	server := newTestServer(func(ctx context.Context, _ connect.Spec, _ connect.ServerStream) error {
		got = i18n.FromContext(ctx)
		return nil
	})
	if err := callTestServer(t, server, "zh-CN"); err != nil {
		t.Fatalf("call = %v", err)
	}
	if got != i18n.LocaleZHCN {
		t.Fatalf("handler locale = %q, want zh-CN", got)
	}
}
