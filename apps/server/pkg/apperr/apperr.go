// Package apperr 统一定义服务端业务错误 sentinel，并提供显式语言文案、请求级
// 本地化与业务码识别辅助。业务层 MUST 返回本包定义的 sentinel，不在调用点构造错误。
package apperr

import (
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/protoadapt"

	serverpb "server/pkg/gen/server"
	"server/pkg/i18n"
)

// Message 返回业务码在 locale 下的文案；业务错误键由五位业务码自动生成，
// UNSPECIFIED 与未定义码回退通用 internal 文案。
func Message(locale i18n.Locale, code serverpb.ServerErrorCode) string {
	if code == serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNSPECIFIED {
		return i18n.Translate(locale, i18n.KeyErrorInternal, nil)
	}
	return i18n.Translate(locale, i18n.ErrorKey(int32(code)), nil)
}

// newStatus 构造带五位业务码的 gRPC status 错误：code 即业务码，并附带 ServerErrorDetail。
// message 使用默认语言（en）；请求级语言由 connectx.ErrorInterceptor 在边界重建。
// detail 必须始终存在：gRPC-Web 客户端只有在 grpc-status-details-bin 存在时
// 才会接受非标准状态码。构造函数不导出，业务层只能引用 errors.go 中的 sentinel。
func newStatus(code serverpb.ServerErrorCode) error {
	return newStatusWithCode(code, codes.Code(code))
}

// newResourceExhaustedStatus 返回标准 gRPC resource_exhausted 状态，同时保留业务码 detail。
func newResourceExhaustedStatus(code serverpb.ServerErrorCode) error {
	return newStatusWithCode(code, codes.ResourceExhausted)
}

func newStatusWithCode(code serverpb.ServerErrorCode, grpcCode codes.Code) error {
	if code == serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNSPECIFIED {
		return internalError()
	}
	message := Message(i18n.Default, code)
	st, err := status.New(grpcCode, message).
		WithDetails(&serverpb.ServerErrorDetail{Code: code, Message: message})
	if err != nil {
		return internalError()
	}
	return st.Err()
}

// Localize 返回按 locale 重建 message 与 ServerErrorDetail.message 的业务错误；
// 业务码与其余 details 保持不变。非业务错误返回 ok=false。
func Localize(err error, locale i18n.Locale) (error, bool) {
	st, ok := status.FromError(err)
	if !ok || st.Code() == codes.OK {
		return err, false
	}
	var business *serverpb.ServerErrorDetail
	var others []protoadapt.MessageV1
	for _, detail := range st.Details() {
		if typed, ok := detail.(*serverpb.ServerErrorDetail); ok {
			if business == nil {
				business = typed
			}
			continue
		}
		if message, ok := detail.(protoadapt.MessageV1); ok {
			others = append(others, message)
		}
	}
	if business == nil {
		return err, false
	}
	message := Message(locale, business.GetCode())
	details := make([]protoadapt.MessageV1, 0, len(others)+1)
	details = append(details, &serverpb.ServerErrorDetail{Code: business.GetCode(), Message: message})
	details = append(details, others...)
	localized, buildErr := status.New(st.Code(), message).WithDetails(details...)
	if buildErr != nil {
		return err, false
	}
	return localized.Err(), true
}

// CodeOf 返回错误链上的五位业务码（从 ServerErrorDetail 读取）。
func CodeOf(err error) (serverpb.ServerErrorCode, bool) {
	st, ok := status.FromError(err)
	if !ok {
		return serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNSPECIFIED, false
	}
	for _, detail := range st.Details() {
		if business, ok := detail.(*serverpb.ServerErrorDetail); ok {
			return business.GetCode(), true
		}
	}
	return serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNSPECIFIED, false
}

// Is 判断错误链上的业务码是否匹配。
func Is(err error, code serverpb.ServerErrorCode) bool {
	got, ok := CodeOf(err)
	return ok && got == code
}

func internalError() error {
	return status.Error(codes.Internal, i18n.Translate(i18n.Default, i18n.KeyErrorInternal, nil))
}
