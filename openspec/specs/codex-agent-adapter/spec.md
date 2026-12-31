# codex-agent-adapter Specification

## Purpose

定义 Codex app-server 适配器的外部行为：进程与线程生命周期、native/gateway 路由、流式事件、审批桥、模型与 effort 切换、resume、中断清理与错误映射。

## Requirements

### Requirement: Codex 适配器注册为 Agent

系统 MUST 注册稳定标识为 `codex` 的 Agent，声明 OpenAI Responses 入站协议、模型切换模式与能力；会话 MUST 能通过该 Agent 创建。

#### Scenario: [codex-adapter/descriptor] 注册并创建会话

- **WHEN** 客户端请求使用 `codex` 创建会话
- **THEN** 系统返回该 Agent 的描述（Responses 入站、能力、切换模式）并成功创建 completed 会话

### Requirement: 每会话一个 app-server 进程

适配器 MUST 为每个逻辑会话维护一个 `codex app-server` 子进程；MUST 完成初始化握手后才启动 turn；不同会话 MUST NOT 共享线程或进程。

#### Scenario: [codex-adapter/app-server-lifecycle] 初始化与线程隔离

- **WHEN** 两个 Codex 会话同时存在
- **THEN** 每个会话有自己的 app-server 进程与线程，任一进程的退出不影响另一方

### Requirement: native 路由使用 Codex 自身登录

`route=native` 时适配器 MUST 使用本机 Codex 登录（ChatGPT 或 API Key）运行；MUST NOT 注入 agentgo 网关令牌。

#### Scenario: [codex-adapter/native-route] 使用本机登录

- **WHEN** 使用 native 路由启动 Codex turn
- **THEN** app-server 使用本机 Codex 配置与登录，环境中没有 agentgo 网关令牌

### Requirement: gateway 路由使用短期网关令牌

`route=gateway` 时适配器 MUST 为会话创建独立的 Codex 配置，使 Responses 端点指向内嵌网关，并只注入短期网关令牌；MUST NOT 暴露提供商上游 Key。

#### Scenario: [codex-adapter/gateway-route] 独立配置指向网关

- **WHEN** 使用 gateway 路由启动 Codex turn
- **THEN** app-server 使用独立 CODEX_HOME 与指向 loopback 网关的 provider 配置，只持有短期令牌

### Requirement: Codex turn 输出归一化事件

适配器 MUST 把 agentMessage 增量、工具项、token usage 与 turn completed 归一化为系统 AgentEvent；MUST NOT 暴露 app-server 原始 JSON-RPC 帧。适配器 MUST 以 `tokenUsage.total` 的 thread 累计值为基线，在每次 token usage 更新时按 turn 起点计算增量并发出 usage 事件，同时把 `cachedInputTokens` 计入缓存命中、把每次更新计为一次模型请求；缺少累计值时 MAY 使用 `last` 单条兜底。

#### Scenario: [codex-adapter/stream-events] 文本、工具与 usage 归一化

- **WHEN** Codex turn 产生文本、命令/文件操作与 token usage
- **THEN** 客户端收到 `delta`、`tool_use`、`usage` 与 `completed` 归一化事件，事件中不出现原始 JSON-RPC 帧

#### Scenario: [codex-adapter/per-response-usage] 累计增量与缓存

- **WHEN** Codex turn 内产生多次 token usage 更新
- **THEN** 每次更新产生一条按累计值增量计算的 usage 事件，包含缓存命中与模型请求数

### Requirement: 命令与文件审批桥接 Daemon

Codex 发出命令执行、文件修改或权限审批请求时适配器 MUST 映射为带关联标识的权限请求，并把 Daemon 的允许/拒绝决定返回 app-server。

#### Scenario: [codex-adapter/approvals] 审批决定回传

- **WHEN** Codex 请求执行命令的审批
- **THEN** Daemon 收到 `permission_request`；允许后 app-server 收到 accept，拒绝后收到 decline

### Requirement: Codex 官方模型目录发现

Codex 适配器 MUST 能从已安装的 Codex CLI 读取官方模型目录，按 picker 可见性过滤并按优先级排序；默认模型 MUST 为可见列表首项。发现 MUST 使用 native 路由清洗后的环境，MUST NOT 改写用户配置或输出凭据；失败时 MUST 返回可诊断状态并允许 Daemon 回退静态快照。发现结果 MUST NOT 包含 `default` 伪模型。

#### Scenario: [codex-agent-adapter/model-catalog] 读取 Codex 模型目录

- **WHEN** 已安装 Codex CLI 且执行官方模型目录发现
- **THEN** 返回 picker 可见且可经 API 使用的模型，按优先级排序，默认项为第一项，且不包含 `default`

#### Scenario: [codex-agent-adapter/model-catalog-fallback] Codex 目录不可用

- **WHEN** Codex 未安装、模型目录命令不存在或超时
- **THEN** 发现返回 unavailable/error 与稳定原因，Daemon 回退静态快照且不阻塞模型列表

### Requirement: Resume 恢复线程

同一会话的后续 turn MUST 在同一 thread 上继续；thread id MUST 从 Daemon 账本读取，app-server 或 Daemon 重启后 MUST 使用 `thread/resume` 恢复；resume 失败 MUST fail-closed 并暴露失败，由 Daemon 决定新 thread + 全量播种或文本回退。对 rollout 不复存在的 resume 失败，adapter MUST 以稳定分类 `native_thread_missing` 暴露；Daemon MAY 在写入用户事件前调用 adapter 的 native context 预检，仅该分类允许同轮新建 thread + 全量播种，其他 resume 失败仍 MUST fail-closed。

#### Scenario: [codex-adapter/resume] 后续 turn 复用线程

- **WHEN** 同一会话启动第二个 turn
- **THEN** 适配器复用账本中的 thread id，不创建新线程或重复历史

#### Scenario: [codex-adapter/resume-ledger] 账本优先

- **WHEN** 适配器内存中存在旧 thread id，同时 Daemon 传入账本引用
- **THEN** 适配器使用 Daemon 传入的引用

#### Scenario: [codex-adapter/resume-missing-rollout] rollout 缺失分类

- **WHEN** 账本中的 Codex thread 在本机 rollout 存储中不存在，Daemon 在 turn 前调用预检
- **THEN** adapter 返回稳定分类 `native_thread_missing`，Daemon 可新建 thread + 全量播种；该失败不直接暴露为用户可见的 turn 错误

#### Scenario: [codex-adapter/resume-other-failure] 其他 resume 失败仍 fail-closed

- **WHEN** 预检或 turn 内的 `thread/resume` 因认证、网络或其他非 rollout 缺失原因失败
- **THEN** adapter 不返回 `native_thread_missing`，turn 按现有错误语义失败，不自动重建

### Requirement: 中断与关闭清理进程树

中断 turn 时适配器 MUST 发送 `turn/interrupt` 并等待 app-server 结束该 turn；关闭会话时 MUST 终止 app-server 及其子进程，不留孤儿进程。关闭 MUST NOT 删除 CODEX_HOME 或 thread 数据。

#### Scenario: [codex-adapter/interrupt-cleanup] 中断后无孤儿

- **WHEN** Daemon 中断 Codex turn 或关闭会话
- **THEN** app-server 与派生子进程退出，不再产生该 turn 的事件

#### Scenario: [codex-adapter/close-preserves-home] 关闭保留 thread

- **WHEN** 会话关闭 worker 或切换 Agent
- **THEN** CODEX_HOME 与 thread 数据保留，后续可以 resume

### Requirement: 错误映射且不泄漏凭据

app-server 返回认证、限流、模型不存在、上下文超限等错误时适配器 MUST 映射为稳定错误码；MUST NOT 在错误消息或事件中暴露令牌、Key 或原始请求体。

#### Scenario: [codex-adapter/error-mapping] 认证失败映射

- **WHEN** Codex 返回未授权
- **THEN** 适配器返回 `authentication_failed` 类错误，文本不包含令牌或 Key

### Requirement: 每会话配置隔离

gateway 会话 MUST 使用独立且稳定的 CODEX_HOME 与配置；不同会话的模型、provider 与临时文件 MUST NOT 相互污染；配置目录 MUST 跨 worker 保留。

#### Scenario: [codex-adapter/config-isolation] 独立 CODEX_HOME

- **WHEN** 两个 gateway Codex 会话使用不同提供商
- **THEN** 两个会话的配置目录独立，模型/provider 配置互不影响

#### Scenario: [codex-adapter/config-stable] 配置目录跨重启稳定

- **WHEN** gateway 会话的 app-server 因令牌轮换或崩溃被重建
- **THEN** 新进程使用同一稳定 CODEX_HOME，并能恢复其中的 thread

### Requirement: Codex item-lifecycle 映射

Codex 适配器 MUST 把 app-server 的 `item/started`/`item/completed` 映射为 TranscriptItem：commandExecution/fileChange/mcpToolCall/webSearch/dynamicToolCall→toolCall，reasoning→reasoning，agentMessage→agentMessage，未知 item→raw；但 `userMessage`、role 非 `assistant` 的 `message` 以及已知 Responses 回声/脚手架（function_call、function_call_output、custom_tool_call、custom_tool_call_output、local_shell_call、web_search_call）MUST NOT 映射为 raw。MUST 保留真实工具名与输出/退出码/diff/MCP 结果，MUST 按 turnId 过滤，MUST NOT 暴露原始 JSON-RPC。工具 `toolCall` item MUST 使用归一化且不冗余的 `input`/`result`：`commandExecution` 的输入仅保留 command/cwd/commandActions，输出/退出码/状态位于 result；`fileChange` 的 changes 仅位于 input；`mcpToolCall`/`dynamicToolCall` 的 server/tool/arguments 仅位于 input，完成结果仅位于 result；`webSearch` 的 query/action 位于 input，结果位于 result。工具 `toolCall` item MUST NOT 携带整份 Codex item 的冗余 `raw`，避免同一大参数或输出在 input/result/raw 中重复持久化与推送。

#### Scenario: [codex-adapter/item-lifecycle] item 完成结果

- **WHEN** Codex 发出 item/started 与 item/completed
- **THEN** 适配器发出对应 started/completed TranscriptItem，完成 item 含输出/状态

#### Scenario: [codex-adapter/tool-item-normalization] 工具载荷不重复封装

- **WHEN** Codex 完成 commandExecution、fileChange 或 mcpToolCall 等工具 item
- **THEN** 工具 item 的 input 与 result 分别只承载输入参数与完成结果，不重复包含整份 Codex item，且不附带冗余 raw 字段

#### Scenario: [codex-adapter/experimental-raw-fallback] 实验 raw 降级

- **WHEN** app-server 拒绝 experimentalApi/experimentalRawEvents
- **THEN** 适配器自动降级到稳定 item/* 采集，turn 仍完成

#### Scenario: [codex-adapter/threaditem-echo-ignored] ThreadItem 回声不产生 raw

- **WHEN** app-server 的 item/completed 发出 `userMessage` 或 role 非 `assistant` 的 `message`
- **THEN** 适配器不生成任何 raw item，用户消息与开发者指令的回声不进入 transcript

#### Scenario: [codex-adapter/threaditem-unknown-raw] 未知 ThreadItem 仍为 raw

- **WHEN** app-server 发出未声明的 ThreadItem 类型
- **THEN** 适配器仍生成 raw item，保留该未知类型的原始内容

### Requirement: gateway 令牌轮换重启并恢复线程

当 gateway 令牌或网关地址变化时，Codex 适配器 MUST 重启 app-server 并注入新令牌，MUST 使用账本中的 thread id 调用 `thread/resume` 恢复同一 thread；MUST NOT 复用已撤销的令牌，MUST NOT 因重启丢失 thread。

#### Scenario: [codex-adapter/gateway-token-rotation] 连续两轮使用新令牌

- **WHEN** 同一 Codex 会话连续启动两个 gateway turn
- **THEN** 第二轮启动新的 app-server 进程、使用第二轮令牌，并通过 `thread/resume` 恢复原线程

#### Scenario: [codex-adapter/gateway-token-rotation-ledger] 重启后账本恢复

- **WHEN** 适配器实例在令牌轮换后被重建
- **THEN** 新实例从 Daemon 账本读取 thread id 并恢复，不依赖旧实例内存

### Requirement: gateway 路由清理端点覆盖变量

Codex gateway 路由 MUST 清理 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_API_BASE` 等上游变量，MUST 只使用独立 `CODEX_HOME` 与短期网关令牌。

#### Scenario: [codex-adapter/gateway-no-bypass] 不继承上游端点

- **WHEN** 以 gateway 路由启动 Codex，且父环境存在 `OPENAI_API_KEY` 或 `OPENAI_BASE_URL`
- **THEN** 子进程不包含这些变量，配置只指向 loopback 网关

### Requirement: 协作模式声明与切换

Codex adapter MUST 声明 `default`、`plan` 与 `auto` 三个执行模式，且 `default` 为首个默认模式。`default` 与 `plan` MUST 对应终端 TUI 的协作模式；`auto` MUST 表示在默认协作模式上使用 Codex 原生自动审批审查（`approvalsReviewer = "auto_review"`），其协作模式 MUST 仍为 `default`。`default` 与 `plan` MUST 使用用户审批（`approvalsReviewer = "user"`）。适配器 MUST 声明 `execModeSwitch = restart`：运行中模式切换由 Daemon 取消当前 turn 并以新模式续跑，adapter MUST NOT 声称可在同一 `turn/start` 内改变协作模式。适配器 MUST 把续跑 turn 的 `TurnInput.mode` 映射为协作模式：`plan` 发送 `mode = "plan"`；`default` 与 `auto` 在 thread 已为 default 时省略 `collaborationMode`，在上一轮为 plan 时发送 `mode = "default"` 复位。`mode` 缺失 MUST 使用 `default`；未声明模式 MUST 返回 `invalid_mode` 且不发送 `turn/start`。

#### Scenario: [codex-adapter/mode-default] 新线程 default 不追加覆盖

- **WHEN** 新线程的会话模式为 `default`（或缺失）
- **THEN** `turn/start` 不携带 `collaborationMode`，线程保持默认协作模式

#### Scenario: [codex-adapter/mode-reset] Plan 后 default 复位

- **WHEN** 上一轮以 `plan` 模式完成，下一轮模式为 `default`
- **THEN** 该轮 `turn/start` 携带 `collaborationMode.mode = "default"`，后续轮次恢复省略

#### Scenario: [codex-adapter/mode-invalid] 拒绝未声明模式

- **WHEN** adapter 收到 `readOnly`、`bypassPermissions` 或其它未声明的模式
- **THEN** 该轮以 `invalid_mode` 失败，且不发送 `turn/start`

#### Scenario: [codex-adapter/restart-mode-switch] 续跑轮应用新模式

- **WHEN** 会话在 Codex 运行中切换模式，Daemon 取消旧 turn 并启动续跑 turn
- **THEN** 新的 `turn/start` 使用新模式映射，旧轮部分输出保留，adapter 不尝试运行中修改协作模式

#### Scenario: [codex-adapter/mode-auto] auto 使用默认协作模式

- **WHEN** 会话模式为 `auto`，Daemon 启动一个新 turn
- **THEN** 该轮按 `default` 协作模式执行（不携带 `collaborationMode` 或发送 `mode = "default"` 复位），且 `turn/start.approvalsReviewer = "auto_review"`

### Requirement: 协作模式载荷与权限边界

每轮 `turn/start.collaborationMode.settings` MUST 携带 `model`、`reasoning_effort` 与 `developer_instructions`：`model` 使用本轮显式模型或 thread 当前模型，`reasoning_effort` 使用本轮 effort，`developer_instructions` 为 `null`。适配器 MUST NOT 发送 per-turn `approvalPolicy` / `sandboxPolicy`；线程权限基线 MUST 保持 `on-request` 与 `workspace-write`。适配器 MUST 在 `thread/start`、`thread/resume` 与每轮 `turn/start` 携带由模式决定的 `approvalsReviewer`：`auto` 为 `auto_review`，其它已声明模式为 `user`。`approvalsReviewer` MUST NOT 改变线程的 `approvalPolicy` 或 sandbox。

#### Scenario: [codex-adapter/mode-plan] Plan 轮携带协作模式

- **WHEN** 会话模式为 `plan`，Daemon 启动一个新 turn
- **THEN** `turn/start` 携带 `collaborationMode.mode = "plan"` 及 settings（model、effort、`developer_instructions = null`），不携带 per-turn `approvalPolicy` / `sandboxPolicy`，且 `approvalsReviewer = "user"`

#### Scenario: [codex-adapter/mode-auto-reviewer] auto 轮不请求用户审批

- **WHEN** 会话模式为 `auto`，app-server 发出自动审批审查通知而不是用户审批请求
- **THEN** `turn/start` 携带 `approvalsReviewer = "auto_review"`，adapter 不发出 `permission_request`，turn 正常完成

#### Scenario: [codex-adapter/mode-auto-reset] 切回非 auto 模式显式复位

- **WHEN** 上一轮为 `auto`，下一轮切换为 `default` 或 `plan`
- **THEN** 该轮 `turn/start` 携带 `approvalsReviewer = "user"`，不得继续沿用 `auto_review`

### Requirement: Plan 的 experimental 依赖与输出映射

Plan 依赖 app-server 的 experimental API。当 app-server 不支持 experimental API 时，plan 轮 MUST fail-closed 并返回可诊断错误，MUST NOT 静默降级为 default 或其它模式。适配器 MUST 把 `item/plan/delta` 映射为流式 `delta`，把 `{ type: "plan" }` 的 started/completed item 映射为完整 `agentMessage`；MUST NOT 产生 raw item，MUST NOT 暴露原始 JSON-RPC。适配器 MUST 同时累加 plan delta 并以完整 plan item 覆盖，在 plan 轮完成前发出 `plan_proposed`，包含计划正文与来源；正文缺失时 MUST NOT 发出计划审批请求。

#### Scenario: [codex-adapter/mode-unsupported] experimental 不可用时 fail-closed

- **WHEN** app-server 不接受 `experimentalApi`，会话模式为 `plan`
- **THEN** 该轮返回可诊断错误且不发送 `turn/start`，`default` 轮仍可正常执行

#### Scenario: [codex-adapter/mode-events] Plan 输出归一化

- **WHEN** plan 轮发出 `item/plan/delta` 与 `{ type: "plan" }` 的 started/completed item
- **THEN** 客户端收到流式 `delta` 与完整 `agentMessage`，不产生 raw item

#### Scenario: [codex-adapter/plan-proposed] 捕获计划正文

- **WHEN** plan 轮产生 plan delta 或完整 plan item
- **THEN** adapter 在完成前发出 `plan_proposed`，正文为累加/完整文本，来源标记为 plan item 或 delta

### Requirement: 原生 thread 作为模型上下文

适配器 MUST 把 Codex thread 作为该 Agent 的模型上下文；thread id MUST 由 Daemon 账本持久化，MUST NOT 只存在适配器内存。app-server 或 Daemon 重启后 MUST 使用 `thread/resume` 恢复同一 thread；无法恢复时 MUST 明确报告不可用。

#### Scenario: [codex-adapter/thread-ref] thread 引用进入账本

- **WHEN** `thread/start` 创建一个新 thread
- **THEN** 适配器把 thread 引用交给 Daemon 写入账本，后续 turn 从账本读取

#### Scenario: [codex-adapter/thread-resume-restart] 重启后恢复 thread

- **WHEN** Daemon 或 app-server 重启后同一会话启动新 turn
- **THEN** 适配器使用账本中的 thread id 调用 `thread/resume`，不创建新 thread

### Requirement: thread/inject_items 播种

当目标 Agent 支持结构化播种时，适配器 MUST 在 `thread/start` 之后、首个 `turn/start` 之前调用 `thread/inject_items`，把 ContextBundle 映射为 Responses API items（message、function_call、function_call_output 等）并注入一次。注入批次 MUST 带转移 marker；后续增量 MUST 只注入 `covered` 之后的条目。注入的每个 item 中任意字符串字段 MUST 低于目标 provider 单字符串上限（1,048,576 字符，实现 MUST 留足安全余量）；`function_call.arguments` MUST 是合法 JSON 字符串，超出上限的 MUST 替换为保留截断标记与原始长度的合法 JSON 摘要；超出上限的 `function_call_output.output` MUST 替换为带截断标记的有界文本；`call_id`、item 顺序与工具调用/结果配对 MUST 保持不变。文本兜底 MUST 使用同样的有界投影。`inject_items` 不可用时 MUST 依次回退到 `thread/resume.history`（experimental）与文本 prompt。文本 prompt 回退 MUST 使用已展开的自定义 prompt（`effectiveText`），MUST NOT 丢弃展开结果或把原始 `/name` 当普通文本发送。

#### Scenario: [codex-adapter/inject-before-turn] 首轮前注入

- **WHEN** 会话从另一个 Agent 切到 Codex 且没有可恢复 thread
- **THEN** 适配器创建 thread、注入翻译后的上下文，再启动首个 turn

#### Scenario: [codex-adapter/inject-oversized-tool-payload] 超长工具负载注入

- **WHEN** ContextBundle 中工具调用的输入或结果超过 Responses API 单字符串上限
- **THEN** `function_call.arguments` 是低于上限且可解析的 JSON（含截断标记与原始长度），`function_call_output.output` 是不超过上限且带截断标记的文本，其余 item、顺序与 `call_id` 保持不变；文本兜底同样使用有界内容

#### Scenario: [codex-adapter/inject-mapping] 结构化映射

- **WHEN** ContextBundle 包含用户/助手文本、工具调用与工具结果
- **THEN** 适配器映射为 message、function_call 与 function_call_output items，并保持原顺序

#### Scenario: [codex-adapter/inject-fallback-resume-history] 注入不可用

- **WHEN** app-server 不支持 `thread/inject_items`
- **THEN** 适配器在支持 experimentalApi 时使用 `thread/resume.history` 播种

#### Scenario: [codex-adapter/inject-fallback-text] 结构化播种都不可用

- **WHEN** `inject_items` 与 `thread/resume.history` 都不可用
- **THEN** 适配器把上下文渲染为文本 prompt 注入，首个 turn 仍可继续

#### Scenario: [codex-agent-adapter/context-fallback-effective-text] 回退保留展开后的 prompt

- **WHEN** 用户输入匹配 `~/.codex/prompts` 自定义 prompt，且结构化注入不可用
- **THEN** 发送的文本包含上下文前缀与**展开后的** prompt 内容，不只是原始 `/name`

#### Scenario: [codex-adapter/transfer-marker] 重复注入被跳过

- **WHEN** Daemon 因崩溃或超时重试一次未确认的注入
- **THEN** 适配器通过 marker 判断已注入并跳过，避免重复上下文

### Requirement: Codex 原生上下文导出

适配器 SHOULD 能从 thread 读取并导出 provider-neutral ContextBundle；导出失败或方法不可用时 MUST 返回不可用，由 Daemon 使用 durable transcript 兜底。

#### Scenario: [codex-adapter/native-export] 导出 thread 内容

- **WHEN** Daemon 需要把 Codex 上下文转移到另一个 Agent
- **THEN** 适配器把 thread 中的 message/tool 项映射为 ContextBundle

#### Scenario: [codex-adapter/native-export-unavailable] 导出不可用

- **WHEN** thread 读取方法不存在或失败
- **THEN** 适配器明确返回不可用，Daemon 改用 durable transcript

### Requirement: 持久 CODEX_HOME

适配器 MUST 为每个 `(会话, 路由)` 使用稳定的 CODEX_HOME，并在 close 时 MUST NOT 删除其中包含的 thread 数据。worker 重建或 Daemon 重启后 MUST 从同一 home 恢复 thread。

#### Scenario: [codex-adapter/home-persistent] close 保留 CODEX_HOME

- **WHEN** 会话关闭 worker 或切换 Agent
- **THEN** CODEX_HOME 与 thread 数据保留，供后续恢复

#### Scenario: [codex-adapter/home-resume] 重建后从同一 home 恢复

- **WHEN** worker 因崩溃或重启被重建
- **THEN** 适配器从同一 CODEX_HOME 调用 `thread/resume`

### Requirement: Codex 自定义 prompts 命令目录

Codex adapter MUST 从 `$CODEX_HOME/prompts`（未设置时 `~/.codex/prompts`）读取 `*.md` 自定义提示，并把文件名作为命令名。读取 MUST 只发生在该目录内，单个文件 MUST 有大小上限、总量 MUST 有数量上限，非法文件名 MUST 跳过。frontmatter 中的 `description` 与 `argument-hint` MUST 用于命令展示；正文 MUST 去除 frontmatter。目录不存在或为空时 MUST 返回 `ready` 与空列表，MUST NOT 启动 `codex app-server`。命令目录 MUST 与内建原生命令合并；内建命令 MUST 标记 `builtin` 与 `source`，同名时 MUST 优先于自定义 prompt。

#### Scenario: [codex-agent-adapter/custom-prompts-list] 列出自定义命令

- **WHEN** `~/.codex/prompts/triage.md` 含 description 与 argument-hint
- **THEN** 命令目录包含 `triage` 及其描述与参数提示，不启动 app-server

### Requirement: Codex 自定义 prompts 展开

当用户发送的输入匹配 `^/name( args)?$` 且 `name` 是已发现的自定义 prompt 时，Codex adapter MUST 在发送 `turn/start` 前用文件正文替换输入，并展开 `$ARGUMENTS`、`${ARGUMENTS}` 与 `$1..$9`。命中内建原生命令时 MUST 执行原生命令，MUST NOT 展开同名自定义 prompt。未命中内建命令或自定义 prompt 的 `/xxx` MUST 原样作为普通文本发送，MUST NOT 被拦截。展开 MUST 发生在上下文移交文本拼接之前或独立于拼接，MUST NOT 把上下文插入 prompt 正文。

#### Scenario: [codex-agent-adapter/custom-prompts-expand] 参数展开

- **WHEN** 用户发送 `/triage main` 且 prompt 正文含 `$ARGUMENTS` 与 `$1`
- **THEN** `turn/start` 收到替换后的正文，`$ARGUMENTS` 为 `main`、`$1` 为 `main`

#### Scenario: [codex-agent-adapter/custom-prompts-unknown] 未命中原样发送

- **WHEN** 用户发送 `/usr/bin 不存在`
- **THEN** adapter 原样发送该文本，不报命令错误

### Requirement: Codex 原生命令目录

Codex adapter MUST 在命令目录中声明 `compact`、`review`、`init`、`new`、`clear`、`status`、`usage`、`pwd`、`diff` 九个原生命令，标记 `builtin=true`、`source=codex`，并提供描述与参数提示。原生命令 MUST 与自定义 prompt 合并返回。`cachedOnly` 为真时 MUST 始终返回原生命令，MUST NOT 读取 prompts 目录或启动 app-server。prompts 读取失败时 MUST 保留原生命令并返回诊断状态。

#### Scenario: [codex-agent-adapter/native-command-list] 合并原生命令与 prompts

- **WHEN** 客户端请求 completed 会话的 Codex 命令目录
- **THEN** 返回九个原生命令与自定义 prompts，原生命令带 `builtin=true` 与 `source=codex`

#### Scenario: [codex-agent-adapter/native-command-list-cached] 运行中只读静态目录

- **WHEN** 会话 running 且 Daemon 以 `cachedOnly` 请求命令目录
- **THEN** 返回九个原生命令，不读取 prompts 目录，不启动 app-server

#### Scenario: [codex-agent-adapter/native-command-list-prompt-error] prompts 读取失败仍返回原生命令

- **WHEN** `~/.codex/prompts` 不可读且客户端请求命令目录
- **THEN** 原生命令仍然返回，响应携带 prompts 读取失败诊断

#### Scenario: [codex-agent-adapter/native-command-priority] 内建命令优先

- **WHEN** `~/.codex/prompts/review.md` 存在且用户发送 `/review`
- **THEN** 执行内建 `review`，不展开同名 prompt

### Requirement: Codex 原生命令语法与本地分发

原生命令名 MUST 大小写不敏感。无参数命令收到多余参数时 MUST 返回 `command_invalid_argument` 本地错误，MUST NOT 调用 app-server RPC。`/review` MUST 支持 `--uncommitted`、`--base <branch>`、`--commit <sha> [title]`、`--custom <instructions>` 与裸文本作为 custom instructions。未命中原生命令的 `/foo` MUST 保持原样作为普通文本发送。

#### Scenario: [codex-agent-adapter/command-local] 本地命令不产生模型 turn

- **WHEN** 用户发送 `/pwd`
- **THEN** adapter 返回本地命令输出，不发送 `turn/start`

#### Scenario: [codex-agent-adapter/command-invalid-arguments] 多余参数

- **WHEN** 用户发送 `/compact focus on tests`
- **THEN** 返回 `command_invalid_argument` 本地错误，不调用 `thread/compact/start`，turn 以 completed 结束

#### Scenario: [codex-agent-adapter/command-unknown-passthrough] 未知命令原样发送

- **WHEN** 用户发送 `/foo bar`
- **THEN** adapter 把该文本作为普通输入发送给 `turn/start`

#### Scenario: [codex-agent-adapter/command-review-targets] review 参数映射

- **WHEN** 用户分别发送 `/review`、`/review --base main`、`/review --commit abc1234 Fix UI`、`/review --custom focus on tests`
- **THEN** 分别映射为 `uncommittedChanges`、`baseBranch`、`commit`（title 为 `Fix UI`）、`custom`

### Requirement: Codex compact 与 review 执行

`/compact` MUST 调用 `thread/compact/start`，从 `turn/started` 捕获 turnId，忽略 `contextCompaction` item，并在 `turn/completed` 后输出本地命令结果。`/review` MUST 调用 `review/start` 且 `delivery=inline`，从响应 `turn.id` 获取 turnId，不依赖 parent `turn/started`；`exitedReviewMode` 的 `review` 文本 MUST 作为本地命令输出，除非同一文本已作为助手输出流式展示。review 结果 MUST 恰好展示一次。两者 MUST NOT 等待已废弃的 `thread/compacted`；中断 MUST 使用捕获的 turnId。Codex 的手动 `/compact` 与自动上下文压缩 MUST 统一通过观察当前线程 rollout JSONL 中新增的 `compacted` 记录识别：每个 turn（普通轮与命令轮）MUST 在 turn 期间观察新增行并在发现记录时立即发出 `context_compaction` 事件，事件 MUST 位于当前事件流位置，`payload.message` 非空时 MUST 携带其摘要，否则只携带标记；每个新增记录 MUST 只上报一次，终端事件前 MUST 完成最终检查。观察 MUST NOT 依赖 `/compact` 命令名或命令成功结果；rollout 缺失、不可读或没有新增 `compacted` 记录时 MUST NOT 发出 `context_compaction`，MUST NOT 导致 turn 失败。压缩标记 MUST NOT 生成客户端可见 transcript item；失败或中断的 `/compact` 若未产生可观察记录 MUST NOT 发出压缩事件。

#### Scenario: [codex-agent-adapter/command-compact] 压缩上下文

- **WHEN** 用户发送 `/compact`
- **THEN** adapter 调用 `thread/compact/start`，完成后返回本地命令输出与 completed，不生成 compact transcript item

#### Scenario: [codex-agent-adapter/command-compact-summary] 记录压缩摘要

- **WHEN** `/compact` 成功完成且 Codex rollout 新增了带摘要的 `compacted` 记录
- **THEN** adapter 在流中发出携带该摘要的 `context_compaction` 事件，daemon 写入带摘要的压缩标记且客户端 transcript 不新增可见 item

#### Scenario: [codex-agent-adapter/command-compact-summary-missing] 摘要缺失仍记录标记

- **WHEN** `/compact` 成功完成且 rollout 新增的 `compacted` 记录没有可读摘要
- **THEN** adapter 发出不带摘要的 `context_compaction` 事件，daemon 写入不带摘要的压缩标记且客户端 transcript 不新增可见 item

#### Scenario: [codex-agent-adapter/command-compact-failed-no-marker] 失败不记录标记

- **WHEN** `/compact` 返回错误或被中断且没有产生 `compacted` 记录
- **THEN** adapter 不发出 `context_compaction` 事件，daemon 不写入压缩标记

#### Scenario: [codex-agent-adapter/auto-compact-rollout] 自动压缩由 rollout 记录识别

- **WHEN** Codex 在普通 turn 中途自动压缩并向 thread rollout 追加 `compacted` 记录
- **THEN** adapter 在事件流对应位置发出 `context_compaction` 事件（有摘要带摘要，无摘要只带标记），每个记录只上报一次

#### Scenario: [codex-agent-adapter/command-compact-unsupported] 旧版本不支持

- **WHEN** app-server 对 `thread/compact/start` 返回未知方法或未知 variant
- **THEN** 返回 `command_unsupported` 本地错误，turn 以 completed 结束

#### Scenario: [codex-agent-adapter/command-review] 代码审查

- **WHEN** 用户发送 `/review --base main`
- **THEN** adapter 以 `baseBranch` target 调用 `review/start`，用响应 turnId 跟踪完成，并把 `exitedReviewMode.review` 作为本地命令输出

#### Scenario: [codex-agent-adapter/command-review-dedupe] 已流式展示不重复

- **WHEN** review 过程中助手输出已包含最终 review 文本，随后收到相同文本的 `exitedReviewMode`
- **THEN** 本地命令输出为空，review 结果只显示一次

#### Scenario: [codex-agent-adapter/command-review-interrupt] 中断 review

- **WHEN** 用户在 review 运行中中断
- **THEN** adapter 用 `review/start` 返回的 turnId 调用 `turn/interrupt`，turn 以 canceled 结束

### Requirement: Codex clear/new 重置

Codex adapter MUST 在原生上下文能力中声明 `resetCommands` 包含 `clear` 与 `new`。对无参数的 `/clear`、`/new`，adapter MUST 调用 `thread/start` 创建新线程，MUST NOT resume 旧线程；`/clear` MUST 携带 `sessionStartSource=clear`。成功后 MUST 更新线程绑定并发出 `native_context` bound 事件；失败时 MUST NOT 发出 bound，并 MUST 以错误结束 turn。

#### Scenario: [codex-agent-adapter/command-reset] 新线程与重新绑定

- **WHEN** 用户发送裸 `/clear` 或 `/new`
- **THEN** adapter 创建新 Codex 线程，更新 threadId，发出 bound 事件并返回本地命令输出

#### Scenario: [codex-agent-adapter/command-reset-error] 新线程失败

- **WHEN** `thread/start` 失败
- **THEN** adapter 不发出 bound 事件，turn 以错误结束，旧线程绑定保持不变

### Requirement: Codex init/status/usage/pwd/diff

`/init` MUST 通过 `turn/start` 发送 adapter 内置、带版本标记的 init prompt，MUST NOT 运行时读取 Codex 安装目录或网络。`/status` MUST 启动或复用 app-server 并读取 Codex 的 `config/read`、`account/read`、`account/rateLimits/read`；已有线程时 MUST 同时展示线程 token 用量与 context window。`/status` MUST NOT 暴露 native thread id、网关 URL/令牌、账号邮箱或 workspace 名称；可选数据不可用时 MUST 显示明确占位，MUST NOT 伪造。`/usage`、`/pwd` MUST 本地生成输出。`/diff` MUST 只读执行 git 命令，处理非 git 仓库、无 commit 与未跟踪文件，并 MUST 有超时与输出上限。

#### Scenario: [codex-agent-adapter/command-init] 初始化项目指南

- **WHEN** 用户发送 `/init`
- **THEN** `turn/start` 收到内置 init prompt，助手输出与文件修改按正常事件流展示

#### Scenario: [codex-agent-adapter/command-status-real-data] 状态展示 Codex 真实数据

- **WHEN** 用户发送 `/status`，且 app-server 可返回配置、账号与额度
- **THEN** 输出包含 model、provider、reasoning、directory、approval policy、sandbox、账号 plan、可用额度以及已有线程的 token 与 context window 用量；输出不含 native thread id、网关 URL/令牌、账号邮箱或 workspace 名称

#### Scenario: [codex-agent-adapter/command-status-new-session] 新会话启动 app-server 但不建线程

- **WHEN** 尚未绑定 Codex 线程的新会话发送 `/status`
- **THEN** adapter 启动或复用 app-server 并展示真实配置与账号数据；MUST NOT 为该命令创建或恢复 Codex 线程，线程相关字段显示 not started

#### Scenario: [codex-agent-adapter/command-status-degraded] 可选状态查询失败降级

- **WHEN** `/status` 的配置、账号或额度查询中某一项失败或不可用
- **THEN** 该项显示明确占位，其余真实数据照常返回，turn 以 completed 结束

#### Scenario: [codex-agent-adapter/command-status-start-failure] app-server 启动失败

- **WHEN** 用户发送 `/status` 且 app-server 启动失败
- **THEN** turn 以 `upstream_error` 错误结束，不输出伪造的状态

#### Scenario: [codex-agent-adapter/command-status-usage] 状态与用量

- **WHEN** 用户发送 `/usage`
- **THEN** 返回已有线程的 token 汇总（没有时显示 not available），不启动 app-server、不发送 `turn/start`

#### Scenario: [codex-agent-adapter/command-pwd] 工作目录

- **WHEN** 用户发送 `/pwd`
- **THEN** 返回当前 workspace 绝对路径

#### Scenario: [codex-agent-adapter/command-diff] 查看变更

- **WHEN** 用户在含已跟踪、暂存与未跟踪改动的 git 仓库发送 `/diff`
- **THEN** 返回 diff 文本与未跟踪文件列表，输出受超时与大小上限约束

### Requirement: Codex 本地命令错误

参数错误、命令不支持与 git 错误 MUST 以 `local_command` 错误输出并让 turn completed，MUST NOT 让整个 turn 失败。任何非 reset 命令轮存在待注入上下文时，adapter MUST 先完成 out-of-band 注入；注入失败 MUST 以 `context_handoff_failed` 失败。RPC 传输失败、worker 退出与 turn failed MUST 以 `error` 结束。`/status` 的可选状态查询失败 MUST 降级为占位并 completed，不适用本条的 RPC 传输失败规则；app-server 启动失败仍 MUST 以 `error` 结束。

#### Scenario: [codex-agent-adapter/command-handoff-failed] 上下文注入失败

- **WHEN** 命令轮存在待注入上下文且 `thread/inject_items` 失败
- **THEN** adapter 不调用命令 RPC，以 `context_handoff_failed` 结束 turn

#### Scenario: [codex-agent-adapter/command-rpc-error-codes] 协议错误映射

- **WHEN** app-server 返回 `-32600`、`-32601` 或 `-32602`
- **THEN** adapter 分别映射为 `command_unsupported` 或 `command_invalid_argument` 本地错误

### Requirement: 不在范围的 Codex TUI 命令

Codex adapter MUST NOT 在命令目录声明或执行依赖 TUI 本地渲染、宿主会话管理或无稳定 app-server RPC 的命令，包括 `/model`、`/permissions`、`/fork`、`/undo`、`/theme`、`/vim`、`/keymap`、`/copy`、`/export` 与 `/resume`。这些输入 MUST 按未知斜杠文本规则原样发送，除非命中自定义 prompt。

#### Scenario: [codex-agent-adapter/command-out-of-scope] 不在范围命令

- **WHEN** 用户发送 `/theme` 或 `/model`
- **THEN** 命令目录不包含它们，输入作为普通文本发送，不调用 app-server 命令 RPC

### Requirement: native 路由强制官方 OpenAI 端点

Codex 适配器在 `route=native` 时 MUST 使用 Codex 自身的官方登录/订阅；MUST 清理 `OPENAI_BASE_URL`、`OPENAI_API_BASE` 等端点覆盖环境变量，MUST 在 `thread/start` 与 `thread/resume` 指定官方 `openai` provider，MUST NOT 沿用用户配置中的自定义/中转 provider。适配器 MUST NOT 把上游 Key 或网关令牌注入 native 路由。

#### Scenario: [codex-adapter/native-direct-endpoint] 清理端点覆盖并固定官方 provider

- **WHEN** 使用 native 路由启动 Codex turn，且父环境存在 `OPENAI_BASE_URL`/`OPENAI_API_BASE`
- **THEN** 子进程环境中这些变量不存在，`thread/start` 与 `thread/resume` 的 `modelProvider` 为 `openai`

### Requirement: 实验 raw response item 边界

启用 experimental raw events 时，Codex 适配器 MUST 只把 `rawResponseItem/completed` 中 `type=reasoning` 与 role=`assistant` 的 `message` 归一化为 TranscriptItem；其他 raw response item（function_call、function_call_output、custom_tool_call、custom_tool_call_output、local_shell_call、web_search_call、role 非 assistant 的 message、userMessage 等）MUST NOT 生成 standalone raw item。适配器 MUST 继续使用 experimentalApi 进行原生上下文播种；收窄 raw 采集范围 MUST NOT 导致该能力回退。

#### Scenario: [codex-adapter/raw-response-boundary] 原始响应项只保留推理与助手消息

- **WHEN** raw response events 同时发出 function_call、function_call_output、用户/开发者 message、web_search_call，以及 assistant message 与 reasoning
- **THEN** 只有 assistant message 与 reasoning 产生归一化 item，其余类型不产生任何 transcript item

### Requirement: Codex 运行中追加输入使用 turn/steer

Codex 适配器 MUST 使用 app-server `turn/steer` 把普通文本投递到当前 turn，并 MUST 携带当前 thread 标识与 `expectedTurnId`；MUST NOT 退化为新 `turn/start`。无 active turn、turn 已终止、turnId 不匹配或 experimental API 不可用时 MUST 拒绝并返回可读错误。

#### Scenario: [codex-agent-adapter/steering-turn-steer] 以 turn/steer 追加输入

- **WHEN** Codex turn 运行中适配器收到 `steer` 输入
- **THEN** 适配器发送携带当前 threadId 与 expectedTurnId 的 `turn/steer`，不发送新的 `turn/start`；不可用或 turn 已结束时明确拒绝

### Requirement: Codex 运行中追加的客户端消息标识与晚到拒绝

Codex 适配器 MUST 在 `turn/steer` 请求中携带 `clientUserMessageId`，并 MUST 继续携带 `expectedTurnId`。无 active turn、turn 已结束、`expectedTurnId` 不匹配或当前 turn 不可 steer 时，app-server 的拒绝 MUST 作为错误返回给 Daemon；适配器 MUST NOT 静默吞掉或改写为成功。

#### Scenario: [codex-agent-adapter/steering-client-message-id] turn/steer 携带客户端消息标识

- **WHEN** Codex 适配器收到 `steer` 输入
- **THEN** `turn/steer` 的 params 包含 `clientUserMessageId`、`expectedTurnId` 与文本 input

#### Scenario: [codex-agent-adapter/steering-late-turn] turn 结束后的追加被拒绝

- **WHEN** `turn/steer` 到达时 active turn 已结束或 `expectedTurnId` 已不匹配
- **THEN** app-server 返回错误，适配器把错误返回给 Daemon，不产生 durable 用户行

### Requirement: 模型与 effort 即时切换由 restart 实现

Codex adapter MUST 声明 `modelSwitchTiming = restart`，并在每个 `turn/start`（包括 Daemon 发起的续跑 turn）中使用该 turn TurnSnapshot 的 model 与 effort。运行中切换 MUST 由 Daemon 取消当前 turn 并启动新 turn 应用；adapter MUST NOT 声称在同一 turn 内更换模型，MUST NOT 静默沿用旧模型。续跑 turn MUST 复用同一 thread，MUST NOT 写入重复用户行。

#### Scenario: [codex-adapter/restart-model-switch] 续跑轮使用新模型

- **WHEN** 会话在 Codex 运行中切换模型或 effort
- **THEN** Daemon 取消旧 turn 并以新快照启动续跑 turn，新的 `turn/start` 携带新模型/effort，旧 turn 不继续使用旧值

### Requirement: Codex 回合后计划审批

Codex adapter MUST 在声明 plan 模式时声明 `planApproval.placement = post_turn`，选项 MUST 为 implement（目标 default）、implement_fresh（目标 default、freshContext、showContextUsage）与 stay；并 MUST 提供默认 `implementPrompt` 与 `freshContextPreamble`。实现轮 MUST 由 Daemon 以 synthetic input 启动，同一 thread 使用 implementPrompt，fresh 使用新 thread 与 preamble + 完整 plan，MUST NOT 写入重复用户行。stay MUST NOT 启动新 turn。

#### Scenario: [codex-adapter/plan-approval-options] 三选项声明

- **WHEN** Codex 的 plan turn 完成并创建审批
- **THEN** 选项包含 implement、implement_fresh 与 stay，targetMode 均为 default 或空，只有 implement_fresh 声明 freshContext 与 showContextUsage

#### Scenario: [codex-adapter/plan-implement] 同 thread 实现

- **WHEN** 用户选择 implement
- **THEN** 实现轮在同一 thread 使用 implementPrompt 启动，模式为 default，transcript 不新增用户行

#### Scenario: [codex-adapter/plan-fresh-context] 新 thread 实现

- **WHEN** 用户选择 implement_fresh
- **THEN** adapter 清空 thread 状态、创建新 thread，使用 preamble + 完整 plan 启动实现轮，不 resume 旧 thread

#### Scenario: [codex-adapter/plan-stay] 留在 plan

- **WHEN** 用户选择 stay
- **THEN** adapter 不启动新 turn，会话 desired 模式保持 plan

### Requirement: `<proposed_plan>` 块的特殊渲染

Codex Plan Mode 要求模型把正式计划包在 `<proposed_plan>` 块中供客户端特殊渲染，app-server 也可能同时下发解析后的 plan item。adapter MUST 在 plan 轮从 assistant 消息与流式 delta 中剥离该块，MUST NOT 把带标签原文作为普通 assistant 文本落库或重复渲染；块内正文 MUST 作为 `plan_proposed` 的兜底来源，块外正文 MUST 保留。非 plan 轮 MUST NOT 剥离。

#### Scenario: [codex-adapter/plan-tag-stripped] 计划标签不重复渲染

- **WHEN** plan 轮同时收到 plan item 与带 `<proposed_plan>` 的 final assistant message
- **THEN** transcript 只出现一份计划正文，流式 delta 与 item 文本都不含标签，`plan_proposed` 正文保持为解析后的计划

#### Scenario: [codex-adapter/plan-tag-only-fallback] 仅 tagged message 时兜底捕获计划

- **WHEN** plan 轮没有 plan item/delta，只有带 `<proposed_plan>` 的 assistant 消息
- **THEN** adapter 用块内正文发出 `plan_proposed`，带标签的原始消息不进入 transcript

#### Scenario: [codex-adapter/plan-tag-mixed] 保留计划块外的说明

- **WHEN** assistant 消息同时包含普通说明与 `<proposed_plan>` 块
- **THEN** 普通说明照常渲染，只有计划块被剥离，块内正文作为审批正文的来源

#### Scenario: [codex-adapter/plan-tag-default-mode] 非 plan 轮不剥离

- **WHEN** 非 plan 轮的 assistant 文本包含 `<proposed_plan>` 字样
- **THEN** adapter 按普通文本处理，不剥离也不改变 `plan_proposed`

### Requirement: Codex 扩展 reasoning effort 等级

Codex 适配器 MUST 从官方模型目录的 `supported_reasoning_levels` 保留 `low`、`medium`、`high`、`xhigh`、`max`、`ultra`、`persistent` 全部支持等级并按标准顺序返回；未知未来等级 MUST 被忽略，数组缺失或为空时 MUST 回退 `low/medium/high`。每轮 `turn/start` 与 `collaborationMode.settings.reasoning_effort` MUST 原样透传本轮 TurnSnapshot 的 effort（包括 `ultra` 与 `persistent`），MUST NOT 将其降级。

#### Scenario: [codex-agent-adapter/model-catalog-effort-levels] 保留并透传扩展思考强度

- **WHEN** Codex 官方模型目录为模型声明 `xhigh/max/ultra/persistent`，会话选择 `ultra` 或 `persistent`
- **THEN** 模型能力包含这些等级，客户端可按标准顺序选择，且 Codex adapter 的 `turn/start` 与 `collaborationMode` 收到原值

### Requirement: Codex 通知按活动线程与 turn 隔离

Codex adapter MUST 对 app-server 通知按当前活动 thread 与 turn 过滤。带 `threadId` 的通知 MUST 只接受与当前活动线程一致者；带顶层 `turnId` 或嵌套 `turn.id` 的通知 MUST 只接受与当前 turn 一致者。子代理或其它线程的 `turn/started`、`turn/completed`、`error`、`item/*`、token usage 通知，以及同一线程其它 turn 的 `turn/completed`，MUST 被忽略，MUST NOT 产出输出、错误或 usage，MUST NOT 提前结束主 turn。只有当前活动线程当前 turn 的完成通知可结束该 turn。

#### Scenario: [codex-adapter/subagent-thread-isolation] 子代理线程通知不结束主 turn

- **WHEN** 主 turn 执行期间同一 app-server 连接收到子代理线程的 `turn/started`、`item/*`、token usage、`error` 与 `turn/completed`，以及当前线程其它 turn 的 `turn/completed`
- **THEN** 适配器忽略这些通知，不产生子代理输出/错误/usage，主 turn 继续输出并在自身完成通知到达时才结束；Daemon 会话在子代理完成到主 turn 完成期间保持 running
