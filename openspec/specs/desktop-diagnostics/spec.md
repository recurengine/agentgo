# desktop-diagnostics Specification

## Purpose

定义桌面端本地诊断日志（按天日期文件）、帮助与反馈入口、日志目录打开与固定收件人邮件行为。

## Requirements

### Requirement: 桌面端本地诊断日志

桌面端 MUST 使用本机文件保存诊断日志：main 进程直接写入应用日志目录，renderer 的错误与未处理 Promise 拒绝 MUST 经内置 IPC 转发到同一日志；MUST 记录应用启动、Daemon 引导失败、托盘创建失败、renderer 未捕获错误与未处理 rejection。日志 MUST 按天写入以日期命名的文件（`agentgo-YYYY-MM-DD.log`），MUST NOT 只写固定 `main.log`；启动时 MUST 清理超过保留天数的旧日志。开发环境 MAY 同时输出 console，打包后 MUST NOT 依赖 console。

日志 MUST NOT 包含账号令牌、配对密钥、Authorization 头、供应商 API Key、会话消息内容、文件内容或完整请求体/响应体。日志写入失败 MUST NOT 影响窗口、Daemon 引导或设置功能。

#### Scenario: [desktop-diagnostics/local-log-files] 桌面日志按天落盘

- **WHEN** 桌面端运行并产生启动、Daemon 或 renderer 错误
- **THEN** 日志写入应用日志目录下以日期命名的文件（agentgo-YYYY-MM-DD.log）；跨天生成新文件，旧日志按保留天数清理，日志可从帮助分组定位

#### Scenario: [desktop-diagnostics/log-redaction] 桌面日志脱敏

- **WHEN** 业务代码把令牌、配对密钥、Authorization、API Key 或消息内容交给日志
- **THEN** 落盘内容不包含这些原文，诊断桥与日志目录不暴露凭据

### Requirement: 桌面端帮助与反馈

桌面端设置 MUST 提供「帮助与反馈」分组，展示收件地址 `dev@agentgo.club`、日志目录与隐私说明。用户 MUST 能一键打开固定日志目录；MUST 能通过固定收件人 `dev@agentgo.club` 打开系统邮件客户端（预填主题与正文）；MUST 能复制收件地址作为邮件客户端不可用时的回退。桌面端 MUST NOT 声称自动附加了日志；页面 MUST 提示用户从日志目录手动选择日志作为附件。邮件客户端或目录打开失败时 MUST 显示可读回退，不产生未处理异常。

提供诊断能力时，main/preload MUST 只暴露读取固定日志文件信息、打开固定日志目录与固定收件人 mailto 的窄接口，MUST NOT 接受渲染进程传入的任意路径、任意 URL 或任意命令。

#### Scenario: [desktop-diagnostics/help-feedback] 桌面帮助与反馈

- **WHEN** 用户打开设置 → 帮助与反馈并点击发送邮件
- **THEN** 页面显示收件人与日志目录，调用系统邮件客户端打开 `dev@agentgo.club` 草稿；用户可从已打开/可打开的日志目录手动附加日志

#### Scenario: [desktop-diagnostics/open-log-directory] 打开日志目录

- **WHEN** 用户点击「打开日志目录」
- **THEN** main 用文件管理器打开固定日志目录并返回结果；失败时页面显示可读说明

#### Scenario: [desktop-diagnostics/diagnostics-ipc] 窄诊断接口

- **WHEN** renderer 请求日志信息、打开目录或打开反馈邮件
- **THEN** main 只使用固定日志路径与固定收件人；非法或非字符串的邮件内容被拒绝，不接受任意路径或 URL
