package apperr

import serverpb "server/pkg/gen/server"

// 业务错误 sentinel。业务层 MUST 返回这些值，不在调用点构造错误；新增业务码时
// 在此补充对应 sentinel，并在 pkg/i18n 补齐 error.{五位业务码} 的 zh-CN/en 文案。
var (
	// 11xxx：通用与鉴权。
	ErrUnauthenticated       = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED)
	ErrPermissionDenied      = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_PERMISSION_DENIED)
	ErrInvalidArgument       = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT)
	ErrNotFound              = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_NOT_FOUND)
	ErrProviderNotConfigured = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_NOT_CONFIGURED)
	ErrProviderUnavailable   = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_UNAVAILABLE)
	ErrProviderRateLimited   = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_RATE_LIMITED)
	ErrLoginSessionInvalid   = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_SESSION_INVALID)
	ErrRefreshTokenInvalid   = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_REFRESH_TOKEN_INVALID)
	ErrTooManyRequests       = newResourceExhaustedStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_TOO_MANY_REQUESTS)
)

var (
	// 12xxx：文件对象存储。
	ErrFileStorageUnavailable   = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_STORAGE_UNAVAILABLE)
	ErrFileTooLarge             = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TOO_LARGE)
	ErrFileUploadLimitExceeded  = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_UPLOAD_LIMIT_EXCEEDED)
	ErrFileUploadNotFound       = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_UPLOAD_NOT_FOUND)
	ErrFileOffsetInvalid        = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OFFSET_INVALID)
	ErrFileAppendConflict       = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_APPEND_CONFLICT)
	ErrFileTransportUnsupported = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_TRANSPORT_UNSUPPORTED)
	ErrFileObjectInvalid        = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_INVALID)
	ErrFileObjectNotFound       = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_FILE_OBJECT_NOT_FOUND)
)

var (
	// 13xxx：移动接入与配对。
	ErrComputerNotFound            = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_COMPUTER_NOT_FOUND)
	ErrComputerNotOwned            = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_COMPUTER_NOT_OWNED)
	ErrPairingNotFound             = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_PAIRING_NOT_FOUND)
	ErrPairingRequired             = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_PAIRING_REQUIRED)
	ErrLoginCredentialInvalid      = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID)
	ErrLoginCredentialOtherAccount = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_LOGIN_CREDENTIAL_OTHER_ACCOUNT)
)

var (
	// 15xxx：供应商目录。
	ErrProviderCatalogUnavailable = newStatus(serverpb.ServerErrorCode_SERVER_ERROR_CODE_PROVIDER_CATALOG_UNAVAILABLE)
)
