# mobile-diagnostics Specification

## Purpose

定义移动端本地诊断日志的写入、脱敏与保留，以及通过邮件或系统分享导出日志的帮助与反馈行为。

## Requirements

### Requirement: 移动端本地诊断日志

移动端 MUST 将运行诊断信息写入本机应用文档目录下的日志文件，MUST 按天生成以日期命名的文件（`agentgo-YYYY-MM-DD.log`），单文件超过上限时继续分片且分片名仍包含日期；MUST 限制保留天数与文件数量，避免无限增长。每行 MUST 包含时间、级别、命名空间、消息与可选结构化上下文；MUST 记录应用启动、登录/配对失败、移动中继连接/断开/鉴权失效/重连、心跳失败、请求失败（方法、耗时与错误码）与缓存读写失败。MUST 捕获未处理的 JS 错误并记录。

日志 MUST NOT 包含账号令牌、配对密钥、Authorization 头、供应商 API Key、会话消息内容、文件内容或完整请求体/响应体。上下文键名命中敏感词时 MUST 替换为 `[redacted]`；长消息与上下文 MUST 截断。日志写入失败 MUST NOT 影响业务功能或阻塞 UI；开发环境 MUST 同时输出到 console。

#### Scenario: [mobile-diagnostics/local-log-files] 本地日志落盘与轮转

- **WHEN** 应用运行并产生诊断事件
- **THEN** 日志写入应用文档目录下以当前日期命名的文件；单文件超过上限时创建同日分片；跨天生成新文件，文件可按时间读取并用于导出

#### Scenario: [mobile-diagnostics/log-redaction] 敏感信息脱敏

- **WHEN** 业务代码以 token、配对密钥、Authorization、API Key 或消息内容作为上下文记录日志
- **THEN** 落盘内容不包含这些原文，敏感键显示为 `[redacted]`，长文本被截断

#### Scenario: [mobile-diagnostics/log-retention] 日志保留清理

- **WHEN** 日志文件数量或日期超过保留上限
- **THEN** 最旧文件被删除，保留文件数量与天数不超过配置上限

#### Scenario: [mobile-diagnostics/js-error-capture] 未捕获 JS 错误

- **WHEN** React Native 运行期出现未捕获 JS 错误
- **THEN** 错误摘要与堆栈写入本地日志，原有全局错误处理仍会被调用

### Requirement: 帮助与反馈邮件

移动端设置 MUST 提供「帮助与反馈」入口。该页面 MUST 展示收件地址 `dev@agentgo.club` 与日志内容说明（不包含令牌、密钥或会话内容）。用户点击发送 MUST 唤起系统邮件客户端，收件人 MUST 为 `dev@agentgo.club`，主题与正文 MUST 预填应用版本、平台与问题描述提示，最近诊断日志 MUST 作为附件加入。邮件客户端不可用时 MUST 显示可读回退与收件地址，MUST NOT 声称邮件已发送。移动端 MUST 同时提供系统分享入口，将最近诊断日志作为单个文件交给系统分享面板；分享不可用时 MUST 显示可读回退。发送或分享结束 MUST 清理为附件/分享生成的临时文件。

#### Scenario: [mobile-diagnostics/help-feedback-email] 发送反馈邮件

- **WHEN** 用户在「帮助与反馈」点击发送且设备邮件客户端可用
- **THEN** 打开系统邮件编辑器，收件人为 dev@agentgo.club，主题与正文已预填，最近日志作为附件加入

#### Scenario: [mobile-diagnostics/help-feedback-unavailable] 邮件客户端不可用

- **WHEN** 设备没有可用邮件客户端或系统拒绝打开
- **THEN** 页面显示可读说明与收件地址，不声称发送成功，不产生未处理异常

#### Scenario: [mobile-diagnostics/help-feedback-share] 系统分享日志

- **WHEN** 用户在「帮助与反馈」点击分享日志
- **THEN** 打开系统分享面板，最近诊断日志作为单个文件可分享；分享不可用时显示可读说明，不产生未处理异常
