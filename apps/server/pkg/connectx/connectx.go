package connectx

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"server/pkg/apperr"
	"server/pkg/i18n"
)

// ErrorInterceptor 把 handler 或拦截器返回的错误转换为 Connect 错误，
// 并按请求语言（由 LocaleInterceptor 写入 context）本地化业务错误文案。
func ErrorInterceptor(next connect.ServerFunc) connect.ServerFunc {
	return func(ctx context.Context, spec connect.Spec, stream connect.ServerStream) error {
		if err := next(ctx, spec, stream); err != nil {
			return ToErrorForLocale(err, i18n.FromContext(ctx))
		}
		return nil
	}
}

// ToError 把错误转换为默认语言（en）的 Connect 错误。
func ToError(err error) error {
	return ToErrorForLocale(err, i18n.Default)
}

// ToErrorForLocale 把错误转换为 Connect 错误：业务错误保留 code、message 与
// details，并把 message 本地化到 locale；非业务错误（含无业务 detail 的 status
// 错误）收敛为 internal，消息本地化且不携带 detail。已是 Connect 错误的原样返回。
func ToErrorForLocale(err error, locale i18n.Locale) error {
	if err == nil {
		return nil
	}
	original := err
	var connectErr *connect.Error
	if errors.As(err, &connectErr) {
		return err
	}
	localized, ok := apperr.Localize(err, locale)
	if !ok {
		return internalError(locale).WithCause(original)
	}
	st, ok := status.FromError(localized)
	if !ok || st.Code() == codes.OK {
		return internalError(locale).WithCause(original)
	}
	out := connect.NewError(connect.Code(st.Code()), st.Message())
	for _, detail := range st.Proto().GetDetails() {
		out = out.WithDetail(&connect.ErrorDetail{
			Type:  typeNameFromURL(detail.GetTypeUrl()),
			Value: detail.GetValue(),
		})
	}
	return out.WithCause(original)
}

func internalError(locale i18n.Locale) *connect.Error {
	return connect.NewError(connect.CodeInternal, i18n.Translate(locale, i18n.KeyErrorInternal, nil))
}

func typeNameFromURL(url string) string {
	if index := strings.LastIndexByte(url, '/'); index >= 0 {
		return url[index+1:]
	}
	return url
}
