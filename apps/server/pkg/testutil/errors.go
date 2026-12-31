package testutil

import (
	"errors"
	"testing"

	connectv1 "connectrpc.com/connect"

	serverpb "server/pkg/gen/server"
)

// ServerError 返回客户端收到的服务端业务错误详情。
func ServerError(t *testing.T, err error) *serverpb.ServerErrorDetail {
	t.Helper()
	var connectErr *connectv1.Error
	if !errors.As(err, &connectErr) {
		t.Fatalf("expected connect error, got %v", err)
	}
	for _, detail := range connectErr.Details() {
		if detail.Type() != "server.ServerErrorDetail" {
			continue
		}
		value, valueErr := detail.Value()
		if valueErr != nil {
			t.Fatalf("decode server error detail: %v", valueErr)
		}
		business, ok := value.(*serverpb.ServerErrorDetail)
		if !ok {
			t.Fatalf("unexpected detail type %T", value)
		}
		return business
	}
	var have []string
	for _, detail := range connectErr.Details() {
		have = append(have, detail.Type())
	}
	t.Fatalf("missing server error detail (have %v): %v", have, err)
	return nil
}
