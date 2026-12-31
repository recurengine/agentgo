# claude-agent-adapter Specification

## Purpose

定义 Claude Code 适配器的外部行为：注册为 Agent、native/gateway 两种路由、流式事件、权限桥、模型与 effort 切换、resume、中断清理与错误映射。

## Requirements

### Requirement: Claude 适配器注册为 Agent

系统 MUST 注册稳定标识为 `claude` 的 Agent，声明 Anthropic Messages 入站协议、模型切换模式与能力；会话 MUST 能通过该 Agent 创建。

#### Scenario: [claude-adapter/descriptor] 注册并创建会话

- **WHEN** 客户端请求使用 `claude` 创建会话
- **THEN** 系统返回该 Agent 的描述（入站协议、能力、切换模式）并成功创建 completed 会话

### Requirement: native 路由使用 Claude Code 自身登录

`route=native` 时适配器 MUST 使用本机 Claude Code 的登录/订阅启动会话；MUST NOT 向 Agent 注入 agentgo 上游 Key 或网关令牌。

#### Scenario: [claude-adapter/native-route] 不注入网关凭据

- **WHEN** 使用 native 路由启动 Claude turn
- **THEN** Agent 进程只使用本机 Claude Code 登录态，环境中没有 agentgo 网关令牌或提供商 Key

### Requirement: gateway 路由只注入短期网关令牌

`route=gateway` 时适配器 MUST 把 Agent 指向内嵌网关，并只注入网关 URL 与短期令牌；MUST NOT 注入提供商上游 API Key。

#### Scenario: [claude-adapter/gateway-route] 只持有网关令牌

- **WHEN** 使用 gateway 路由启动 Claude turn
- **THEN** Agent 的 Anthropic 端点指向 loopback 网关，认证使用短期网关令牌，不包含上游提供商 Key

### Requirement: Claude turn 输出归一化事件

适配器 MUST 把 Claude 的文本增量、工具调用、usage 与完成/失败归一化为系统 AgentEvent；MUST NOT 把 SDK 原始消息或内部字段直接暴露给客户端。适配器 MUST 以 result usage 作为 turn 的权威用量，并把 `cache_read_input_tokens` 计入缓存命中、`cache_creation_input_tokens` 计入总输入；模型请求数 MUST 取 result 的 `num_turns`（缺失时按 1）。适配器 MUST NOT 把同一 message 的多个 assistant 消息 usage 累加为多次请求。适配器 MUST 从 CLI 的 `system/thinking_tokens` 估算帧与 assistant 消息的 `message.usage` 发出 `usage_progress` 事件用于运行中实时 token 展示：`thinking_tokens` 的 `estimated_tokens_delta` MUST 作为输出增量转发；同一 `message.id` 的重复 assistant 消息 MUST 只发出一次 `usage_progress`；assistant 消息携带非零输出用量时 MUST 扣除当前响应已转发的估算输出后转发，输出为 0 时 MUST 保留估算输出；`usage_progress` MUST NOT 作为权威 `usage` 事件，Daemon MUST 仅将其累加后转发为 live `turn.usage`，MUST NOT 写入 usage 统计或叠加进 turn 结束时的权威用量。

#### Scenario: [claude-adapter/stream-events] 文本、工具与 usage 归一化

- **WHEN** Claude turn 产生文本、工具调用与 usage
- **THEN** 客户端收到 `delta`、`tool_use`、`usage` 与 `completed` 归一化事件，事件中不出现 SDK 原始帧

#### Scenario: [claude-adapter/usage-aggregate] result usage 含缓存与轮次

- **WHEN** Claude turn 完成并返回带缓存字段与 `num_turns` 的 result
- **THEN** 产生一条 usage 事件，包含总输入、缓存命中、输出与模型请求数；assistant 消息中的重复 usage 不再次计入

#### Scenario: [claude-adapter/usage-progress] 运行中实时 token 进度事件

- **WHEN** Claude turn 产生 `system/thinking_tokens` 估算帧，并收到携带 `message.usage` 的 assistant 消息（可能同一 `message.id` 重复出现），随后 result 返回权威 usage
- **THEN** 适配器把 `thinking_tokens` 增量与 assistant usage 归一化为 `usage_progress`，同一 `message.id` 只计一次，非零 assistant 输出替换当前响应的估算输出；权威 `usage` 事件仍只来自 result 且请求数取 `num_turns`，不因 `usage_progress` 增加


### Requirement: 权限请求桥接到 Daemon

Claude 请求工具权限时适配器 MUST 发出带关联标识的权限请求并等待 Daemon 响应；允许时继续执行，拒绝时把拒绝结果返回 Claude 并结束或继续该 turn。`ExitPlanMode` MUST NOT 作为普通工具权限请求处理，MUST 按计划审批发出 `plan_approval_request` 并使用计划审批响应；普通权限卡 MUST NOT 显示 ExitPlanMode。

#### Scenario: [claude-adapter/permission-bridge] 允许/拒绝权限

- **WHEN** Claude 在 turn 中请求工具权限
- **THEN** Daemon 收到 `permission_request`；允许后 Claude 继续，拒绝后该工具不被执行

#### Scenario: [claude-adapter/exit-plan-mode-request] ExitPlanMode 走计划审批

- **WHEN** Claude 在 plan turn 中调用 ExitPlanMode
- **THEN** adapter 发出计划审批请求而不是普通权限请求，在 Daemon 决策前不放行工具

### Requirement: Claude 官方模型目录发现

Claude 适配器 MUST 通过官方 Agent SDK 的 `supportedModels` 读取当前 CLI 可用模型，并映射模型值、描述与 effort 能力。默认模型 MUST 为首个具体模型，或字面 `default` 条目解析到的具体模型。探测 MUST 使用 native 登录环境，完成后 MUST 关闭会话，MUST NOT 发送用户可见 turn。发现结果 MUST NOT 包含 `default` 伪模型；失败时 MUST 返回可诊断状态。

#### Scenario: [claude-agent-adapter/model-catalog] 读取 Claude 可用模型

- **WHEN** Claude CLI 与 SDK 可用且执行官方模型目录发现
- **THEN** 返回 `supportedModels` 中的具体模型与 effort 能力，过滤 `default` 伪模型，默认项为首个具体模型

#### Scenario: [claude-agent-adapter/model-catalog-fallback] Claude 目录不可用

- **WHEN** SDK 初始化失败、探测超时或返回空目录
- **THEN** 发现返回 unavailable/error 与稳定原因，Daemon 回退静态快照且不阻塞模型列表

### Requirement: Resume 保留会话上下文

适配器 MUST 在同一会话的后续 turn 使用 Daemon 账本传入的 native session 引用继续上下文；MUST NOT 以适配器内存中的旧标识覆盖 Daemon 的引用。resume 文件缺失、会话不属于当前 Agent/路由或读取失败时 MUST fail-closed 并暴露失败，不得伪造原生续接；由 Daemon 决定新原生会话 + 全量播种或文本 handoff。

#### Scenario: [claude-adapter/resume] 后续 turn 继续原会话

- **WHEN** 同一会话启动第二个 turn
- **THEN** 适配器使用 Daemon 账本中的 native session 引用，Claude 在原会话上下文上继续

#### Scenario: [claude-adapter/resume-ref-daemon-authority] Daemon 引用优先

- **WHEN** 适配器内存中仍有旧 session 标识，同时 Daemon 传入新的账本引用
- **THEN** 适配器使用 Daemon 传入的引用，不继续旧会话

### Requirement: 中断与关闭清理进程

中断 turn 或关闭会话时适配器 MUST 取消进行中的 Claude 执行并清理其子进程；MUST NOT 留下继续输出的后台进程。关闭 MUST NOT 删除 `CLAUDE_CONFIG_DIR` 或包含原生会话的目录；只 MAY 清理不再需要的临时文件。

#### Scenario: [claude-adapter/interrupt-cleanup] 中断停止执行

- **WHEN** Daemon 中断 Claude turn 或关闭会话
- **THEN** 适配器取消当前查询并清理子进程，不再产生该 turn 的事件

#### Scenario: [claude-adapter/close-preserves-native-home] 关闭保留原生会话

- **WHEN** 会话关闭 worker 或切换 Agent
- **THEN** 原生 JSONL 与稳定配置目录保留，后续可以 resume

### Requirement: 错误映射且不泄漏凭据

Claude 返回认证、限流、模型不存在等错误时适配器 MUST 映射为稳定错误码，并 MUST NOT 在错误消息或事件中暴露令牌、Key 或原始请求体。

#### Scenario: [claude-adapter/error-mapping] 认证失败映射

- **WHEN** Claude 返回认证失败
- **THEN** 适配器返回 `authentication_failed` 类错误，错误文本不包含任何令牌或 Key

### Requirement: gateway 会话配置隔离

`route=gateway` 时适配器 MUST 为每个 `(会话, 路由)` 使用稳定、独立的 Claude 配置目录；native 路由 MUST 使用用户现有 `~/.claude` 以保留登录态。不同 gateway 会话的模型设置与临时文件 MUST NOT 相互污染；配置目录 MUST 跨 worker 保留。

#### Scenario: [claude-adapter/config-isolation] gateway 会话配置目录独立

- **WHEN** 同时存在两个 gateway Claude 会话
- **THEN** 两个会话使用不同的配置目录，任一方的设置变更不影响另一方

#### Scenario: [claude-adapter/gateway-stable-config-dir] 配置目录跨重启稳定

- **WHEN** gateway 会话的 worker 因令牌轮换或崩溃被重建
- **THEN** 新 worker 使用同一稳定配置目录，并能恢复其中的原生会话

### Requirement: Claude item-lifecycle 映射

Claude 适配器 MUST 把 assistant/user content blocks 映射为 TranscriptItem：`text`→agentMessage，`thinking`/`redacted_thinking`→reasoning（保留 signature/encrypted），`tool_use`/server/MCP 工具→toolCall started，user `tool_result`/`tool_use_result`→同一 toolCall completed；未知 block→raw。MUST NOT 丢失工具结果或 thinking。

#### Scenario: [claude-adapter/item-lifecycle] 工具调用与结果合并

- **WHEN** Claude 返回 `tool_use` 后返回 `tool_result`
- **THEN** 适配器发出同一 toolCall 的 started/completed item，result/structured/isError 完整

#### Scenario: [claude-adapter/thinking-signature] thinking 原文

- **WHEN** Claude 返回 thinking/redacted_thinking
- **THEN** reasoning item 保留文本、signature 与 encrypted 原始数据

### Requirement: gateway 路由不保留绕过变量

Claude gateway 路由 MUST 清理 Bedrock/Vertex、上游 API Key 与其他端点覆盖变量；MUST 仅保留网关 URL、短期令牌与会话级配置目录。

#### Scenario: [claude-adapter/gateway-no-bypass] 清理绕过变量

- **WHEN** Daemon 以 gateway 路由启动 Claude turn，且父环境存在 `ANTHROPIC_API_KEY` 或 `CLAUDE_CODE_USE_BEDROCK` 等变量
- **THEN** 子进程只使用网关 URL 与短期令牌，绕过变量不存在

### Requirement: 模式映射到 permissionMode

Claude adapter MUST 把本轮 `TurnInput.mode` 映射为 Agent SDK 的 `permissionMode`：`default` → `default`、`plan` → `plan`、`auto` → `auto`、`acceptEdits` → `acceptEdits`。`mode` 缺失时 MUST 使用 `default`；收到非空且未声明的模式时 MUST 拒绝该轮并返回 `invalid_mode`，MUST NOT 使用 `dontAsk` 或 `bypassPermissions`。当 `execModeSwitch = live` 时，运行中切换 MUST 通过同一 query 的 `setPermissionMode` 应用，成功 MUST 表示后续请求使用新模式；失败 MUST 返回可诊断错误且 MUST NOT 假装已切换。模式 MUST NOT 改变已完成的 turn 或已持久化的快照。

#### Scenario: [claude-adapter/permission-mode] 每轮应用模式

- **WHEN** 会话模式为 `plan`，Daemon 启动一个新 turn
- **THEN** Claude 只在该轮以 `permissionMode: 'plan'` 运行，不执行修改类工具

#### Scenario: [claude-adapter/permission-mode-invalid] 拒绝未声明模式

- **WHEN** adapter 收到 `dontAsk` 或 `bypassPermissions` 等未声明的模式
- **THEN** 该轮以 `invalid_mode` 失败，不启动 Claude query

#### Scenario: [claude-adapter/live-mode-switch] 运行中设置 permissionMode

- **WHEN** 运行中的 turn 收到 live 模式切换
- **THEN** adapter 在同一 query 上调用 `setPermissionMode`，成功返回后后续请求按新模式执行，不重启 query

### Requirement: 从存储恢复原生会话

适配器 MUST 在后续 turn 携带 resume 引用，并从稳定配置目录中的原生 JSONL 恢复会话；MUST NOT 依赖 SDK SessionStore 或临时物化目录。原生文件不可用时 MUST fail-closed，由 Daemon 回退到新原生会话 + 全量播种或文本 handoff。

#### Scenario: [claude-adapter/native-resume-store] 从 durable 行恢复

- **WHEN** Daemon 重启后同一 Claude 会话启动新 turn
- **THEN** 适配器使用持久化引用从稳定配置目录的原生 JSONL 恢复会话，不再依赖 durable 行或临时物化目录

#### Scenario: [claude-adapter/native-resume-config] 不依赖临时目录

- **WHEN** 上一次 resume 使用的临时配置目录已被清理
- **THEN** 适配器仍能从稳定 home 恢复原生会话，或明确报告不可恢复

### Requirement: 原生 JSONL 持久化与尾随

Adapter/Daemon MUST 从稳定配置目录解析 Claude 原生 JSONL 路径：native 路由为 `~/.claude/projects/<projectKey>/<sessionId>.jsonl`，gateway 路由为隔离配置目录下的同一结构。Daemon MUST 按持久 offset 尾随新增行，容忍半行，在文件变小或重写时重置 offset，并按 `uuid` 去重；上下文播种行 MUST 被标记并跳过，MUST NOT 进入客户端可见 transcript。当 Daemon 已为该 turn 写入 accepted user 行时，原生 JSONL 主链中纯人类 prompt 行 MUST NOT 再次写入 durable；`tool_result`、`system`、`assistant`、compact summary 与 sidechain 行 MUST 继续按原规则尾随。

#### Scenario: [claude-adapter/native-tail] 原生行进入 durable

- **WHEN** Claude 子进程向原生 JSONL 追加行
- **THEN** Daemon 尾随文件并把新增行写入 durable，客户端按 `seq` 看到对应内容

#### Scenario: [claude-adapter/native-tail-offset] 断点续读不重复

- **WHEN** Daemon 重启或 worker 重建后继续尾随同一文件
- **THEN** 它从持久 offset 继续，已写入的行不重复，半行等待补齐后再处理

#### Scenario: [claude-adapter/native-tail-filter] 播种行不可见

- **WHEN** 原生 JSONL 中包含带转移 marker 的播种行
- **THEN** 这些行被跳过，不写入客户端可见 transcript

#### Scenario: [claude-adapter/native-prompt-deduped] 原生 prompt 不重复

- **WHEN** Daemon 已为 native-tail turn 写入 accepted user 行，随后尾随到同一 turn 的原生人类 prompt 行
- **THEN** 该 prompt 行不写入 durable；同 turn 的工具结果、系统输出、助手行、compact summary 与 sidechain 行仍正常尾随

### Requirement: 原生上下文导出

Adapter MUST 能把 Claude 原生 JSONL 解析为 provider-neutral ContextBundle，保留用户/助手文本、工具调用/结果与可见 reasoning；MUST 按目标 provider 剥离签名、加密块与 opaque raw。导出失败时 MUST 返回不可用，由 Daemon 使用 durable transcript 兜底。

#### Scenario: [claude-adapter/native-context-export] JSONL 导出为 bundle

- **WHEN** Daemon 需要把 Claude 上下文转移到另一个 Agent
- **THEN** Adapter 从原生 JSONL 构建 ContextBundle，保留工具结构与可见 thinking

#### Scenario: [claude-adapter/native-context-export-unavailable] 导出不可用

- **WHEN** 原生文件不存在、损坏或不可读
- **THEN** Adapter 明确返回不可用，Daemon 改用 durable transcript

### Requirement: 原生上下文植入

切到 Claude 时，Adapter MUST 在 native 路由的用户 `~/.claude`（gateway 路由的稳定隔离 home）下创建一个**新的** native session，并以原子写入（0600）把翻译后的上下文写入该会话的 JSONL；MUST NOT 修改或覆盖已有 session。写入失败或后续 resume 失败时 MUST 回退到首轮 prompt 播种，并保证播种包装文本不进入客户端可见 transcript。命令轮（`TurnInput.command = true`）播种失败时 MUST NOT 使用 prompt 前缀回退，MUST 以 `context_handoff_failed` 失败且不启动被污染的 query。

#### Scenario: [claude-adapter/native-context-seed] 新原生会话播种

- **WHEN** 会话从另一个 Agent 切到 Claude，且目标账本没有可恢复会话
- **THEN** Adapter 新建一个 native session，写入翻译后的 JSONL，并从该会话继续首个 turn

#### Scenario: [claude-adapter/seed-failure-fallback] 播种失败回退

- **WHEN** 非命令轮的原生 JSONL 写入被拒绝或后续 resume 失败
- **THEN** Adapter 使用首轮 prompt 播种，并把播种内容从客户端可见 transcript 中剥离

#### Scenario: [claude-adapter/seed-line-invisible] 播种行不进入历史

- **WHEN** 原生 JSONL 中包含 Adapter 写入的播种行
- **THEN** Daemon 通过 marker 与 seed 标记跳过这些行，客户端看不到播种文本

#### Scenario: [claude-agent-adapter/command-seed-failure] 命令轮播种失败 fail-closed

- **WHEN** 命令轮需要播种历史，但 JSONL 写入或 resume 失败
- **THEN** 该轮以 `context_handoff_failed` 失败，不把上下文拼到 `/name` 前面，也不发送被改写的命令

### Requirement: Claude 无模型 turn 的命令探测

Claude adapter MUST 能通过 Agent SDK 的 `supportedCommands()` 获取当前会话可用的斜杠命令。探测 MUST 使用永不 yield 的输入流只触发 CLI initialize，调用后 MUST `close()` 终止进程；探测 MUST NOT 产生模型 turn、MUST NOT 写入原生 transcript、MUST NOT 触发 assistant/delta 事件。探测 MUST 与真实 turn 使用相同的 workspace、Claude 环境与可执行文件配置。探测结果 MUST 缓存 60 秒并对同一 adapter 的并发请求去重；探测失败但存在旧缓存时 MUST 继续返回旧缓存。

#### Scenario: [claude-agent-adapter/commands-probe-no-turn] 探测不产生回合

- **WHEN** 客户端在 Claude 会话已完成时请求命令目录
- **THEN** adapter 调用一次 `supportedCommands()` 并关闭探测进程，返回命令列表，且不产生 assistant、delta 或 turn 事件

#### Scenario: [claude-agent-adapter/commands-cache] 缓存与并发去重

- **WHEN** 缓存仍在 60 秒内且客户端重复请求命令目录
- **THEN** adapter 直接返回缓存，不启动新的探测进程

### Requirement: Claude turn 事件补缓存

Claude adapter MUST 从真实 turn 的 `system/init` 读取 `slash_commands` 与 `terminal_slash_commands`，并 MUST 从 `system/commands_changed` 读取完整命令列表。`commands_changed` MUST 替换缓存；`system/init` 可在无完整列表时形成仅含名称的缓存。`terminal_slash_commands` 中的命令 MUST 从桌面/手机菜单中排除。完整列表到达后 MUST 补齐描述与参数提示。

#### Scenario: [claude-agent-adapter/commands-cache-events] init 与 commands_changed

- **WHEN** 真实 turn 收到 `system/init`（含 terminal 命令）随后收到 `system/commands_changed`
- **THEN** 缓存先记录非 terminal 名称，再被完整列表替换，后续请求返回完整描述

### Requirement: Claude 命令探测降级

未登录、认证失败、超时或 Claude 可执行文件缺失时，探测 MUST 返回 `error/unauthenticated`、`error/timeout` 或 `unavailable/agent_unavailable`，MUST NOT 阻塞聊天或发送普通消息。设置 `AGENTGO_COMMAND_PROBE=off` 时 MUST 跳过主动探测，仅使用真实 turn 产生的缓存。

#### Scenario: [claude-agent-adapter/commands-degrade] 未登录降级

- **WHEN** Claude CLI 未登录且客户端请求命令目录
- **THEN** 返回 `state=error`、`code=unauthenticated`，会话仍可发送普通消息

### Requirement: native 路由强制官方直连

Claude 适配器在 `route=native` 时 MUST 使用 Claude Code 自身的官方登录/订阅直连，MUST NOT 继承用户级 `~/.claude/settings.json` 的中转端点、令牌或模型覆盖。适配器 MUST 在子进程环境中清理 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_*`、Bedrock/Vertex/Foundry 开关与其它端点覆盖变量，MUST 只保留官方 API Key 与官方 OAuth 令牌来源。SDK 查询 MUST 只加载 `project` 与 `local` 设置源，MUST NOT 加载 `user` 设置源。

#### Scenario: [claude-adapter/native-direct-endpoint] 清理中转配置

- **WHEN** 使用 native 路由启动 Claude turn，且父环境或用户设置存在 `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN`/模型映射
- **THEN** 子进程环境中这些变量不存在，SDK 不加载 user settings，请求直连 Anthropic 官方端点

### Requirement: 项目级设置覆盖 fail-closed

Claude 适配器 MUST 检查项目/本地 `.claude/settings.json`：native 路由命中端点或模型覆盖时 MUST 拒绝启动 query 并返回 `agent_no_endpoint_override`；gateway 路由命中上游 Key、端点覆盖或 auth 绕过设置时同样 MUST fail-closed。错误 MUST 只包含命中的设置键名，MUST NOT 包含值或凭据。

#### Scenario: [claude-adapter/native-endpoint-override-blocked] native 项目覆盖被拒绝

- **WHEN** 项目或本地 Claude settings 设置了端点/认证覆盖，且会话使用 native 路由
- **THEN** 该轮失败并返回 `agent_no_endpoint_override`，不启动 Claude query

#### Scenario: [claude-adapter/gateway-settings-no-bypass] gateway 设置绕过被拒绝

- **WHEN** 项目或本地 Claude settings 设置了上游 API Key、端点覆盖或 auth 辅助项，且会话使用 gateway 路由
- **THEN** 该轮失败并返回 `agent_no_endpoint_override`，请求不会绕过内嵌网关

### Requirement: gateway 会话的命令探测

Claude adapter 在 `route=gateway` 且 `AgentCommandQuery` 携带网关凭据时 MUST 使用与真实 gateway turn 相同的网关环境（网关 URL、短期令牌与隔离 config dir）执行 `supportedCommands()` 探测。探测 MUST 继续使用永不 yield 的输入流，MUST NOT 产生模型 turn、MUST NOT 写入原生 transcript、MUST NOT 触发 assistant/delta 事件；结果缓存与并发去重规则与 native 探测一致。`route=gateway` 但未携带网关凭据时 MUST 优先返回已有缓存，无缓存时返回 `unavailable/probe_requires_turn`，MUST NOT 退回 native 环境探测。真实 turn 开始前 adapter MUST 中止并等待在途探测结束，避免两个 CLI 进程共享同一 gateway 配置目录。

#### Scenario: [claude-agent-adapter/commands-probe-gateway] 网关环境探测

- **WHEN** gateway 会话已完成且客户端请求命令目录，Daemon 提供短期网关凭据
- **THEN** adapter 以网关 URL 与令牌启动一次探测查询，返回 CLI 声明的命令，探测结束后关闭进程

#### Scenario: [claude-agent-adapter/commands-gateway-no-token] 缺少网关凭据

- **WHEN** `route=gateway` 但命令查询未携带网关凭据
- **THEN** adapter 返回缓存或 `unavailable/probe_requires_turn`，不启动探测进程

#### Scenario: [claude-agent-adapter/commands-probe-settled-before-turn] 探测先于 turn 收敛

- **WHEN** 探测仍在进行时用户发送真实 turn
- **THEN** adapter 先中止并等待探测结束，再启动本轮 CLI，两个进程不并发写同一配置目录

### Requirement: 原生 session id 轮换同步

Claude CLI 在本地命令（例如 `/clear`）后可能切换到新的 native session id。Adapter MUST 检测 `mapped.sessionId` 与当前 `resumeRef` 的差异，并在变化时向 Daemon 发出新的 `native_context` `bound` 引用，使账本跟随新的原生会话；MUST NOT 继续把账本留在旧会话。

#### Scenario: [claude-agent-adapter/native-session-rotation] session id 轮换上报

- **WHEN** 一个 turn 中 CLI 上报的 session id 与当前 resume 引用不同
- **THEN** Adapter 发出携带新 id 的 `native_context bound`，Daemon 账本 rebind 并把 coverage 重置为 0，后续 turn 从新会话继续

### Requirement: Claude 原生图片输入

Claude adapter MUST 在 `attachmentDelivery=native` 且 Agent 与模型均声明 vision 时，把本轮图片作为 image content block（base64 + mime）与文本块放入单条 SDK 用户消息发送；MUST 保持 resume、权限桥、systemPrompt 与中断语义不变。`attachmentDelivery=path` 或原生读取/投递失败时 MUST 按文本路径提示继续，MUST NOT 伪造图片已送达。命令轮 MUST NOT 携带图片块。图片字节 MUST NOT 出现在归一化事件或 durable 载荷中。

#### Scenario: [claude-agent-adapter/native-image-block] 原生 image block 投递

- **WHEN** Claude 会话收到 `attachmentDelivery=native` 的图片并启动 turn
- **THEN** adapter 发送一条包含文本块与 image block 的 SDK 用户消息，模型可直接看图

#### Scenario: [claude-agent-adapter/image-only-turn] 纯图片 turn

- **WHEN** 用户只发送图片、没有文本，且投递方式为 `native`
- **THEN** adapter 发送仅含 image block 的用户消息，turn 正常完成

#### Scenario: [claude-agent-adapter/native-image-fallback] 原生投递失败降级

- **WHEN** 图片读取失败或超过原生投递限制
- **THEN** adapter 改为文本路径提示继续该 turn，并暴露可诊断状态

#### Scenario: [claude-agent-adapter/image-resume-preserved] resume 与权限语义不变

- **WHEN** 带图片的 turn 使用已有原生 session resume，并触发工具权限请求
- **THEN** adapter 保持既有 resume 与权限请求/响应行为，不因图片输入改变

#### Scenario: [claude-agent-adapter/image-command-not-sent] 命令轮不发送图片

- **WHEN** 输入是斜杠命令且带有图片
- **THEN** Daemon 在调用 adapter 前拒绝，adapter 不会发送 image block

### Requirement: Claude 运行中追加输入使用流式输入

Claude 适配器 MUST 在 turn 生命周期内使用 Agent SDK 流式输入（`AsyncIterable<SDKUserMessage>`）；初始文本或原生图片消息 MUST 作为首条用户消息只投递一次。运行中 steering MUST 向同一输入流追加用户消息并并入当前 turn，MUST NOT 启动新的 query 或 turn、MUST NOT 等待 turn 结束后另起一轮。turn 完成、中断或关闭后 MUST 拒绝 steering；中断与关闭 MUST 结束输入流。

#### Scenario: [claude-agent-adapter/steering-streaming-input] 同一 turn 追加输入

- **WHEN** Claude turn 运行中适配器收到 `steer` 输入
- **THEN** 该输入进入同一 turn 的流式输入，初始用户消息不重复投递，不创建新 turn；turn 已结束后再次 steering 被拒绝

### Requirement: Claude turn 覆盖排队用户轮次

Claude 适配器 MUST 把一次 Agent SDK streaming-input `query()` 中的多个 `result` 视为同一个 agentgo turn 的内部轮次。收到 `result` 时，适配器 MUST 依据 `queued_turn_count` 与已接受但未被 `user_message_uuids` 确认消费的 steer 判断是否还有后续内部轮次：

- 存在后续轮次时 MUST NOT 产生 `completed` 或 `error` 终止事件，MUST 继续读取输入流，并 MUST 保留该 result 的 usage；
- 队列排空后 MUST 只产生一次终止事件，并 MUST 拒绝之后的新 steer；
- 每个内部轮次的 usage MUST 逐轮上报，MUST NOT 重复计入；
- 中间内部轮次错误时 MUST NOT 提前终止；若后续轮次成功完成队列，以成功结束；若流在队列排空前结束，MUST 上报暂存的错误。

#### Scenario: [claude-agent-adapter/queued-turn-count] 有排队用户轮次时不结束 turn

- **WHEN** 适配器收到 `queued_turn_count > 0` 的 result
- **THEN** 适配器不产生 `completed`，继续读取输入流；后续 `queued_turn_count = 0` 的 result 才产生 `completed`

#### Scenario: [claude-agent-adapter/steering-queued-turn] 运行中追加由后续内部轮次消费

- **WHEN** turn 运行中适配器接受一条 steer，随后收到 `queued_turn_count > 0` 的 result，并在后续 result 的 `user_message_uuids` 中看到该 steer 的 uuid
- **THEN** 适配器保持同一个 agentgo turn，只在队列排空后产生一次 `completed`，且两个内部轮次的 usage 都被上报

#### Scenario: [claude-agent-adapter/steering-intermediate-error] 中间轮错误不提前终止

- **WHEN** 一个有后续轮次的中间 result 是错误结果
- **THEN** 适配器暂存错误并继续读取输入流；后续轮次成功完成队列时以 `completed` 结束

#### Scenario: [claude-agent-adapter/steer-after-settled] 队列排空后拒绝 steer

- **WHEN** turn 已经产生终止事件或已进入 settled 状态
- **THEN** 新的 `steer` 立即拒绝，不写入输入流

### Requirement: CLI 合成占位行不进入事件流

Claude 适配器 MUST NOT 把 CLI 内部合成的 no-response assistant 行（`message.model` 为 `<synthetic>`、`isApiErrorMessage` 非 true、唯一文本块为 `No response requested.`）作为 live 事件发出，MUST NOT 通过 `flushNative` 镜像到 native transcript sink。其他 `<synthetic>` 行（尤其 API error）MUST 按既有行为处理。

#### Scenario: [claude-agent-adapter/synthetic-no-response-hidden] 合成行不产生 live 或 native 输出

- **WHEN** SDK 消息流或 native JSONL 中出现符合标记的合成 assistant 行
- **THEN** 适配器不产生对应文本事件或 native 镜像行，真实 assistant 文本与 API error 行不受影响

### Requirement: 模型与 effort 即时切换

Claude adapter MUST 在 native 路由使用同一 streaming query 的 `setModel` 与 `applyFlagSettings` 应用 live 模型/effort 切换；成功 MUST 表示后续请求使用新值，失败 MUST 返回可诊断错误，MUST NOT 静默改用其他模型。gateway 路由的模型切换 MUST NOT 修改 per-turn 网关令牌或允许模型列表；Daemon MUST 以 restart 方式用新快照启动续跑 turn，适配器在新 turn 的 query 初始化时使用新模型/effort。每轮初始模型/effort MUST 来自 TurnSnapshot。

#### Scenario: [claude-adapter/live-model-switch] 运行中切换模型

- **WHEN** native 路由的 turn 运行中收到 live 模型切换
- **THEN** adapter 调用 `setModel` 并返回成功，后续请求使用新模型，当前 query 不重启

#### Scenario: [claude-adapter/live-effort-switch] 运行中切换 effort

- **WHEN** native 路由的 turn 运行中收到 live effort 切换
- **THEN** adapter 调用 `applyFlagSettings` 应用新 effort，后续请求使用新 reasoning effort

#### Scenario: [claude-adapter/gateway-model-restart] gateway 模型切换不修改令牌

- **WHEN** gateway 路由的会话在运行中切换模型
- **THEN** Daemon 不调用 adapter 的 live 模型控制，旧 turn 取消并以新快照启动续跑 turn，网关令牌的允许模型列表保持不变

### Requirement: 运行中模式观测

Claude adapter MUST 从 Agent SDK 的 `system/init` 与 `system/status` 消息读取 `permissionMode`，并在值变化时发出 `mode_observed` 事件；连续相同的观测值 MUST NOT 重复发出。适配器 MUST NOT 根据自身猜测伪造观测值，MUST NOT 把观测值当作 desired 直接写入；Daemon 依据观测校正 desired 并标记原因。该观测 MUST 覆盖 Agent 内部引发的模式变化，例如 ExitPlanMode 自动退出 plan。

#### Scenario: [claude-adapter/mode-observed] 报告 Agent 实际模式

- **WHEN** Agent SDK 在 `system/init` 或 `system/status` 中报告 `permissionMode`
- **THEN** adapter 发出 `mode_observed`，包含观测到的模式与来源，Daemon 可据此校正 desired

#### Scenario: [claude-adapter/mode-observed-dedupe] 连续相同观测去重

- **WHEN** 同一 turn 连续收到多个相同的 `permissionMode`
- **THEN** adapter 只在首次或值变化时发出 `mode_observed`，不产生重复事件

### Requirement: live 控制失败 fail-closed

当 `setPermissionMode`、`setModel` 或 `applyFlagSettings` 失败、超时或不可用时，adapter MUST 返回可诊断错误，MUST NOT 报告成功，MUST NOT 自行重启 query 或改用未声明的模式/模型。错误 MUST 保留当前运行状态，由 Daemon 决定回滚或改用 restart。

#### Scenario: [claude-adapter/live-control-failure] 控制失败不假装成功

- **WHEN** `setPermissionMode` 抛错或超时
- **THEN** adapter 返回错误，当前 query 继续以原模式运行，不发出成功的模式切换事件

### Requirement: Claude ExitPlanMode 计划审批

Claude adapter MUST 在 `ExitPlanMode` 的 `canUseTool` 中提取 `toolInput.plan` 作为计划正文，并发出 `plan_approval_request`，包含 approvalId、正文、in_turn 选项、上下文用量与 turnId。选项 MUST 为三项：auto（目标 auto）或 accept_edits（目标 acceptEdits）、manual（目标 default）与 feedback。adapter MUST 通过当前模型的 `supportsAutoMode` 能力选择第一项；auto 不可用时 MUST 回退 accept_edits，MUST NOT 省略第一项或伪造 auto。正文缺失时 MAY 回退最近 assistant 文本，仍缺失则 MUST NOT 发出审批请求。adapter MUST 等待 Daemon 的 `respondPlanApproval`，MUST NOT 自行按 allow/deny 处理。

#### Scenario: [claude-adapter/plan-options] 原生计划选项

- **WHEN** Claude 请求 ExitPlanMode 且 auto 可用
- **THEN** 计划审批请求包含 auto、manual 与 feedback 三个选项，targetMode 分别为 auto、default 与空

#### Scenario: [claude-adapter/plan-text] 计划正文来自 toolInput

- **WHEN** ExitPlanMode 的 toolInput 包含 plan 字段
- **THEN** 计划审批请求的正文等于该字段，客户端按原样展示

#### Scenario: [claude-adapter/plan-auto-unavailable] auto 不可用时回退 accept edits

- **WHEN** 当前模型不支持 auto
- **THEN** 计划审批请求的第一项为 accept_edits（目标 acceptEdits），manual 与 feedback 仍可用

### Requirement: Claude 批准顺序与反馈

Claude adapter 收到 approve 选项时 MUST 先对当前 query 应用目标 `permissionMode`，成功后才允许 ExitPlanMode；应用失败 MUST 拒绝 ExitPlanMode 并返回可诊断错误，MUST NOT allow。收到 feedback 时 MUST 拒绝 ExitPlanMode，并把反馈文本作为拒绝消息返回 Claude；收到 reject 时 MUST 拒绝并保持 plan。所有路径 MUST 保持当前 turn 的连续性，MUST NOT 自行启动新 turn。

#### Scenario: [claude-adapter/exit-plan-mode-allow-order] 先切模式再允许

- **WHEN** Daemon 批准 auto 选项
- **THEN** adapter 在返回 allow 之前调用 `setPermissionMode('auto')`，成功后才放行 ExitPlanMode

#### Scenario: [claude-adapter/exit-plan-mode-feedback] 反馈保持 plan

- **WHEN** Daemon 选择 feedback 并提交反馈文本
- **THEN** adapter 拒绝 ExitPlanMode，把反馈作为拒绝消息返回 Claude，当前模式仍为 plan

#### Scenario: [claude-adapter/exit-plan-mode-control-failure] 切模式失败不得放行

- **WHEN** `setPermissionMode(targetMode)` 失败或超时
- **THEN** adapter 拒绝 ExitPlanMode 并返回错误，不假装已批准，不切换到其他模式

### Requirement: Claude 压缩标记由原生 JSONL 体现

Claude CLI 的手动压缩与自动压缩 MUST 经同一持久化路径写入原生 JSONL：`system/compact_boundary` 行与其后的 `user/isCompactSummary` 摘要行。Daemon MUST 按既有原生尾随规则把这两类行写入 durable，不丢弃也不重复；适配器 MUST NOT 为 Claude 额外发出 `context_compaction` 事件或写入 `system/context_compaction` 标记，以免产生重复压缩标记。上下文重建 MUST 尊重最近一次压缩（见 `session-chat` 的「压缩后的上下文重建」需求），只投递摘要与该压缩后的消息。

#### Scenario: [claude-agent-adapter/auto-compact-native] 自动压缩行进入 durable 并被重建尊重

- **WHEN** Claude CLI 在 turn 中自动压缩，向原生 JSONL 追加 `compact_boundary` 与 `isCompactSummary` 摘要行及后续消息
- **THEN** 这些行被尾随进入 durable；重建上下文只包含摘要与压缩后的消息，不含压缩前消息，durable 仍保留压缩前的全部行
