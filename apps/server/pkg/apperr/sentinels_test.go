package apperr

import (
	"testing"

	serverpb "server/pkg/gen/server"
)

func TestSentinelsMatchCodes(t *testing.T) {
	cases := map[serverpb.ServerErrorCode]error{
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED:                ErrUnauthenticated,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_PERMISSION_DENIED:              ErrPermissionDenied,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT:               ErrInvalidArgument,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND:                      ErrNotFound,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_TOO_MANY_REQUESTS:              ErrTooManyRequests,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_NOT_CONFIGURED:        ErrProviderNotConfigured,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_UNAVAILABLE:           ErrProviderUnavailable,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_RATE_LIMITED:          ErrProviderRateLimited,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_SESSION_INVALID:          ErrLoginSessionInvalid,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_REFRESH_TOKEN_INVALID:          ErrRefreshTokenInvalid,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_STORAGE_UNAVAILABLE:       ErrFileStorageUnavailable,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TOO_LARGE:                 ErrFileTooLarge,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_UPLOAD_LIMIT_EXCEEDED:     ErrFileUploadLimitExceeded,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_UPLOAD_NOT_FOUND:          ErrFileUploadNotFound,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OFFSET_INVALID:            ErrFileOffsetInvalid,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_APPEND_CONFLICT:           ErrFileAppendConflict,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TRANSPORT_UNSUPPORTED:     ErrFileTransportUnsupported,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_INVALID:            ErrFileObjectInvalid,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_NOT_FOUND:          ErrFileObjectNotFound,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_COMPUTER_NOT_FOUND:             ErrComputerNotFound,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_COMPUTER_NOT_OWNED:             ErrComputerNotOwned,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_PAIRING_NOT_FOUND:              ErrPairingNotFound,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_PAIRING_REQUIRED:               ErrPairingRequired,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID:       ErrLoginCredentialInvalid,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_OTHER_ACCOUNT: ErrLoginCredentialOtherAccount,
		serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_CATALOG_UNAVAILABLE:   ErrProviderCatalogUnavailable,
	}
	defined := 0
	for value := range serverpb.ServerErrorCode_name {
		if serverpb.ServerErrorCode(value) != serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNSPECIFIED {
			defined++
		}
	}
	if len(cases) != defined {
		t.Fatalf("sentinels = %d, want %d business codes", len(cases), defined)
	}
	for code, sentinel := range cases {
		got, ok := CodeOf(sentinel)
		if !ok || got != code {
			t.Fatalf("sentinel for %v carries %v, %v", code, got, ok)
		}
	}
}
