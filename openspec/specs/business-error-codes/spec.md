# business-error-codes Specification

## Purpose
定义 server 与 daemon 统一的五位业务错误码及其传递契约，使客户端稳定识别业务语义而不依赖标准 Connect 码。

## Requirements

### Requirement: 业务错误码定义与分号段

server 与 daemon 的业务错误码 MUST 为五位数，定义在各自 protobuf 包中，号段 MUST NOT 重叠；第 1 位 MUST 区分进程（1=server、2=daemon），第 2 位 MUST 区分业务域，后 3 位为序号。新增业务码 MUST 落在对应进程与业务域段内。

#### Scenario: [business-error-codes/server-code-range] 服务端业务码

- **WHEN** Go 服务端返回任一业务错误
- **THEN** 错误码为 `proto/server/error.proto` 中 `ServerErrorCode` 定义的 11xxx–15xxx 五位值

#### Scenario: [business-error-codes/daemon-code-range] Daemon 业务码

- **WHEN** Daemon 返回任一业务错误
- **THEN** 错误码为 `proto/daemon/error.proto` 中 `DaemonErrorCode` 定义的 21xxx 五位值

### Requirement: 业务错误通过 error details 传递

服务端 MUST 以 gRPC status 错误返回业务错误：status code 等于五位业务码，并在 `Status.details` 中携带 `server.ServerErrorDetail{code, message}`；message MUST 为按请求语言本地化的可读文本。Daemon MUST 以 `ConnectError` 返回业务错误：code 等于五位业务码，并在 details 中携带 `daemon.DaemonErrorDetail{code, message}`。非业务错误 MUST 以 internal 返回且 MUST NOT 携带业务 detail。客户端 MUST 以业务 detail 中的码与消息为准。

#### Scenario: [business-error-codes/server-detail] 服务端业务错误细节

- **WHEN** 客户端调用任一服务端 RPC 并收到业务错误
- **THEN** 错误 details 包含 `server.ServerErrorDetail`，其 code 为五位业务码、message 为按请求语言本地化的可读文本

#### Scenario: [business-error-codes/daemon-detail] Daemon 业务错误细节

- **WHEN** 客户端调用任一 Daemon RPC 并收到业务错误
- **THEN** 错误 details 包含 `daemon.DaemonErrorDetail`，其 code 为五位业务码

#### Scenario: [business-error-codes/non-business-error] 非业务错误不泄漏

- **WHEN** 服务端或 Daemon 返回非业务错误
- **THEN** Connect 状态码为 internal，且错误不包含业务 detail

### Requirement: 手机中继错误携带结构化业务码

Daemon 到手机的中继响应 MUST 以 `error_code` 表示结果：0 表示成功；非 0 时为 daemon 五位业务码，并同时提供可读 `error_message`。客户端 MUST 按 `error_code` 区分成功与失败并读取业务码。

#### Scenario: [business-error-codes/relay-error-code] 中继失败携带业务码

- **WHEN** 手机通过中继调用 Daemon 且 Daemon 返回业务错误
- **THEN** 中继响应 `error_code` 为非 0 的 daemon 业务码，`error_message` 为可读文本

### Requirement: 客户端按业务码识别认证与凭证错误

客户端 MUST 从业务 detail（或中继 `error_code`）读取业务码，并据此识别未认证、refresh token 失效与登录凭证错误；MUST NOT 依赖 Connect 标准码判断这些业务语义。

#### Scenario: [business-error-codes/client-refresh] 刷新与登录失效

- **WHEN** 服务端返回 11001 或 11105
- **THEN** 客户端在 11001 时尝试刷新、在 11105 时清空凭据并回到登录页

#### Scenario: [business-error-codes/mobile-credential] 凭证错误分支

- **WHEN** 登录或添加电脑收到 13005、13006 或 11001
- **THEN** 移动端分别展示凭证无效、凭证属于其他账号、登录已过期
