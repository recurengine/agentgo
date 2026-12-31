package connectx_test

import (
	"errors"
	"testing"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connectproto"

	"server/pkg/apperr"
	"server/pkg/connectx"
	serverpb "server/pkg/gen/server"
)

func TestToErrorConvertsStatusError(t *testing.T) {
	code := serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED
	err := connectx.ToError(apperr.ErrUnauthenticated)

	var connectErr *connect.Error
	if !errors.As(err, &connectErr) {
		t.Fatalf("error = %v, want connect error", err)
	}
	if connectErr.Code() != connect.Code(code) {
		t.Fatalf("code = %v, want %v", connectErr.Code(), code)
	}
	if connectErr.Message() != "unauthenticated" {
		t.Fatalf("message = %q", connectErr.Message())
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
	if !ok || business.GetCode() != code || business.GetMessage() != "unauthenticated" {
		t.Fatalf("detail = %#v", decoded)
	}
	if !apperr.Is(err, code) {
		t.Fatal("converted error must keep the business code through its cause")
	}
}

func TestToErrorMasksPlainError(t *testing.T) {
	err := connectx.ToError(errors.New("boom"))
	var connectErr *connect.Error
	if !errors.As(err, &connectErr) {
		t.Fatalf("error = %v, want connect error", err)
	}
	if connectErr.Code() != connect.CodeInternal || connectErr.Message() != "internal error" {
		t.Fatalf("error = %v", connectErr)
	}
	if len(connectErr.Details()) != 0 {
		t.Fatalf("details = %#v, want none", connectErr.Details())
	}
}

func TestToErrorPassesConnectError(t *testing.T) {
	original := connect.NewError(connect.CodeUnavailable, "down")
	if got := connectx.ToError(original); got != error(original) {
		t.Fatalf("ToError = %v, want original connect error", got)
	}
	if got := connectx.ToError(nil); got != nil {
		t.Fatalf("ToError(nil) = %v", got)
	}
}
