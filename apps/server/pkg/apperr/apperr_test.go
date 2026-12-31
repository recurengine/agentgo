package apperr_test

import (
	"errors"
	"fmt"
	"testing"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
	"server/pkg/i18n"
)

func TestSentinelCarriesBusinessCode(t *testing.T) {
	code := serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_NOT_FOUND
	err := apperr.ErrFileObjectNotFound

	got, ok := apperr.CodeOf(err)
	if !ok || got != code {
		t.Fatalf("CodeOf = %v, %v; want %v, true", got, ok, code)
	}
	if !apperr.Is(err, code) {
		t.Fatal("Is must match the sentinel code")
	}
	if apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		t.Fatal("Is must not match another code")
	}

	st, ok := status.FromError(err)
	if !ok || st.Code() != codes.Code(code) {
		t.Fatalf("status code = %v, ok = %v; want %v", st.Code(), ok, code)
	}
	if st.Message() != "file object not found" {
		t.Fatalf("status message = %q", st.Message())
	}
	details := st.Details()
	if len(details) != 1 {
		t.Fatalf("details = %d, want 1", len(details))
	}
	business, ok := details[0].(*serverpb.ServerErrorDetail)
	if !ok || business.GetCode() != code || business.GetMessage() != "file object not found" {
		t.Fatalf("detail = %#v", details[0])
	}
}

func TestCodeOfWrappedError(t *testing.T) {
	code := serverpb.ServerErrorCode_SERVER_ERROR_CODE_COMPUTER_NOT_FOUND
	err := fmt.Errorf("lookup: %w", apperr.ErrComputerNotFound)
	if !apperr.Is(err, code) {
		t.Fatal("wrapped business error must be found")
	}
}

func TestCodeOfPlainError(t *testing.T) {
	if _, ok := apperr.CodeOf(errors.New("plain")); ok {
		t.Fatal("plain error must not carry a business code")
	}
	if apperr.Is(nil, serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND) {
		t.Fatal("nil error must not match")
	}
}

func TestLocalizeBusinessError(t *testing.T) {
	code := serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_NOT_FOUND
	localized, ok := apperr.Localize(apperr.ErrFileObjectNotFound, i18n.LocaleZHCN)
	if !ok {
		t.Fatal("business error must be localizable")
	}
	st, statusOK := status.FromError(localized)
	if !statusOK || st.Code() != codes.Code(code) {
		t.Fatalf("status code = %v, ok = %v; want %v", st.Code(), statusOK, code)
	}
	if st.Message() != "文件对象不存在" {
		t.Fatalf("status message = %q", st.Message())
	}
	details := st.Details()
	if len(details) != 1 {
		t.Fatalf("details = %d, want 1", len(details))
	}
	business, detailOK := details[0].(*serverpb.ServerErrorDetail)
	if !detailOK || business.GetCode() != code || business.GetMessage() != "文件对象不存在" {
		t.Fatalf("detail = %#v", details[0])
	}
	if !apperr.Is(localized, code) {
		t.Fatal("localized error must keep the business code")
	}
}

func TestLocalizeKeepsEnglish(t *testing.T) {
	localized, ok := apperr.Localize(apperr.ErrUnauthenticated, i18n.LocaleEN)
	if !ok {
		t.Fatal("business error must be localizable")
	}
	st, _ := status.FromError(localized)
	if st.Message() != "unauthenticated" {
		t.Fatalf("status message = %q", st.Message())
	}
}

func TestLocalizeRejectsNonBusinessErrors(t *testing.T) {
	if _, ok := apperr.Localize(errors.New("boom"), i18n.LocaleZHCN); ok {
		t.Fatal("plain error must not be localizable")
	}
	if _, ok := apperr.Localize(status.Error(codes.Internal, "boom"), i18n.LocaleZHCN); ok {
		t.Fatal("status error without business detail must not be localizable")
	}
}
