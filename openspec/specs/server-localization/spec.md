# Spec Delta

## Purpose

定义 Go 服务端按 `Accept-Language` 协商请求语言、本地化业务错误文本以及维护多语言文案完整性的外部可见行为；支持 zh-CN 与 en，缺失或无法识别时回退 en。

## Requirements

### Requirement: 请求语言协商

服务端 MUST 按 `Accept-Language` 请求头在简体中文（zh-CN）与 English（en）之间协商请求语言。缺失、无法解析、通配或不支持的语言 MUST 回退到默认语言 en。语言协商 MUST NOT 改变业务错误码、Connect 状态码或错误分类。

#### Scenario: [server-localization/accept-language-match] 按请求头协商语言

- **WHEN** 客户端以 `Accept-Language: zh-CN,zh;q=0.9,en;q=0.8` 调用任一服务端 RPC
- **THEN** 该请求的用户可见文本使用简体中文

#### Scenario: [server-localization/language-fallback] 无法识别时回退英文

- **WHEN** 请求缺失 `Accept-Language`，或头部为空、为通配 `*`、语法无效、或只包含不支持的语言
- **THEN** 该请求的用户可见文本使用 English

### Requirement: 业务错误文本按请求语言返回

服务端业务错误 MUST 保持五位业务码与 `server.ServerErrorDetail{code, message}` 结构不变；status message 与 `ServerErrorDetail.message` MUST 使用协商后的请求语言。非业务错误 MUST 仍以 internal 返回且 MUST NOT 携带业务 detail，其消息 MUST 同样按请求语言返回。同一错误码在不同语言下 MUST 表达相同的业务语义。

#### Scenario: [server-localization/error-message-localized] 错误消息随请求语言变化

- **WHEN** 客户端以 `Accept-Language: zh-CN` 调用服务端并收到业务错误
- **THEN** status message 与 `ServerErrorDetail.message` 为简体中文，`ServerErrorDetail.code` 与 Connect 状态码仍为原五位业务码

#### Scenario: [server-localization/error-message-default] 默认英文

- **WHEN** 客户端未发送 `Accept-Language` 或协商失败并收到业务错误
- **THEN** status message 与 `ServerErrorDetail.message` 为 English，业务码不变

#### Scenario: [server-localization/non-business-localized] 非业务错误不带 detail

- **WHEN** 服务端 handler 返回非业务错误且请求语言为 zh-CN
- **THEN** Connect 状态码为 internal，消息为简体中文，且错误不包含业务 detail

### Requirement: 服务端文案完整性

服务端维护的每个文案键 MUST 在所有支持语言（zh-CN、en）中存在且非空；两种语言的键集合 MUST 完全一致；每个已定义的业务错误码 MUST 映射到某个文案键。

#### Scenario: [server-localization/catalog-complete] 文案表完整

- **WHEN** 构建或测试检查服务端文案表与业务错误码映射
- **THEN** zh-CN 与 en 的键集合一致且无空值，除 `SERVER_ERROR_CODE_UNSPECIFIED` 外的每个业务码都有关联文案
