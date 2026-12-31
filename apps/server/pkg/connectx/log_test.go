package connectx

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connectinprocess"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"

	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
	"server/pkg/md"
)

type recordHandler struct {
	mu      sync.Mutex
	records []slog.Record
}

func (h *recordHandler) Enabled(context.Context, slog.Level) bool { return true }

func (h *recordHandler) Handle(_ context.Context, record slog.Record) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.records = append(h.records, record.Clone())
	return nil
}

func (h *recordHandler) WithAttrs([]slog.Attr) slog.Handler { return h }
func (h *recordHandler) WithGroup(string) slog.Handler      { return h }

func captureLogs(t *testing.T) *recordHandler {
	t.Helper()
	handler := new(recordHandler)
	previous := slog.Default()
	slog.SetDefault(slog.New(handler))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return handler
}

func singleRecord(t *testing.T, handler *recordHandler) slog.Record {
	t.Helper()
	handler.mu.Lock()
	defer handler.mu.Unlock()
	if len(handler.records) != 1 {
		t.Fatalf("log records = %d, want 1", len(handler.records))
	}
	return handler.records[0]
}

func recordAttr(t *testing.T, record slog.Record, key string) any {
	t.Helper()
	var value any
	found := false
	record.Attrs(func(attr slog.Attr) bool {
		if attr.Key == key {
			value = attr.Value.Any()
			found = true
			return false
		}
		return true
	})
	if !found {
		t.Fatalf("log missing attr %q", key)
	}
	return value
}

func decodePayload(t *testing.T, value any) map[string]any {
	t.Helper()
	raw, ok := value.(json.RawMessage)
	if !ok {
		t.Fatalf("payload type = %T, want json.RawMessage", value)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	return decoded
}

func attrsText(record slog.Record) string {
	var builder strings.Builder
	record.Attrs(func(attr slog.Attr) bool {
		fmt.Fprintf(&builder, "%s=%v;", attr.Key, attr.Value.Any())
		return true
	})
	return builder.String()
}

type fakeStream struct {
	request proto.Message
	sent    []proto.Message
}

func (s *fakeStream) Receive(message any) error {
	target, ok := message.(proto.Message)
	if !ok || s.request == nil {
		return io.EOF
	}
	proto.Merge(target, s.request)
	return nil
}

func (s *fakeStream) SendHeaders() error { return nil }

func (s *fakeStream) Send(message any) error {
	if reply, ok := message.(proto.Message); ok {
		s.sent = append(s.sent, reply)
	}
	return nil
}

func TestLogInterceptorRecordsRedactedSummary(t *testing.T) {
	logs := captureLogs(t)
	stream := &fakeStream{request: &serverpb.LoginRequest{
		Provider: serverpb.LoginProvider_LOGIN_PROVIDER_GITHUB,
	}}
	const (
		loginSessionID = "login-session-SENSITIVE"
		userCode       = "USER-CODE-SENSITIVE"
	)
	next := func(ctx context.Context, _ connect.Spec, stream connect.ServerStream) error {
		md.WithSession(ctx, &md.SessionInfo{UserID: 7, SessionID: "sid", Kind: "daemon"})
		request := new(serverpb.LoginRequest)
		if err := stream.Receive(request); err != nil {
			return err
		}
		return stream.Send(&serverpb.LoginReply{
			LoginSessionId:  loginSessionID,
			UserCode:        userCode,
			VerificationUri: "https://github.com/login/device",
			ExpiresAt:       123,
			IntervalSeconds: 5,
		})
	}

	procedure := "/server.AuthService/Login"
	if err := LogInterceptor(next)(
		context.Background(), connect.Spec{Procedure: procedure}, stream,
	); err != nil {
		t.Fatal(err)
	}

	record := singleRecord(t, logs)
	if record.Message != "rpc request" {
		t.Fatalf("log message = %q", record.Message)
	}
	if got := recordAttr(t, record, "procedure"); got != procedure {
		t.Fatalf("procedure = %v", got)
	}
	if got := recordAttr(t, record, "code"); got != "ok" {
		t.Fatalf("code = %v", got)
	}
	if _, ok := recordAttr(t, record, "duration_ms").(int64); !ok {
		t.Fatalf("duration_ms = %v", recordAttr(t, record, "duration_ms"))
	}
	if got := recordAttr(t, record, "user_id"); got != uint64(7) {
		t.Fatalf("user_id = %v", got)
	}
	if got := recordAttr(t, record, "session_kind"); got != "daemon" {
		t.Fatalf("session_kind = %v", got)
	}

	request := decodePayload(t, recordAttr(t, record, "request"))
	if request["provider"] != "LOGIN_PROVIDER_GITHUB" {
		t.Fatalf("request = %#v", request)
	}
	reply := decodePayload(t, recordAttr(t, record, "reply"))
	if reply["login_session_id"] != redactedPlaceholder || reply["user_code"] != redactedPlaceholder {
		t.Fatalf("sensitive reply fields must be redacted: %#v", reply)
	}
	if reply["verification_uri"] != "https://github.com/login/device" {
		t.Fatalf("safe reply fields must be kept: %#v", reply)
	}

	text := attrsText(record)
	for _, secret := range []string{loginSessionID, userCode, "authorization", "Authorization"} {
		if strings.Contains(text, secret) {
			t.Fatalf("log leaked %q: %s", secret, text)
		}
	}
}

func TestLogInterceptorLogsAuthFailure(t *testing.T) {
	logs := captureLogs(t)
	next := func(context.Context, connect.Spec, connect.ServerStream) error {
		return ToError(apperr.ErrUnauthenticated)
	}

	err := LogInterceptor(next)(
		context.Background(), connect.Spec{Procedure: "/server.AuthService/GetUser"}, &fakeStream{},
	)
	if connect.CodeOf(err) != connect.Code(serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("error = %v, want business code", err)
	}

	record := singleRecord(t, logs)
	if got := recordAttr(t, record, "code"); got != "code_11001" {
		t.Fatalf("code = %v", got)
	}
	if got := recordAttr(t, record, "business_code"); got != int64(serverpb.ServerErrorCode_SERVER_ERROR_CODE_UNAUTHENTICATED) {
		t.Fatalf("business_code = %v", got)
	}
	if got := recordAttr(t, record, "request"); got != nil {
		t.Fatalf("request = %v, want nil", got)
	}
	if got := recordAttr(t, record, "reply"); got != nil {
		t.Fatalf("reply = %v, want nil", got)
	}
	if _, ok := recordAttr(t, record, "error").(string); !ok {
		t.Fatal("auth failure must record error message")
	}
}

func TestLogInterceptorRecordsByteLengths(t *testing.T) {
	logs := captureLogs(t)
	data := []byte("ciphertext-SENSITIVE")
	stream := &fakeStream{request: &serverpb.AppendFileUploadRequest{
		UploadId: "upload-1",
		Offset:   0,
		Data:     data,
	}}
	next := func(_ context.Context, _ connect.Spec, stream connect.ServerStream) error {
		request := new(serverpb.AppendFileUploadRequest)
		if err := stream.Receive(request); err != nil {
			return err
		}
		return stream.Send(&serverpb.ReadFileChunkReply{
			Data:      data,
			TotalSize: int64(len(data)),
		})
	}

	if err := LogInterceptor(next)(
		context.Background(), connect.Spec{Procedure: "/server.FileService/AppendFileUpload"}, stream,
	); err != nil {
		t.Fatal(err)
	}

	record := singleRecord(t, logs)
	wantLength := fmt.Sprintf("%d bytes", len(data))
	request := decodePayload(t, recordAttr(t, record, "request"))
	if request["data"] != wantLength {
		t.Fatalf("request data = %#v, want %q", request["data"], wantLength)
	}
	reply := decodePayload(t, recordAttr(t, record, "reply"))
	if reply["data"] != wantLength {
		t.Fatalf("reply data = %#v, want %q", reply["data"], wantLength)
	}
	if text := attrsText(record); strings.Contains(text, string(data)) {
		t.Fatalf("log leaked file bytes: %s", text)
	}
}

func TestLogPayloadRedactsSensitiveFields(t *testing.T) {
	const sensitive = "SENSITIVE-VALUE"
	cases := []struct {
		name    string
		message proto.Message
		want    string
	}{
		{"login session id", &serverpb.LoginReply{LoginSessionId: sensitive}, redactedPlaceholder},
		{"user code", &serverpb.LoginReply{UserCode: sensitive}, redactedPlaceholder},
		{"session tokens", &serverpb.SessionTokens{AccessToken: sensitive, RefreshToken: sensitive}, redactedPlaceholder},
		{"logout refresh token", &serverpb.LogoutRequest{RefreshToken: sensitive}, redactedPlaceholder},
		{"refresh token", &serverpb.RefreshRequest{RefreshToken: sensitive}, redactedPlaceholder},
		{"login credential", &serverpb.CreateLoginCredentialReply{Credential: sensitive}, redactedPlaceholder},
		{"redeem credential", &serverpb.RedeemLoginCredentialRequest{Credential: sensitive}, redactedPlaceholder},
		{"upload url", &serverpb.DirectUpload{UploadUrl: "https://signed/" + sensitive}, redactedPlaceholder},
		{"download url", &serverpb.DirectDownload{DownloadUrl: "https://signed/" + sensitive}, redactedPlaceholder},
		{"email", &serverpb.User{Email: sensitive}, redactedPlaceholder},
		{"upload bytes", &serverpb.AppendFileUploadRequest{Data: []byte(sensitive)}, "15 bytes"},
		{"download bytes", &serverpb.ReadFileChunkReply{Data: []byte(sensitive)}, "15 bytes"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			payload, ok := logPayload(testCase.message).(json.RawMessage)
			if !ok {
				t.Fatalf("payload type = %T", logPayload(testCase.message))
			}
			text := string(payload)
			if strings.Contains(text, sensitive) {
				t.Fatalf("payload leaked sensitive value: %s", text)
			}
			if !strings.Contains(text, testCase.want) {
				t.Fatalf("payload = %s, want %q", text, testCase.want)
			}
		})
	}
}

func TestRedactMessageTruncatesListsAndStrings(t *testing.T) {
	presets := make([]*serverpb.ProviderPreset, maxLogListItems+5)
	for index := range presets {
		presets[index] = &serverpb.ProviderPreset{
			PresetId: fmt.Sprintf("preset-%d", index),
			Name:     strings.Repeat("x", maxLogStringRunes+50),
		}
	}
	payload := logPayload(&serverpb.GetProviderPresetsReply{Version: "v1", Presets: presets})
	reply := decodePayload(t, payload)
	list, ok := reply["presets"].([]any)
	if !ok || len(list) != maxLogListItems+1 {
		t.Fatalf("presets = %#v, want %d items", reply["presets"], maxLogListItems+1)
	}
	if list[maxLogListItems] != "… 5 more" {
		t.Fatalf("truncation marker = %v", list[maxLogListItems])
	}
	first, ok := list[0].(map[string]any)
	if !ok {
		t.Fatalf("first preset = %#v", list[0])
	}
	name, ok := first["name"].(string)
	if !ok || len([]rune(name)) != maxLogStringRunes+1 {
		t.Fatalf("truncated name length = %d", len([]rune(name)))
	}
}

func TestLogPayloadTruncatesOversizedMessages(t *testing.T) {
	keywords := make([]string, maxLogListItems)
	for index := range keywords {
		keywords[index] = strings.Repeat("k", maxLogStringRunes)
	}
	presets := make([]*serverpb.ProviderPreset, maxLogListItems)
	for index := range presets {
		presets[index] = &serverpb.ProviderPreset{Keywords: keywords}
	}
	payload := decodePayload(t, logPayload(&serverpb.GetProviderPresetsReply{Presets: presets}))
	if payload["truncated"] != true {
		t.Fatalf("oversized payload must be truncated: %#v", payload)
	}
	if payload["message"] != "server.GetProviderPresetsReply" {
		t.Fatalf("message = %v", payload["message"])
	}
	if size, ok := payload["bytes"].(float64); !ok || int(size) <= maxLogPayloadBytes {
		t.Fatalf("bytes = %v", payload["bytes"])
	}
}

func TestLogInterceptorRecordsRequestHeaders(t *testing.T) {
	logs := captureLogs(t)
	const sensitive = "HEADER-SENSITIVE-VALUE"
	longValue := strings.Repeat("v", maxLogStringRunes+10)
	procedure := "/test.Test/Echo"
	spec := connect.Spec{Procedure: procedure, StreamType: connect.StreamTypeUnary}

	server := connect.NewServer(LogInterceptor)
	server.Register(connect.Method{
		Spec: spec,
		Handler: func(_ context.Context, _ connect.Spec, stream connect.ServerStream) error {
			if err := stream.Receive(new(emptypb.Empty)); err != nil {
				return err
			}
			return stream.Send(&emptypb.Empty{})
		},
	})

	ctx, info := connect.NewClientContext(context.Background())
	info.RequestHeader().Set("X-Client", "mobile")
	info.RequestHeader().Set("X-Version", "1.2.3")
	info.RequestHeader().Set("X-OS", "ios")
	info.RequestHeader().Set("X-OS-Version", "26.2")
	info.RequestHeader().Set("Accept", "application/json")
	info.RequestHeader().Add("X-Multi", "first")
	info.RequestHeader().Add("X-Multi", "second")
	info.RequestHeader().Set("X-Long", longValue)
	info.RequestHeader().Set("Authorization", "Bearer "+sensitive)
	info.RequestHeader().Set("Cookie", "session="+sensitive)
	info.RequestHeader().Set("X-Api-Key", sensitive)

	client := connect.NewClient(connectinprocess.New(server))
	if err := client.CallUnary(ctx, spec, &emptypb.Empty{}, &emptypb.Empty{}); err != nil {
		t.Fatal(err)
	}

	record := singleRecord(t, logs)
	headers, ok := recordAttr(t, record, "headers").(map[string][]string)
	if !ok {
		t.Fatalf("headers = %T, want map[string][]string", recordAttr(t, record, "headers"))
	}
	for name, want := range map[string][]string{
		"x-client":     {"mobile"},
		"x-version":    {"1.2.3"},
		"x-os":         {"ios"},
		"x-os-version": {"26.2"},
		"accept":       {"application/json"},
		"x-multi":      {"first", "second"},
	} {
		if got := headers[name]; !slices.Equal(got, want) {
			t.Fatalf("%s = %#v, want %#v", name, got, want)
		}
	}
	if got := headers["x-long"]; len(got) != 1 || len([]rune(got[0])) != maxLogStringRunes+1 {
		t.Fatalf("x-long = %#v, want truncated to %d runes plus marker", got, maxLogStringRunes)
	}
	for _, name := range []string{"authorization", "cookie", "x-api-key"} {
		if _, ok := headers[name]; ok {
			t.Fatalf("sensitive header %q must be omitted", name)
		}
	}
	text := strings.ToLower(attrsText(record))
	for _, leaked := range []string{"authorization", "cookie", "x-api-key", strings.ToLower(sensitive)} {
		if strings.Contains(text, leaked) {
			t.Fatalf("log leaked sensitive header %q: %s", leaked, text)
		}
	}
}
