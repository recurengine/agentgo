package connectx

import (
	"context"
	"log/slog"
	"time"

	"connectrpc.com/connect/v2"

	"server/pkg/apperr"
	"server/pkg/md"
)

// LogInterceptor 为每个 RPC 输出一条结构化请求日志，包含 procedure、耗时、状态码、
// 已认证身份、脱敏后的请求头以及请求/响应。请求头全部记录，凭据类头整条省略。
// 应装配在拦截器链最外层：鉴权失败等短路请求也会记录。
func LogInterceptor(next connect.ServerFunc) connect.ServerFunc {
	return func(ctx context.Context, spec connect.Spec, stream connect.ServerStream) error {
		started := time.Now()
		ctx = md.InitContext(ctx)
		logging := &loggingStream{ServerStream: stream}
		err := next(ctx, spec, logging)

		attrs := []any{
			"procedure", spec.Procedure,
			"duration_ms", time.Since(started).Milliseconds(),
			"code", codeName(err),
		}
		if info, ok := connect.CallInfoForServerContext(ctx); ok {
			if info.Protocol != "" {
				attrs = append(attrs, "protocol", info.Protocol)
			}
			if info.PeerAddr != "" {
				attrs = append(attrs, "peer", info.PeerAddr)
			}
			if headers := logRequestHeaders(info.RequestHeader()); len(headers) > 0 {
				attrs = append(attrs, "headers", headers)
			}
		}
		if session := md.GetSession(ctx); session != nil {
			attrs = append(attrs, "user_id", session.UserID)
			if session.Kind != "" {
				attrs = append(attrs, "session_kind", session.Kind)
			}
		}
		if err != nil {
			attrs = append(attrs, "error", err.Error())
			if businessCode, ok := apperr.CodeOf(err); ok {
				attrs = append(attrs, "business_code", int32(businessCode))
			}
		}
		attrs = append(attrs, "request", logging.request, "reply", logging.reply)
		slog.InfoContext(ctx, "rpc request", attrs...)
		return err
	}
}

// codeName 返回日志中的状态码：成功记为 ok。
func codeName(err error) string {
	if err == nil {
		return "ok"
	}
	return connect.CodeOf(err).String()
}

// loggingStream 在消息经过时立即转成脱敏结构，避免日志拦截器持有大消息指针。
type loggingStream struct {
	connect.ServerStream
	request any
	reply   any
}

func (s *loggingStream) Receive(message any) error {
	if err := s.ServerStream.Receive(message); err != nil {
		return err
	}
	s.request = logPayload(message)
	return nil
}

func (s *loggingStream) Send(message any) error {
	if err := s.ServerStream.Send(message); err != nil {
		return err
	}
	s.reply = logPayload(message)
	return nil
}
