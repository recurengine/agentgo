package i18n

import "strconv"

// Key 是文案目录的键，按命名空间组织。业务错误键由五位业务码自动生成，
// 其他服务端用户可见文本使用各自的命名空间。
type Key string

// KeyErrorInternal 是非业务错误的通用文案键；业务错误键由 ErrorKey 生成。
const KeyErrorInternal Key = "error.internal"

// ErrorKey 返回五位业务错误码对应的文案键，格式为 error.{code}。
func ErrorKey(code int32) Key {
	return Key("error." + strconv.FormatInt(int64(code), 10))
}
