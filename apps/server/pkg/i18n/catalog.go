package i18n

// message 保存同一文案键的全部语言文本。新增语言时在此增加字段，缺失任一
// 语言由目录完整性测试发现；同一 key 的多语言定义始终放在一起。
type message struct {
	en   string
	zhCN string
}

// messages 是服务端文案目录。业务错误键为 error.{五位业务码}，与
// proto/server/error.proto 的 ServerErrorCode 一一对应；en 文案保持既有服务端
// 错误消息不变。
var messages = map[Key]message{
	KeyErrorInternal: {en: "internal error", zhCN: "服务器内部错误"},

	// 11xxx：通用与鉴权。
	ErrorKey(11001): {en: "unauthenticated", zhCN: "未认证或会话已失效"},                        // SERVER_ERROR_CODE_UNAUTHENTICATED
	ErrorKey(11002): {en: "permission denied", zhCN: "没有权限执行该操作"},                      // SERVER_ERROR_CODE_PERMISSION_DENIED
	ErrorKey(11003): {en: "invalid argument", zhCN: "请求参数无效"},                          // SERVER_ERROR_CODE_INVALID_ARGUMENT
	ErrorKey(11004): {en: "not found", zhCN: "资源不存在"},                                  // SERVER_ERROR_CODE_NOT_FOUND
	ErrorKey(11005): {en: "too many requests", zhCN: "请求过于频繁，请稍后重试"},                   // SERVER_ERROR_CODE_TOO_MANY_REQUESTS
	ErrorKey(11101): {en: "login provider is not configured", zhCN: "登录提供方未配置"},        // SERVER_ERROR_CODE_PROVIDER_NOT_CONFIGURED
	ErrorKey(11102): {en: "login provider is unavailable", zhCN: "登录提供方暂不可用"},          // SERVER_ERROR_CODE_PROVIDER_UNAVAILABLE
	ErrorKey(11103): {en: "login provider is rate limited", zhCN: "登录提供方请求过于频繁，请稍后重试"}, // SERVER_ERROR_CODE_PROVIDER_RATE_LIMITED
	ErrorKey(11104): {en: "login session is invalid", zhCN: "登录会话无效或已过期"},              // SERVER_ERROR_CODE_LOGIN_SESSION_INVALID
	ErrorKey(11105): {en: "refresh token is invalid", zhCN: "登录状态已失效，请重新登录"},           // SERVER_ERROR_CODE_REFRESH_TOKEN_INVALID

	// 12xxx：文件对象存储。
	ErrorKey(12001): {en: "file storage is unavailable", zhCN: "文件存储服务不可用"},                    // SERVER_ERROR_CODE_FILE_STORAGE_UNAVAILABLE
	ErrorKey(12002): {en: "file is too large", zhCN: "文件超过大小限制"},                               // SERVER_ERROR_CODE_FILE_TOO_LARGE
	ErrorKey(12003): {en: "staged upload limit exceeded", zhCN: "暂存上传数量或容量已达上限"},               // SERVER_ERROR_CODE_FILE_UPLOAD_LIMIT_EXCEEDED
	ErrorKey(12004): {en: "upload session not found", zhCN: "上传会话不存在"},                         // SERVER_ERROR_CODE_FILE_UPLOAD_NOT_FOUND
	ErrorKey(12005): {en: "file offset is invalid", zhCN: "文件偏移量无效"},                           // SERVER_ERROR_CODE_FILE_OFFSET_INVALID
	ErrorKey(12006): {en: "appended data conflicts with received bytes", zhCN: "上传数据与已接收内容冲突"}, // SERVER_ERROR_CODE_FILE_APPEND_CONFLICT
	ErrorKey(12007): {en: "file transport mode is not supported", zhCN: "当前文件存储模式不支持该操作"},      // SERVER_ERROR_CODE_FILE_TRANSPORT_UNSUPPORTED
	ErrorKey(12008): {en: "file object is invalid", zhCN: "文件对象校验失败"},                          // SERVER_ERROR_CODE_FILE_OBJECT_INVALID
	ErrorKey(12009): {en: "file object not found", zhCN: "文件对象不存在"},                            // SERVER_ERROR_CODE_FILE_OBJECT_NOT_FOUND

	// 13xxx：移动接入与配对。
	ErrorKey(13001): {en: "computer not found", zhCN: "电脑不存在"},                               // SERVER_ERROR_CODE_COMPUTER_NOT_FOUND
	ErrorKey(13002): {en: "computer belongs to another account", zhCN: "电脑不属于当前账号"},          // SERVER_ERROR_CODE_COMPUTER_NOT_OWNED
	ErrorKey(13003): {en: "pairing not found", zhCN: "配对不存在"},                                // SERVER_ERROR_CODE_PAIRING_NOT_FOUND
	ErrorKey(13004): {en: "device pairing is required", zhCN: "设备尚未配对"},                      // SERVER_ERROR_CODE_PAIRING_REQUIRED
	ErrorKey(13005): {en: "login credential is invalid or expired", zhCN: "登录凭证无效或已过期"},      // SERVER_ERROR_CODE_LOGIN_CREDENTIAL_INVALID
	ErrorKey(13006): {en: "login credential belongs to another account", zhCN: "登录凭证属于其他账号"}, // SERVER_ERROR_CODE_LOGIN_CREDENTIAL_OTHER_ACCOUNT

	// 15xxx：供应商目录。
	ErrorKey(15001): {en: "provider catalog is unavailable", zhCN: "供应商目录不可用"}, // SERVER_ERROR_CODE_PROVIDER_CATALOG_UNAVAILABLE
}
