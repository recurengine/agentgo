package connectx

import (
	"context"

	"connectrpc.com/connect/v2"

	"server/pkg/i18n"
)

// LocaleInterceptor 按 Accept-Language 协商请求语言并写入 context。
// 必须装配在 ErrorInterceptor 外层：Connect 的拦截器按参数顺序由外向内，
// ErrorInterceptor 需要在 handler 返回后读到协商结果。
func LocaleInterceptor(next connect.ServerFunc) connect.ServerFunc {
	return func(ctx context.Context, spec connect.Spec, stream connect.ServerStream) error {
		acceptLanguage := ""
		if info, ok := connect.CallInfoForServerContext(ctx); ok {
			acceptLanguage = info.RequestHeader().Get("Accept-Language")
		}
		return next(i18n.WithLocale(ctx, i18n.Negotiate(acceptLanguage)), spec, stream)
	}
}
