# server-request-logging Specification

## Purpose
定义 Go 服务端 Connect RPC 请求日志的结构化摘要与敏感信息脱敏要求，使请求可观测且不泄漏凭据。

## Requirements

### Requirement: RPC 请求日志

服务端 MUST 为每个 Connect RPC 输出一条结构化日志，至少包含 procedure、耗时、状态码、协议与远端的可用信息；已认证请求 MUST 包含用户 ID 与会话类型。业务错误 MUST 额外记录 `business_code`（五位业务错误码）。鉴权失败、参数错误等短路请求 MUST 同样记录。日志级别 MUST 使用 info，并受既有日志级别配置控制。

#### Scenario: [server-request-logging/rpc-summary] 成功 RPC 记录摘要

- **WHEN** 客户端携带有效凭证调用任一 Connect RPC 并成功返回
- **THEN** 服务端输出一条结构化日志，包含 procedure、duration、code=ok、脱敏后的请求与响应，以及用户 ID 与会话类型

#### Scenario: [server-request-logging/auth-failure] 鉴权失败同样记录

- **WHEN** 客户端未携带令牌或携带无效令牌调用受保护 RPC
- **THEN** 服务端输出该请求的日志，code 为 `code_11001` 且 business_code 为 11001，且不包含任何用户数据

### Requirement: 请求日志脱敏

请求日志 MUST NOT 包含 Authorization 头、access token、refresh token、登录会话 ID、device code、user code、一次性登录凭证、预签名上传/下载 URL 或邮箱。文件分块 `bytes` 字段 MUST 只记录字节长度，MUST NOT 记录内容。日志 MUST NOT 打印未经脱敏的 proto 消息。

#### Scenario: [server-request-logging/redaction] 敏感字段不落日志

- **WHEN** 请求或响应包含令牌、登录会话 ID、device/user code、一次性凭证、预签名 URL 或邮箱
- **THEN** 日志中对应字段为脱敏占位，原始值不出现

#### Scenario: [server-request-logging/bytes-length] 文件分块只记录长度

- **WHEN** 客户端调用文件分块追加上传或分块读取
- **THEN** 日志只含该分块的字节长度，不含密文内容

### Requirement: 请求头日志

服务端 MUST 在每个 Connect RPC 的请求日志中记录全部非敏感请求头的名称与值：头名统一小写，多值头保留全部值，单值长度与值的数量 MUST 按日志上限截断。凭据类请求头 MUST NOT 出现在日志中，包括其名称；敏感范围至少覆盖 Authorization、Proxy-Authorization、Cookie、Set-Cookie、API key，以及名称含 token、secret、credential、password 或 session 的头。

#### Scenario: [server-request-logging/request-headers] 非敏感请求头全部记录

- **WHEN** 任一 RPC 请求携带多个非敏感请求头，其中包含单值头与多值头
- **THEN** 日志的 headers 字段逐项记录这些小写头名与值，多值头保留全部值

#### Scenario: [server-request-logging/sensitive-headers-omitted] 敏感请求头完全不记录

- **WHEN** RPC 请求携带 Authorization、Cookie、X-Api-Key 等敏感请求头
- **THEN** 日志中不出现这些请求头的名称与值，其余非敏感请求头仍被记录

### Requirement: 客户端元数据请求头

移动端与 Daemon 调用任一服务端 RPC（含登录、刷新、登出）时 MUST 携带 x-client、x-version、x-os、x-os-version 请求头，值分别为客户端标识（mobile/daemon）、客户端版本、操作系统与操作系统版本。服务端 MUST NOT 将这些请求头用于鉴权或业务判断，仅用于请求日志观测。

#### Scenario: [server-request-logging/client-metadata] 客户端上报元数据

- **WHEN** 移动端或 Daemon 调用任一服务端 RPC
- **THEN** 服务端请求日志的 headers 含 x-client、x-version、x-os、x-os-version，值为该客户端真实的客户端版本、操作系统与操作系统版本
