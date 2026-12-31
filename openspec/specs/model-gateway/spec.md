# model-gateway Specification

## Purpose

定义进程内嵌模型网关的外部行为：只监听 loopback、按会话令牌鉴权、在同协议直通与 P0 跨协议转换之间确定性路由，并安全地代理上游模型请求。

## Requirements

### Requirement: 网关只监听 loopback

模型网关 MUST 只监听 `127.0.0.1` 或 `::1` 的随机端口，并校验请求 Host；MUST NOT 在非 loopback 地址上暴露。

#### Scenario: [model-gateway/loopback-only] 非 loopback 不可达

- **WHEN** 网关启动并完成监听
- **THEN** 只有本机 loopback 可连接，非 loopback 地址无法访问网关

### Requirement: 每会话短期令牌

网关 MUST 只接受绑定到 `sessionId + agentId + allowedModelRefs + credentialRef + expiry` 的短期令牌；令牌 MUST NOT 跨会话复用，过期或越权请求 MUST 被拒绝。

#### Scenario: [model-gateway/session-token] 拒绝跨会话令牌

- **WHEN** 使用会话 A 的令牌向网关发起代表会话 B 的请求
- **THEN** 网关拒绝请求，不访问任何上游，也不泄漏会话或凭据信息

### Requirement: P0 入站协议

网关 MUST 接受 Anthropic Messages（`/v1/messages`、`/v1/messages/count_tokens`）、OpenAI Responses（`/v1/responses`）与 OpenAI Chat（`/v1/chat/completions`）入站，并提供 `GET /v1/models` 供 Agent 校验模型。

#### Scenario: [model-gateway/inbound-protocols] 三种入站均可到达

- **WHEN** Agent 使用其声明的入站协议向网关发起请求
- **THEN** 网关接受对应路径并进入统一的路由流程，未知路径返回明确的协议错误

### Requirement: 同协议优先直通

当存在与入站协议相同的可用端点时，网关 MUST 选择该端点并做 byte-preserving pass-through，只改写认证、模型与会话绑定，不进入 canonical IR 转换。

#### Scenario: [model-gateway/same-protocol-passthrough] Anthropic 端点直通

- **WHEN** Claude Code 以 Anthropic Messages 入站，提供商配置了 Anthropic Messages 端点
- **THEN** 网关把请求原样转发到该端点，仅替换认证与模型，不改变请求/响应体语义

### Requirement: 无同协议端点时按 P0 矩阵转换

没有同协议端点时，网关 MUST 按 P0 矩阵选择已实现且通过 conformance 的协议对：Anthropic→Chat、Responses→Chat、Responses→Anthropic；转换 MUST 保留工具调用、流式增量与 usage。

#### Scenario: [model-gateway/anthropic-to-chat] Claude Code 走 OpenAI Chat

- **WHEN** 提供商只有 OpenAI Chat 端点，Claude Code 发起 Anthropic Messages 请求
- **THEN** 网关转换为 OpenAI Chat 请求，并将流式响应转换回 Anthropic Messages 事件

#### Scenario: [model-gateway/responses-to-chat] Codex 走 OpenAI Chat

- **WHEN** 提供商只有 OpenAI Chat 端点，Codex 发起 OpenAI Responses 请求
- **THEN** 网关完成 Responses→Chat 转换并返回 Responses 形状的流式事件与 usage

#### Scenario: [model-gateway/responses-to-anthropic] Codex 走 Anthropic

- **WHEN** 提供商只有 Anthropic Messages 端点，Codex 发起 OpenAI Responses 请求
- **THEN** 网关完成 Responses→Anthropic 转换，并保留 tool calling 与 usage

### Requirement: 端点解析确定性

候选出站协议 MUST 为可用端点协议与模型协议绑定的交集；存在同协议端点时 MUST 直通；否则按同协议族 > P0 > 端点创建顺序确定性选择。

#### Scenario: [model-gateway/endpoint-resolution] 选择结果可重复

- **WHEN** 多个转换协议对同时可用
- **THEN** 网关按稳定优先级选择同一协议对，重复请求与不同进程得到相同结果

### Requirement: 候选为空或协议对不可用时显式报错

候选端点为空时 MUST 返回 `provider_endpoint_missing`；候选存在但没有已实现/已验证协议对时 MUST 返回 `gateway_protocol_unsupported`；MUST NOT 静默改用其他端点或模型。

#### Scenario: [model-gateway/provider-endpoint-missing] 缺少协议绑定

- **WHEN** 模型没有为任何已配置端点声明可用协议绑定
- **THEN** 网关返回 `provider_endpoint_missing`，并提示添加端点或绑定模型

### Requirement: turn 快照冻结路由

网关 MUST 以 turn 快照中的 `ModelRef`、`resolvedProtocol` 与 `upstreamModelId` 路由；轮内 MUST NOT 根据请求内容、端点顺序或可用性重新选择。

#### Scenario: [model-gateway/snapshot-frozen] 轮内不改路由

- **WHEN** turn 进行中端点顺序或 Key 发生变化
- **THEN** 当前 turn 继续使用快照中的协议与上游模型 ID，变化只影响下一轮

### Requirement: 错误映射且不泄漏上游信息

网关 MUST 按入站协议返回稳定错误码；429 MUST 保留 `retry-after`；MUST NOT 自动换模型，也 MUST NOT 泄漏上游错误体、Key、账号或内部 URL。

#### Scenario: [model-gateway/error-mapping] 429 保留 retry-after

- **WHEN** 上游返回 429 且带 `retry-after`
- **THEN** 网关按入站协议返回限流错误并保留 `retry-after`，不切换模型

### Requirement: SSE 流式与取消语义

网关 MUST 逐条 flush SSE 事件，不缓冲；取消 MUST 向下游传播；首个可见 delta 后 MUST NOT 自动重试；usage MUST 只发送一次。

#### Scenario: [model-gateway/sse-cancel] 取消停止上游请求

- **WHEN** Agent 取消一个已开始流式输出的请求
- **THEN** 网关中止上游请求并停止向下游发送事件，不自动重试

### Requirement: 上游端点鉴权与请求定制

网关 MUST 按端点配置构造上游请求：`authStyle=none` 不发送认证头；`authStyle=header` 在 `authHeader` 指定请求头发送凭据；其余方式保持既有认证头。端点声明的静态 `headers` MUST 发送，`query` MUST 合并到上游 URL 查询串并保留协议已有查询参数，`extraBody` MUST 仅补全出站请求体缺失的顶层字段，MUST NOT 覆盖 `model`、`stream`、`messages`、`input`、`instructions`、`contents`、`tools` 等协议字段。端点显式声明 `allowLoopback=true` 时允许回环地址；未声明时保持默认拒绝，link-local 与元数据地址始终拒绝。

#### Scenario: [model-gateway/auth-none-upstream] 无认证端点不发送认证头

- **WHEN** 端点配置 `authStyle=none` 且没有 Key
- **THEN** 网关向上游发出请求且不包含 `authorization`、`x-api-key` 或 `x-goog-api-key`

#### Scenario: [model-gateway/auth-custom-header] 自定义 Header 与查询参数

- **WHEN** 端点配置 `authStyle=header`、`authHeader=api-key` 与 `query.api-version=2024-10-21`
- **THEN** 上游收到 `api-key` 请求头与 `api-version=2024-10-21` 查询参数

#### Scenario: [model-gateway/endpoint-request-customization] 自定义 headers 与 extraBody

- **WHEN** 端点配置静态请求头与 `extraBody` 字段，请求体已包含 `model` 与 `stream`
- **THEN** 上游收到静态请求头与缺失的 `extraBody` 字段，`model` 与 `stream` 保持请求值

#### Scenario: [model-gateway/endpoint-loopback-opt-in] 显式允许回环地址

- **WHEN** 端点指向回环地址且声明 `allowLoopback=true`
- **THEN** 网关允许请求；未声明该字段时仍按默认 SSRF 策略拒绝

### Requirement: SSRF、TLS 与日志安全

每个自定义端点 MUST 独立做 SSRF/TLS 校验；默认拒绝 loopback/link-local/元数据地址，重定向目标同样校验；日志 MUST NOT 记录 prompt、响应、tool 参数、Authorization 或 Key。

#### Scenario: [model-gateway/ssrf-rejected] 内网地址被拒绝

- **WHEN** 自定义端点 `baseUrl` 指向 loopback 或云元数据地址
- **THEN** 网关拒绝该端点请求并返回稳定错误，不影响其他端点

#### Scenario: [model-gateway/log-redaction] 日志无敏感内容

- **WHEN** 网关处理包含 prompt 与 Authorization 的请求
- **THEN** 日志只包含会话哈希、modelRef、协议对、状态、延迟与 token 用量，不包含 prompt、响应或凭据

### Requirement: Gemini generateContent 协议

模型网关 MUST 接受 Gemini `generateContent` 与 `streamGenerateContent` 入站（含 `v1beta` 路径与 `alt=sse`），使用 `x-goog-api-key` 上游认证，并把 Gemini 模型 ID 映射到端点绑定的上游模型。直通时 MUST 保留 Gemini 请求/响应语义。

#### Scenario: [model-gateway/gemini-passthrough] Gemini 同协议直通

- **WHEN** Gemini Agent 通过网关请求已绑定 Gemini 协议的端点
- **THEN** 网关使用 x-goog-api-key 转发，流式文本/工具/usage 事件归一化后返回

### Requirement: Gemini 跨协议转换

网关 MUST 支持 Gemini 与其他已实现协议（Anthropic Messages、OpenAI Chat、OpenAI Responses）之间的文本、流式、工具调用与 usage 转换；转换 MUST 保持工具名/参数与结束原因，不可表达的字段 MUST 返回可诊断错误或被安全忽略。

#### Scenario: [model-gateway/gemini-convert] Anthropic 入站使用 Gemini 上游

- **WHEN** Claude Agent 选择仅绑定 Gemini 端点的模型
- **THEN** 网关将 Anthropic 请求转换为 Gemini，再把流式响应转换回 Anthropic 事件

### Requirement: Gemini 认证与端点安全

网关 MUST 按端点协议自动使用 Gemini 认证头，MUST NOT 把上游密钥暴露给 Agent；无效/缺失密钥、未绑定端点和非法路径 MUST 返回明确错误，且不得把请求发往未登记端点。

#### Scenario: [model-gateway/gemini-auth] 密钥不泄漏

- **WHEN** Gemini 端点配置了 API Key
- **THEN** Agent 仅持有短期网关令牌，上游请求头中才包含 x-goog-api-key

### Requirement: Gemini 能力可用性

模型/端点解析 MUST 把 Gemini 协议纳入能力矩阵与路由选择；缺少 Gemini 绑定或协议不可用时 MUST 返回端点缺失/不支持原因，而不是回退到错误的协议。

#### Scenario: [model-gateway/gemini-routing] 选择 Gemini 绑定

- **WHEN** 模型同时有 Anthropic 与 Gemini 端点且 Agent 入站为 Gemini
- **THEN** 优先同协议 Gemini 直通；无直通时按确定顺序选择已实现转换

### Requirement: Gateway thinking 边界

同协议直通 MUST 保留 thinking/reasoning 原始内容；跨协议翻译 MUST 不伪造签名，并在无法保留 reasoning 时显式降级/记录，MUST NOT 将 provider 特有签名用于另一 provider。

#### Scenario: [model-gateway/thinking-passthrough] 同协议保留

- **WHEN** 请求与上游协议相同
- **THEN** thinking/reasoning 内容按原样透传

#### Scenario: [model-gateway/thinking-translate] 翻译路由降级

- **WHEN** 请求需要跨协议转换
- **THEN** 无法保留的 reasoning 被显式降级，不伪造签名

### Requirement: 供应商必需的会话标识头

当上游供应商要求会话标识（当前为 OpenCode Go 的 `x-opencode-session`）时，网关 MUST 为每个上游请求发送该头。网关 MUST 优先使用入站请求已带的同名头；入站未带时 MUST 使用稳定的当前会话标识生成。同一会话内的请求 MUST 使用同一标识，不同会话 MUST 使用不同标识。该头 MUST 只发送给要求它的供应商，MUST NOT 影响其他供应商的请求。网关 MUST 同时发送可识别的客户端 User-Agent，MUST NOT 使用通用 SDK 或 HTTP 库的默认 UA。

#### Scenario: [model-gateway/opencode-session-header] OpenCode Go 会话头

- **WHEN** 会话通过网关请求 OpenCode Go
- **THEN** 上游收到 `x-opencode-session`（同一会话稳定）与 `agentgo` User-Agent；其他供应商请求不带该头；入站已带该头时原样保留

### Requirement: 跨协议非流式请求

没有同协议端点时，网关 MUST 接受入站非流式生成请求（Anthropic Messages、OpenAI Chat、OpenAI Responses、Gemini `generateContent`），以流式方式请求已选定的出站协议并聚合 canonical 响应，再按入站协议返回非流式 JSON（`application/json`）。聚合与编码 MUST 保留文本和工具调用的顺序、工具名与参数、usage 与结束原因；出站流中出现错误 MUST 按入站协议返回错误响应且不得泄漏上游错误体、Key、账号或内部 URL。同协议非流式请求 MUST 继续原样透传。跨协议 `/v1/messages/count_tokens` MUST 仍返回 `unsupported_capability`，MUST NOT 转发为生成请求。

#### Scenario: [model-gateway/cross-protocol-nonstream] Gemini generateContent 走 OpenAI Chat

- **WHEN** 提供商只有 OpenAI Chat 端点，Gemini CLI 发起非流式 `:generateContent` 请求
- **THEN** 网关向上游发送流式 OpenAI Chat 请求，并把聚合后的完整响应编码为 Gemini `generateContent` JSON（文本、工具调用、usage、finishReason）

#### Scenario: [model-gateway/nonstream-upstream-error] 非流式上游错误按入站协议映射

- **WHEN** 跨协议非流式请求的上游流产生错误事件
- **THEN** 网关返回入站协议形状的错误 JSON，不泄漏上游错误细节，也不返回部分响应内容

#### Scenario: [model-gateway/nonstream-passthrough] 同协议非流式保持直通

- **WHEN** 客户端向同协议端点发起非流式请求
- **THEN** 网关原样转发请求体与上游 JSON 响应，不进行聚合或重新编码

#### Scenario: [model-gateway/nonstream-count-tokens] 跨协议 count_tokens 显式拒绝

- **WHEN** 客户端向跨协议模型请求 Anthropic `count_tokens`
- **THEN** 网关返回 `unsupported_capability`，不向任何上游发送请求
