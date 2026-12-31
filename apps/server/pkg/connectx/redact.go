package connectx

import (
	"encoding/json"
	"fmt"
	"strings"

	"connectrpc.com/connect/v2"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
)

const (
	// redactedPlaceholder 是敏感字段在日志中的占位。
	redactedPlaceholder = "[redacted]"
	// maxLogDepth 限制嵌套消息的递归深度。
	maxLogDepth = 8
	// maxLogListItems 限制 repeated 字段写进日志的条数。
	maxLogListItems = 20
	// maxLogStringRunes 限制单个字符串字段写进日志的长度。
	maxLogStringRunes = 256
	// maxLogPayloadBytes 限制单条请求/响应写进日志的总字节数，超出时只记录类型与大小。
	maxLogPayloadBytes = 8 << 10
)

// sensitiveLogFields 是禁止写入日志的 proto 字段名。
// 新增携带凭据、登录会话 ID 或用户隐私的字段时必须同步登记。
var sensitiveLogFields = map[string]bool{
	"access_token":     true,
	"refresh_token":    true,
	"credential":       true,
	"login_session_id": true,
	"device_code":      true,
	"user_code":        true,
	"password":         true,
	"secret":           true,
	"api_key":          true,
	"upload_url":       true,
	"download_url":     true,
	"email":            true,
}

// logPayload 把 proto 消息转成可安全写入日志的 JSON；非 proto 或空消息返回 nil。
// 脱敏后超过 maxLogPayloadBytes 的消息只记录类型与大小，避免大响应写入日志。
func logPayload(value any) any {
	message, ok := value.(proto.Message)
	if !ok || message == nil {
		return nil
	}
	reflected := message.ProtoReflect()
	if !reflected.IsValid() {
		return nil
	}
	encoded, err := json.Marshal(redactMessage(reflected, 0))
	if err != nil {
		return nil
	}
	if size := len(encoded); size > maxLogPayloadBytes {
		encoded, err = json.Marshal(map[string]any{
			"message":   string(reflected.Descriptor().FullName()),
			"bytes":     size,
			"truncated": true,
		})
		if err != nil {
			return nil
		}
	}
	return json.RawMessage(encoded)
}

func redactMessage(message protoreflect.Message, depth int) any {
	if depth > maxLogDepth {
		return "<max depth>"
	}
	fields := message.Descriptor().Fields()
	out := make(map[string]any, fields.Len())
	message.Range(func(field protoreflect.FieldDescriptor, value protoreflect.Value) bool {
		name := string(field.Name())
		if sensitiveLogFields[name] {
			out[name] = redactedPlaceholder
			return true
		}
		out[name] = redactValue(field, value, depth)
		return true
	})
	return out
}

func redactValue(field protoreflect.FieldDescriptor, value protoreflect.Value, depth int) any {
	switch {
	case field.IsList():
		return redactList(field, value.List(), depth)
	case field.IsMap():
		return redactMap(field, value.Map(), depth)
	default:
		return redactScalar(field, value, depth)
	}
}

func redactList(field protoreflect.FieldDescriptor, list protoreflect.List, depth int) any {
	count := list.Len()
	limit := min(count, maxLogListItems)
	out := make([]any, 0, limit+1)
	for index := range limit {
		out = append(out, redactScalar(field, list.Get(index), depth))
	}
	if count > limit {
		out = append(out, fmt.Sprintf("… %d more", count-limit))
	}
	return out
}

func redactMap(field protoreflect.FieldDescriptor, values protoreflect.Map, depth int) any {
	out := make(map[string]any, values.Len())
	values.Range(func(key protoreflect.MapKey, value protoreflect.Value) bool {
		out[fmt.Sprint(key.Interface())] = redactScalar(field.MapValue(), value, depth)
		return true
	})
	return out
}

func redactScalar(field protoreflect.FieldDescriptor, value protoreflect.Value, depth int) any {
	switch field.Kind() {
	case protoreflect.BytesKind:
		return fmt.Sprintf("%d bytes", len(value.Bytes()))
	case protoreflect.MessageKind, protoreflect.GroupKind:
		if !value.Message().IsValid() {
			return nil
		}
		return redactMessage(value.Message(), depth+1)
	case protoreflect.EnumKind:
		enumValue := field.Enum().Values().ByNumber(value.Enum())
		if enumValue == nil {
			return int32(value.Enum())
		}
		return string(enumValue.Name())
	case protoreflect.StringKind:
		return truncateLogString(value.String())
	default:
		return value.Interface()
	}
}

func truncateLogString(value string) string {
	runes := []rune(value)
	if len(runes) <= maxLogStringRunes {
		return value
	}
	return string(runes[:maxLogStringRunes]) + "…"
}

// maxLogHeaderValues 限制单个请求头写进日志的值数量。
const maxLogHeaderValues = 20

// sensitiveLogHeaderNames 是禁止写入日志的请求头精确名称（小写）。
var sensitiveLogHeaderNames = map[string]bool{
	"authorization":       true,
	"proxy-authorization": true,
	"cookie":              true,
	"set-cookie":          true,
}

// sensitiveLogHeaderMarkers 是禁止写入日志的请求头名称子串（小写）。
// 新增携带凭据、令牌或会话标识的请求头时必须同步登记。
var sensitiveLogHeaderMarkers = []string{
	"token",
	"secret",
	"credential",
	"password",
	"api-key",
	"apikey",
	"session",
}

// logRequestHeaders 返回可安全写入日志的请求头：头名小写、多值保留，
// 敏感头整条省略（名称与值都不记录）。
func logRequestHeaders(header *connect.Header) map[string][]string {
	if header == nil || header.Len() == 0 {
		return nil
	}
	out := make(map[string][]string, header.Len())
	for name, values := range header.All() {
		key := strings.ToLower(name)
		if sensitiveLogHeader(key) {
			continue
		}
		out[key] = truncateLogHeaderValues(values)
	}
	return out
}

func sensitiveLogHeader(name string) bool {
	name = strings.ToLower(name)
	if sensitiveLogHeaderNames[name] {
		return true
	}
	for _, marker := range sensitiveLogHeaderMarkers {
		if strings.Contains(name, marker) {
			return true
		}
	}
	return false
}

func truncateLogHeaderValues(values []string) []string {
	limit := min(len(values), maxLogHeaderValues)
	out := make([]string, 0, limit+1)
	for _, value := range values[:limit] {
		out = append(out, truncateLogString(value))
	}
	if len(values) > limit {
		out = append(out, fmt.Sprintf("… %d more", len(values)-limit))
	}
	return out
}
