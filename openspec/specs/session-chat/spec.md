# session-chat Specification

## Purpose

定义会话与 turn 的外部行为：创建会话、启动与完成 turn、流式输出、权限待处理与恢复、中断、状态机，以及 Agent 切换限制与上下文移交。

## Requirements

### Requirement: 创建会话

客户端 MUST 能为指定 Agent 创建会话；创建成功后会话 MUST 处于 completed 状态并返回稳定会话标识。

#### Scenario: [session-chat/create-session] 新会话为 completed

- **WHEN** 客户端为某个 Agent 创建会话
- **THEN** 系统返回稳定会话标识，会话状态为 completed，且不产生任何 turn

### Requirement: 启动 turn 并流式输出

`StartTurn` MUST 返回唯一的 turn 标识，并通过事件流持续输出该 turn 的增量内容，直到 turn 完成、失败或被中断。

#### Scenario: [session-chat/start-turn-streams] turn 流式输出并完成

- **WHEN** 客户端在 completed 会话上启动 turn
- **THEN** 系统返回 turn 标识，订阅方按顺序收到增量事件，并最终收到该 turn 的完成事件

### Requirement: 同一会话同时只有一个进行中的 turn

系统 MUST 拒绝在 running 或 pending 会话上启动新 turn；拒绝 MUST NOT 改变当前 turn 或会话状态。系统 MUST 把从接收 `StartTurn` 到注册活跃 turn 的 starting 窗口视为非 completed；同一会话的并发启动 MUST 恰好一个成功，其余以 `failed_precondition` 拒绝；相同 `clientTurnId` 的并发请求 MUST 复用同一结果。向 active turn 追加用户消息（steering）MUST NOT 被视为启动新 turn，其准入由「运行中追加用户消息」规定，且 MUST NOT 绕过本要求的并发启动约束。

#### Scenario: [session-chat/one-turn-at-a-time] 运行中拒绝第二个 turn

- **WHEN** 会话已有进行中的 turn，客户端再次启动 turn
- **THEN** 系统拒绝该请求，原 turn 继续运行，会话状态不变

#### Scenario: [session-chat/concurrent-start-rejected] 并发启动只接受一个

- **WHEN** 两个客户端以不同 `clientTurnId` 同时启动同一会话
- **THEN** 恰好一个请求成功，另一个收到 `failed_precondition`，只产生一个 turn 与一个 `turn.started`

#### Scenario: [session-chat/concurrent-duplicate-turn] 并发重复请求复用同一 turn

- **WHEN** 两个客户端以相同 `clientTurnId` 同时启动同一会话
- **THEN** 两个请求返回同一个 turn 标识，只创建一个 turn 并只执行一次

### Requirement: clientTurnId 幂等

客户端为每个 turn 提供 `clientTurnId`；相同 `clientTurnId` 的重复请求 MUST 返回同一个 turn，不得创建重复 turn 或重复输出。

#### Scenario: [session-chat/duplicate-client-turn-id] 重复请求复用 turn

- **WHEN** 客户端使用相同 `clientTurnId` 重复提交启动 turn
- **THEN** 系统返回第一次创建的 turn 标识，不创建第二个 turn，也不重复执行该 turn

### Requirement: 权限请求待处理与恢复

当 Agent 请求工具权限时，系统 MUST 将会话置为 pending、发出权限请求事件，并等待客户端允许或拒绝；响应后 MUST 恢复或结束该 turn。计划审批 MUST NOT 复用本要求的 `permission_request` / allow / deny 协议，MUST 按 `plan-approval` 能力使用独立的 requested/resolved 事件与 `RespondPlanApproval`；客户端 MUST NOT 把计划审批渲染为普通权限卡。

#### Scenario: [session-chat/permission-blocked] 等待权限时会话待处理

- **WHEN** 运行中的 turn 收到 Agent 的权限请求
- **THEN** 会话状态变为 pending，客户端收到带关联标识的权限请求事件，turn 暂停等待响应

#### Scenario: [session-chat/permission-allowed] 允许后恢复 turn

- **WHEN** 客户端对权限请求返回允许
- **THEN** 会话恢复为 running，turn 继续执行并继续输出事件

#### Scenario: [session-chat/permission-denied] 拒绝后 turn 结束

- **WHEN** 客户端对权限请求返回拒绝
- **THEN** 系统把拒绝结果返回 Agent，并按照该结果结束或继续该 turn，不把拒绝当作允许

#### Scenario: [session-chat/plan-approval-not-permission] 计划审批使用独立协议

- **WHEN** Agent 请求计划审批
- **THEN** 系统发出 `plan.approval.requested` 而不是 `permission.requested`，客户端使用计划卡与 `RespondPlanApproval` 响应

### Requirement: 中断进行中的 turn

客户端 MUST 能中断 running 或 pending 的 turn；中断后该 turn MUST 结束为已取消，会话 MUST 回到 completed，已产生的 durable 事件 MUST 保留。

#### Scenario: [session-chat/interrupt-turn] 中断后回到 completed

- **WHEN** 客户端中断 running 或 pending 会话中的 turn
- **THEN** 该 turn 结束为已取消，会话回到 completed，已有 durable transcript 保留

### Requirement: 运行或待处理中禁止切换 Agent

当会话处于 running 或 pending 时，系统 MUST 拒绝切换 Agent；拒绝 MUST NOT 中断当前 turn。

#### Scenario: [session-chat/running-turn-blocks-agent-switch] 运行中拒绝切换 Agent

- **WHEN** 会话处于 running 或 pending，客户端请求切换 Agent
- **THEN** 系统拒绝该请求，当前 turn 与会话状态保持不变

### Requirement: completed 时允许切换 Agent 并保留历史

当会话处于 completed 时，客户端 MUST 能切换 Agent；切换后 MUST 保留客户端可见的完整 durable transcript，并产生可见的切换标记。

#### Scenario: [session-chat/idle-agent-switch-preserves-history] 已完成切换保留历史

- **WHEN** 会话处于 completed，客户端切换到另一个 Agent
- **THEN** 切换成功，客户端仍可看到切换前的完整 durable transcript，并收到或看到切换标记

### Requirement: 切换 Agent 后移交对话上下文

当用户在 completed 会话中切换到另一个 Agent 时，系统 MUST 在目标 Agent 的首个 turn 前把切换前的完整上下文建立到目标原生会话一次；上下文顺序 MUST 保持，工具/文本 MUST NOT 截断或脱敏；目标 provider 协议对单个字符串字段存在硬上限时，超出上限的工具调用参数与工具结果 MUST 以带显式截断标记和原始长度的有界摘要替代，MUST NOT 输出畸形负载或破坏工具调用与结果的配对。来源 SHOULD 优先源 Agent 的原生导出，否则使用 durable transcript。播种 MUST 按目标适配器规则处理 provider opaque 数据；文本兜底同 provider 保留、跨 provider 剥离。空历史 MUST NOT 产生播种；同一 Agent 原生 resume 可用时 MUST NOT 注入文本 handoff。播种内容 MUST NOT 写入 durable 或客户端可见消息；成功后 MUST NOT 重复播种，失败/取消后 MUST 按可恢复性重试或新建。会话 durable transcript 记录了 Agent CLI 执行的上下文压缩时，移交 MUST 按「压缩后的上下文重建」需求执行，MUST NOT 投递压缩前消息。

#### Scenario: [session-chat/agent-switch-context-handoff] 切换后首个 turn 携带完整历史

- **WHEN** 会话在 completed 从 Agent A 切换到 Agent B，随后启动 turn
- **THEN** Agent B 获得切换前全部用户与助手消息以及本轮用户输入，客户端可见的 durable transcript 保持不变

#### Scenario: [session-chat/agent-switch-oversized-tool-payload] 超长工具负载移交有界化

- **WHEN** 会话从 Agent A 切换到 Agent B，且上下文包含超过目标 provider 单字符串上限的工具调用参数或工具结果
- **THEN** 超出上限的工具调用参数与结果被替换为带截断标记与原始长度的有界摘要，工具调用与结果仍成对且顺序不变，其余上下文不丢失，播种不因超长字段失败

#### Scenario: [session-chat/agent-switch-handoff-once] 移交只发生一次

- **WHEN** 切换后的首个 turn 成功完成，随后启动第二个 turn
- **THEN** 第二个 turn 不再获得切换前的上下文播种

#### Scenario: [session-chat/agent-switch-handoff-empty] 空历史不产生移交文本

- **WHEN** 会话没有实际用户或助手内容（可能只有 Agent 切换标记）时切换 Agent 并启动 turn
- **THEN** 本轮不产生任何上下文播种

#### Scenario: [session-chat/agent-switch-handoff-retry] 失败或取消后重试仍携带历史

- **WHEN** 切换后的首个 turn 失败或被取消，随后重新启动 turn
- **THEN** 新 turn 仍能获得切换前的完整上下文（原生 resume、原生播种或文本 handoff）

#### Scenario: [session-chat/agent-switch-raw-tool-context] 工具调用与结果移交

- **WHEN** 会话从 Agent A 切换到 Agent B，且 A 的上下文包含工具调用/结果
- **THEN** B 的首个 turn 上下文包含工具调用、输出、退出码与文件变更/MCP 结果

#### Scenario: [session-chat/agent-switch-raw-thinking-context] thinking 移交

- **WHEN** 会话从 Agent A 切换到 Agent B，且 A 的上下文包含 reasoning
- **THEN** B 的首个 turn 上下文包含 reasoning 文本/summary；同 provider 保留签名/密文，跨 provider 剥离

#### Scenario: [session-chat/agent-switch-cross-provider-strips-opaque] 跨 provider 剥离

- **WHEN** 会话从 Claude 切换到 Codex
- **THEN** 注入内容不包含 Claude 的 signature、encrypted 或 opaque raw

#### Scenario: [session-chat/agent-switch-same-provider-keeps-opaque] 同 provider 保留

- **WHEN** 新 turn 的目标 provider 与上下文 item 的 provider 相同
- **THEN** 该 item 的 signature/encrypted 按原文保留

#### Scenario: [session-chat/agent-switch-native-seed] 结构化播种一次

- **WHEN** 目标 Agent 支持结构化原生播种
- **THEN** 系统把完整上下文写入目标原生会话一次，后续 turn 只使用原生引用

#### Scenario: [session-chat/agent-switch-bootstrap-invisible] 播种内容不可见

- **WHEN** 系统向目标原生会话播种切换前的上下文
- **THEN** durable transcript 与客户端可见消息中不出现播种包装文本或原生会话 id

#### Scenario: [session-chat/agent-switch-seed-failure-fallback] 播种失败可回退

- **WHEN** 目标原生会话播种失败
- **THEN** 系统发出可观察的失败事件，并按文本 handoff 或新原生会话 + 全量播种继续

### Requirement: 压缩后的上下文重建

当会话的 durable transcript 记录了 Agent CLI 的上下文压缩（无论由用户执行压缩命令还是 CLI 自动触发）后，系统为任何 Agent 重建上下文（跨 Agent 切换播种、原生会话失效后重建、文本或 ACP prompt handoff）时 MUST 只投递最近一次压缩的摘要与其后的消息，MUST NOT 投递压缩前的消息；存在多次压缩时 MUST 只采用最后一次，MUST NOT 复用更早压缩的摘要或消息。压缩标记 MUST 按 CLI 实际压缩发生时的流位置写入：同一 turn 内压缩前已产生的输出 MUST 位于标记之前，压缩后的输出 MUST 位于标记之后并在重建时保留。CLI 提供了压缩摘要时，摘要 MUST 作为投递内容的首部；CLI 的压缩记录存在但未提供可识别摘要（例如自动压缩记录为空或摘要解析失败）时，MUST 以固定占位说明告知此前对话已被压缩且摘要不可用。CLI 持久化存储缺失、不可读或格式无法识别导致无法观察到压缩时 MUST NOT 写入压缩标记，MUST NOT 影响 turn 的完成与输出，重建按无压缩标记处理。压缩标记 MUST NOT 生成客户端可见消息或事件。压缩后只有摘要没有新消息时 MUST 仍视为有内容并正常播种或 handoff；只有占位说明且没有任何消息时 MUST NOT 产生播种或 handoff。没有压缩标记时 MUST 保持既有完整历史移交。上下文重建 MUST NOT 裁剪、改写或删除 durable transcript 与客户端可见历史。

#### Scenario: [session-chat/handoff-after-compact] 压缩后切换只移交摘要与后续

- **WHEN** 会话已记录 Claude 形态的压缩边界与摘要，随后切换到另一 Agent 并启动 turn
- **THEN** 目标 Agent 收到以压缩摘要开头的上下文和压缩后的消息，不含压缩前消息，durable 与客户端可见历史保持完整

#### Scenario: [session-chat/handoff-after-compact-no-summary] 无摘要压缩使用占位说明

- **WHEN** 会话记录了压缩边界但没有可用的压缩摘要，随后需要重建上下文
- **THEN** 目标 Agent 只收到压缩后的消息与摘要不可用的固定占位说明，不含压缩前消息

#### Scenario: [session-chat/handoff-after-compact-text] 文本 handoff 同规则

- **WHEN** 目标 Agent 无原生上下文能力、需要文本 handoff，且会话已记录压缩边界
- **THEN** 文本前缀包含摘要与压缩后消息，不含压缩前原文

#### Scenario: [session-chat/handoff-after-compact-latest] 多次压缩取最后一次

- **WHEN** 会话经历多次上下文压缩后重建上下文
- **THEN** 只使用最后一次压缩的摘要与其后消息，更早的摘要与消息不出现

#### Scenario: [session-chat/handoff-after-compact-summary-only] 只有摘要仍播种

- **WHEN** 压缩后没有新的对话消息，随后切换 Agent
- **THEN** 仍以压缩摘要建立目标上下文

#### Scenario: [session-chat/handoff-after-compact-unchanged-history] 压缩不裁剪 durable

- **WHEN** 系统因压缩边界裁剪上下文重建内容
- **THEN** durable transcript 仍保留压缩前的全部行，客户端可见历史不因重建而变化

#### Scenario: [session-chat/handoff-after-auto-compact] 自动压缩后只移交摘要与标记后消息

- **WHEN** CLI 在一次普通 turn 中途自动压缩并写入压缩标记，同一 turn 在标记前后都有输出，随后切换到另一 Agent 并启动 turn
- **THEN** 目标 Agent 收到摘要与该标记之后的全部输出（含本轮压缩后的回复），不含标记之前的输出与更早消息；durable 保留完整记录，压缩标记不投影为客户端可见消息

#### Scenario: [session-chat/handoff-after-auto-compact-no-summary] 无摘要自动压缩使用占位说明

- **WHEN** CLI 自动压缩记录不包含可识别摘要，随后需要重建上下文
- **THEN** 目标 Agent 只收到摘要不可用的固定占位说明与该标记之后的输出，不含压缩前消息

### Requirement: 结束状态不可逆

会话进入 ended 后 MUST NOT 再启动 turn 或切换 Agent；ended 是终态。

#### Scenario: [session-chat/ended-is-terminal] ended 后拒绝新操作

- **WHEN** 会话已处于 ended，客户端尝试启动 turn 或切换 Agent
- **THEN** 系统拒绝请求，会话保持 ended

### Requirement: Worker 失败可见且会话可恢复

当 Agent worker 崩溃或 turn 执行失败时，系统 MUST 结束该 turn 为失败、将会话恢复为 completed，并向客户端暴露失败原因。

#### Scenario: [session-chat/turn-failure] worker 崩溃后 turn 失败

- **WHEN** Agent worker 在 turn 运行中崩溃
- **THEN** 系统发出该 turn 的失败事件，会话回到 completed，客户端可以读取失败原因并在稍后重试

### Requirement: 运行中允许切换模型与思考强度

会话处于 running 或 pending 时，客户端 MUST 能切换模型与 effort。系统 MUST 按适配器声明的策略即时应用：`live` MUST 在当前 turn 内切换且 MUST NOT 中断；`restart` MUST 取消当前 turn 并以新设置续跑。成功后才写 desired 或由续跑 turn 使用新 desired；无 active turn 时 MUST 只保存 desired，由下一条消息使用。系统 MUST NOT 以“下一轮生效”静默忽略 active turn 的切换请求。

#### Scenario: [session-chat/running-model-switch] 运行中切模型不中断

- **WHEN** 会话处于 running，适配器策略为 live，客户端切换模型或 effort
- **THEN** 当前 turn 继续运行并保持事件连续，后续请求使用新值

#### Scenario: [session-chat/running-model-switch-restart] restart 切换替换当前轮

- **WHEN** 会话处于 running 或 pending，适配器策略为 restart，客户端切换模型或 effort
- **THEN** 旧 turn 被取消，系统以新设置启动续跑 turn，当前任务不丢失

### Requirement: StartTurn 返回 TurnSnapshot

`StartTurn` MUST 返回本轮 TurnSnapshot，并确保本轮事件引用同一快照；快照包含冻结后的模型、effort、route 与解析后的上游信息。

#### Scenario: [session-chat/start-turn-snapshot] 响应与事件快照一致

- **WHEN** 客户端启动 turn
- **THEN** `StartTurn` 响应中的快照与随后 `turn.started` 事件中的快照一致，本轮后续事件不改变快照

### Requirement: Agent 切换前做模型兼容性 preflight

切换 Agent 时，请求携带目标模型时系统 MUST 在目标 Agent 上校验该模型与 effort，并在同一次操作中原子写入 Agent 与 desired 模型/effort；未携带时系统 MUST 检查当前 desired 模型是否可用于目标 Agent。系统 MUST NOT 为完成切换而静默改模型；不兼容时 MUST 拒绝并返回原因。切换与并发模型写入 MUST NOT 使 desired 回退到旧值。

#### Scenario: [session-chat/agent-switch-model-preflight] 不静默改模型

- **WHEN** 客户端在 completed 会话切换到不支持当前模型的 Agent，且未携带目标模型
- **THEN** 系统拒绝切换并说明原因，desired 模型保持不变

#### Scenario: [session-chat/agent-switch-model-atomic] 携带目标模型原子生效

- **WHEN** 客户端在 completed 会话切换到 Agent B，并在同一次请求中携带对 Agent B 可用的模型与 effort
- **THEN** 切换成功，Agent、desired 模型与 effort 一起生效，后续 turn 使用新模型，且不会回退到切换前的模型

#### Scenario: [session-chat/agent-switch-model-atomic-rejected] 目标模型不可用时拒绝

- **WHEN** 客户端切换 Agent 并在同一次请求中携带对目标 Agent 不可用的模型
- **THEN** 系统拒绝切换并返回不可用原因，Agent 与 desired 模型均保持不变

### Requirement: 会话快照不包含消息历史

`CreateSession`、`GetSession`、`ListSessions` 与移动 `get_session` / `list_sessions` 返回的会话快照 MUST 只包含元数据、状态、`title` 与原生上下文元数据（Agent、路由、状态、覆盖水位），MUST NOT 包含消息历史或 native session id。用户消息与助手回复 MUST 只通过 durable 事件提供，客户端 MUST 使用 durable transcript 构建可见历史。

#### Scenario: [session-chat/durable-only-history] 快照只含元数据

- **WHEN** 客户端创建或读取会话
- **THEN** 返回的会话快照包含 `title`、状态、配置与原生上下文元数据，不包含消息数组或 native session id

#### Scenario: [session-chat/native-context-snapshot] 快照暴露原生上下文状态

- **WHEN** 会话存在多个 Agent 账本
- **THEN** 会话快照能标识当前 Agent 的原生上下文状态与覆盖水位，但不包含消息或 native id

### Requirement: 会话标题来自首个用户输入

在用户未显式修改会话名称时，会话 `title` MUST 由首个非空用户输入生成并持久化；生成规则 MUST 取首个非空行、压缩连续空白、按 Unicode code point 截断到 80 个字符。首个用户输入仅包含图片附件、没有文本时，`title` MUST 由首个附件的文件名生成并应用相同的空白压缩与截断规则。后续 turn MUST NOT 改变已生成的标题，MUST NOT 覆盖用户显式修改的名称；尚无用户输入且未显式修改时 `title` MUST 为空，客户端 MUST 以会话 ID 兜底展示。

#### Scenario: [session-chat/session-title] 首条消息生成标题

- **WHEN** 用户在新建会话发送首条非空消息
- **THEN** 会话 `title` 由该消息生成，后续消息不改写标题

#### Scenario: [session-chat/session-title-empty] 空标题由客户端兜底

- **WHEN** 会话尚未发送任何用户消息
- **THEN** 会话 `title` 为空，客户端显示“会话 \<id 前 8 位\>”

#### Scenario: [session-chat/session-title-image-only] 纯图片首条消息使用文件名

- **WHEN** 用户在新建会话首轮只发送图片、没有文本
- **THEN** 会话 `title` 由首个图片文件名生成，后续消息不改写标题

### Requirement: 会话保存 desired 模式

每个会话 MUST 持久化当前期望使用的执行模式 `desiredMode`。创建会话时可指定模式；未指定时 MUST 使用当前 Agent 声明的首个模式。Agent 未声明任何模式时，会话 MUST 不保存模式，MUST NOT 伪造模式值。

#### Scenario: [session-chat/session-mode-default] 未指定时使用 Agent 默认模式

- **WHEN** 客户端为声明了 `default`、`plan` 模式的 Agent 创建会话且未指定模式
- **THEN** 会话持久化的 desired 模式为 `default`

#### Scenario: [session-chat/session-mode-explicit] 创建时指定模式

- **WHEN** 客户端创建会话时指定 `plan`
- **THEN** 会话持久化的 desired 模式为 `plan`，后续 turn 以它为快照基础

#### Scenario: [session-chat/session-mode-none] 无模式 Agent 不保存模式

- **WHEN** 客户端为未声明任何模式的 Agent 创建会话
- **THEN** 会话没有 desired 模式，模式相关控件保持不可用

### Requirement: 模式随 TurnSnapshot 冻结

每个 turn MUST 在开始时冻结本轮生效模式，并包含在 `TurnSnapshot` 中；`StartTurn` 响应、`turn.started` 事件与本轮后续事件 MUST 引用同一份快照。进行中 turn 之后发生的模式变更 MUST NOT 改写该轮已持久化的快照。`live` 模式切换只更新 active turn 的后续请求行为与 live 状态；`restart` 通过新 turn 的冻结快照体现新模式。

#### Scenario: [session-chat/turn-mode-snapshot] 快照包含模式且后续事件一致

- **WHEN** 会话 desired 模式为 `plan`，客户端启动 turn
- **THEN** `StartTurn` 响应与 `turn.started` 的 TurnSnapshot 都包含 `mode = plan`，本轮后续事件不改变该值

#### Scenario: [session-chat/turn-mode-snapshot-live] live 不重写已下发快照

- **WHEN** 运行中的 turn 已完成 `turn.started`，客户端以 live 策略把模式从 default 切到 plan
- **THEN** 该轮已持久化的快照仍为 default，后续请求按 plan 执行，变更事件标记 `effectiveAt = current_turn`

### Requirement: Agent 切换保留或重置模式

completed 会话切换 Agent 时，若目标 Agent 声明当前模式，系统 MUST 保留该模式；否则 MUST 重置为目标 Agent 的首个模式；目标 Agent 未声明模式时 MUST 清空模式。重置 MUST 发出 `session.mode.changed` 事件并标明原因来自 Agent 切换。系统 MUST NOT 以目标 Agent 不支持的模式执行后续 turn。

#### Scenario: [session-chat/agent-switch-mode-kept] 目标支持时保留

- **WHEN** 会话模式为 `plan`，从支持 `plan` 的 Agent 切换到另一个也声明 `plan` 的 Agent
- **THEN** 切换后 desired 模式仍为 `plan`，不产生模式重置事件

#### Scenario: [session-chat/agent-switch-mode-reset] 目标不支持时重置

- **WHEN** 会话模式为 `auto`，切换到未声明 `auto` 但声明了 `default` 的 Agent
- **THEN** desired 模式重置为 `default`，发出带 Agent 切换原因的模式变更事件，切换成功

#### Scenario: [session-chat/agent-switch-no-modes] 目标无模式时清空

- **WHEN** 会话模式为 `plan`，切换到一个未声明任何模式的 Agent
- **THEN** desired 模式被清空，模式变更事件标明变化，后续 turn 不使用模式

### Requirement: 同 Agent 原生会话恢复

当 Agent 支持原生会话时，系统 MUST 持久化其 native session 引用与可恢复状态。同一 Agent 在 Daemon 重启、worker 重建或 turn 失败后 MUST 优先从持久化引用原生 resume；MUST NOT 默认从 durable 行重新物化。成功完成的 turn 与已完成后处理的取消 turn MUST 视为可恢复；失败的 turn MUST 标记为失效，下一次同 Agent turn MUST 新建原生会话并按全量上下文播种。Daemon MAY 在写入用户行与 `turn.started` 之前预检 native resume；仅 rollout 缺失的 `native_thread_missing` 分类允许本轮立即新建原生会话并按全量上下文播种，预检不得产生用户行、失败 turn、重复 usage 或重复 `turn.started`。其他 resume 引用缺失、native session 不属于当前 Agent/路由或读取失败时 MUST 回退到新原生会话 + 全量播种，仍不可用时 MUST 回退到文本 handoff，MUST NOT 伪造续接。

#### Scenario: [session-chat/native-resume-restart] 重启后原生 resume

- **WHEN** 同一 Agent 会话在成功 turn 后 Daemon 重启，用户启动新 turn
- **THEN** 系统携带持久化的 native session 引用原生 resume，不注入文本 handoff

#### Scenario: [session-chat/native-resume-unavailable] 不可恢复时回退 handoff

- **WHEN** native session 不存在、不属于当前 Agent/路由或读取失败
- **THEN** 系统不携带该 resume 引用，改为新原生会话 + 全量播种；仍不可用时按文本 handoff 注入历史

#### Scenario: [session-chat/native-resume-stale] resume 失败后重建

- **WHEN** 原生 resume 调用失败
- **THEN** 账本标记失效，本轮或下一次同 Agent turn 新建原生会话并全量播种

#### Scenario: [session-chat/native-resume-preflight] 预检同轮重建

- **WHEN** Daemon 在普通 turn 写入用户行前预检 native resume，且 rollout 不存在
- **THEN** 本轮直接新建原生会话并全量播种，客户端只看到一次用户消息，不出现 resume 失败的 turn

#### Scenario: [session-chat/native-turn-canceled-covered] 取消 turn 可恢复

- **WHEN** 一个 turn 被取消，且已完成后处理
- **THEN** 该原生会话仍视为可恢复，下一次同 Agent turn 可以 resume

#### Scenario: [session-chat/native-turn-failed-stale] 失败 turn 不可恢复

- **WHEN** 一个 turn 失败
- **THEN** 该原生会话标记失效，下一次同 Agent turn 新建原生会话并全量播种

### Requirement: 原生会话是模型上下文权威

当目标 Agent 支持原生会话时，系统 MUST 以该原生会话作为后续 turn 的模型上下文来源；durable transcript MUST 只用于客户端历史、审计与原生不可用时的兜底。系统 MUST NOT 在原生会话可用时每轮把 durable transcript 渲染成文本注入；原生恢复或转移失败时 MUST 明确回退并暴露可诊断状态。

#### Scenario: [session-chat/native-authority-normal-turn] 普通轮只携带原生引用

- **WHEN** 同一会话在同一 Agent 上成功完成一个 turn 后启动下一个 turn
- **THEN** 适配器收到持久化的原生会话引用与用户原始输入，不收到文本化的历史前缀

#### Scenario: [session-chat/native-authority-restart] 重启后仍走原生会话

- **WHEN** Daemon 在成功 turn 后重启，用户在同一会话启动新 turn
- **THEN** 系统从持久化账本恢复原生会话并继续，不注入文本 handoff

#### Scenario: [session-chat/native-authority-fallback] 原生不可用时可诊断回退

- **WHEN** 原生会话缺失、损坏或无法恢复
- **THEN** 系统按文本 handoff 或新原生会话 + 全量播种继续，并发出客户端可观察的失败/回退状态

### Requirement: 原生会话账本按 Agent 与路由隔离

系统 MUST 为每个 `(会话, Agent, 路由)` 维护独立原生会话账本，记录 native 会话引用、状态与 `covered` 水位。切换 Agent 或路由 MUST NOT 删除其他账本；`covered` 水位 MUST 只在该原生会话确认观察到对应 durable 事件后推进。

#### Scenario: [session-chat/native-ledger-scope] 切换后账本各自保留

- **WHEN** 会话从 Agent A 切换到 Agent B，再切回 Agent A
- **THEN** 两个 Agent 的账本各自保留自己的原生会话引用与覆盖水位

#### Scenario: [session-chat/native-ledger-coverage] 水位按终态推进

- **WHEN** turn 成功完成或取消并完成后处理
- **THEN** 对应账本的覆盖水位推进到当前 durable 末位；失败 turn MUST NOT 推进水位

#### Scenario: [session-chat/native-ledger-invalidated] 恢复失败标记失效

- **WHEN** 原生会话恢复失败
- **THEN** 账本标记为失效，下一次同键 turn 新建原生会话并按全量上下文播种

### Requirement: 切回已用 Agent 恢复原会话并只注入增量

切回之前使用过的 Agent 时，系统 MUST 恢复该 Agent 在该路由下的原生会话，并只注入 `covered` 水位之后的 durable 事件；MUST 排除该原生会话自身产出的行；MUST NOT 重复注入完整历史。增量注入成功后 MUST 推进 `covered` 水位；失败 MUST 标记为失效并按新原生会话 + 全量上下文处理。

#### Scenario: [session-chat/switch-back-resume] 切回恢复旧原生会话

- **WHEN** 会话从 Agent A 切到 Agent B 运行若干 turn，再切回 Agent A 并启动 turn
- **THEN** Agent A 恢复其原有原生会话，而不是新建会话或注入完整历史

#### Scenario: [session-chat/switch-back-delta] 只注入增量

- **WHEN** 切回 Agent A 时 B 已产生新的 turn
- **THEN** 注入内容只包含 A 的覆盖水位之后由 B 产生的对话，且不包含 A 自己此前已覆盖的行

#### Scenario: [session-chat/switch-back-delta-once] 增量只注入一次

- **WHEN** 切回 Agent A 的增量注入成功后又连续启动多个 turn
- **THEN** 后续 turn 不再重复注入该增量

#### Scenario: [session-chat/switch-back-failed-turn] 增量注入失败

- **WHEN** 切回 Agent A 的增量注入失败
- **THEN** 账本标记失效，下一次同 Agent turn 新建原生会话并全量播种，不重试旧会话

### Requirement: ListSessionCommands 会话级命令目录

Daemon MUST 提供 `SessionService.ListSessionCommands`，按会话返回当前 Agent 真实声明的斜杠命令。会话不存在时 MUST 返回 NotFound；其余探测失败、超时或能力缺失 MUST 以 `state` + `code` + `detail` 返回，MUST NOT 抛 RPC 错误。请求 MUST 不修改会话状态、MUST NOT 写入事件、MUST NOT 更新会话更新时间或标题。会话 ended 时 MUST 返回 `unavailable/session_ended` 且 MUST NOT 创建 worker。会话 running/pending 时 MUST 只读 adapter 缓存（`cachedOnly`）；adapter 有静态内建命令目录时 MUST 返回该目录，既无缓存也无静态目录时返回 `unavailable/turn_running`。会话 completed 时 MAY 探测。同一会话的并发请求 MUST 去重。

#### Scenario: [session-chat/list-session-commands] 命令目录 RPC

- **WHEN** 客户端对 completed 会话调用 ListSessionCommands
- **THEN** 返回当前 Agent 的命令列表与状态，会话状态、事件与更新时间保持不变

#### Scenario: [session-chat/list-session-commands-running] 运行中只读缓存

- **WHEN** 会话 running，adapter 既无命令缓存也无静态内建命令目录
- **THEN** 返回 `unavailable/turn_running`，不启动新探测进程

#### Scenario: [session-chat/list-session-commands-static] 运行中返回静态目录

- **WHEN** 会话 running，adapter 有静态内建命令目录但尚未缓存自定义 prompt
- **THEN** 返回内建命令目录，不启动新探测进程

### Requirement: 斜杠输入原样传递

Daemon MUST 把用户输入的 `/name args` 原样放入 `TurnInput.input`，MUST NOT 解析、改写或执行该文本；命令是否被 CLI 执行由对应 adapter/CLI 决定。首个非空用户输入为斜杠命令时 MUST NOT 用它生成会话标题；后续普通消息仍可按既有规则生成标题。

#### Scenario: [session-chat/slash-passthrough] 原样传递

- **WHEN** 用户发送 `/compact`
- **THEN** adapter 收到的 `TurnInput.input` 为 `/compact`，会话不因该输入生成 `/compact` 标题

### Requirement: 项目资源删除移除会话

用户显式删除项目并选择删除 AgentGo 关联资源时，该项目绑定的会话 MUST 可被删除，包括已处于 ended 的会话。删除 MUST 视为资源清理而非会话状态转换，且 MUST NOT 影响其他项目的会话。

#### Scenario: [session-chat/project-purge-removes-ended] 删除项目资源移除 ended 会话

- **WHEN** 用户删除项目并选择删除 AgentGo 关联资源，项目下存在 ended 会话
- **THEN** 该会话及其历史被删除，其他项目的会话不受影响

### Requirement: 命令目录的 route 解析与模型可用性解耦

Daemon MUST 独立解析 `ListSessionCommands` 的 route，MUST NOT 因模型不可用、登录态门禁或凭据缺失把整个目录降级为 `error/probe_failed`。模型不可用时 Daemon MUST 优先返回 adapter 的真实 turn 缓存，MAY 返回 adapter 自身的精确降级。unknown/retired 模型 MUST 只读 adapter 缓存，无缓存时返回 `unavailable/model_retired`，MUST NOT 以未知 route 启动探测。

#### Scenario: [session-chat/list-session-commands-unavailable-model] 模型不可用仍返回目录

- **WHEN** 会话模型因未登录而不可用，但 adapter 已有真实 turn 产生的命令缓存
- **THEN** ListSessionCommands 返回该缓存，不返回 Daemon 生成的 `probe_failed`

#### Scenario: [session-chat/list-session-commands-retired-model] 未知模型只读缓存

- **WHEN** 会话引用的模型已从目录中移除
- **THEN** Daemon 只向 adapter 请求缓存（`cachedOnly`），无缓存时返回 `unavailable/model_retired`，不启动探测进程

### Requirement: 网关命令探测凭据

local gateway 会话在模型可用且内嵌网关可用时，Daemon MUST 为命令探测签发短期网关凭据，并在探测结束后立即 revoke。探测 MUST NOT 写事件、修改会话状态或更新时间。

#### Scenario: [session-chat/list-session-commands-gateway-token] 网关探测凭据

- **WHEN** 客户端对 local gateway 会话在 completed 时请求命令目录，且模型可用
- **THEN** Daemon 向 adapter 传入短期网关凭据，请求结束后该凭据立即失效；会话状态、事件与更新时间保持不变

### Requirement: 本地命令 transcript 规范化

Daemon/客户端的 transcript 投影 MUST 识别 Claude 本地斜杠命令信封：`user` 的 `<local-command-caveat>` 行 MUST NOT 生成客户端可见 item；`user` 的 `<command-name>`/`<command-message>`/`<command-args>` 行 MUST 归一化为用户文本 `/name args` 并携带结构化命令元数据；`system` 的 `local_command` stdout MUST 挂接到最近一条本地命令并清理 ANSI，空输出 MUST NOT 展示。原始 durable 行/native 上下文 MUST 保持不变。非完整信封的普通文本 MUST 原样保留。

#### Scenario: [session-chat/local-command-projection] 三条记录归一化为一条命令

- **WHEN** durable transcript 重放 caveat、`/clear` 命令与空 stdout 三条记录
- **THEN** 可见 transcript 只包含一条文本为 `/clear` 的本地命令用户消息，不出现 XML 标签或 caveat

#### Scenario: [session-chat/local-command-output] 输出挂接与清理

- **WHEN** `/compact` 的 system `local_command` stdout 含 ANSI 颜色码
- **THEN** 清理后的输出显示在该命令消息上，原始 durable 行不变

#### Scenario: [session-chat/local-command-fail-open] 普通文本不受影响

- **WHEN** 用户消息正文包含 `<command-name>` 字样但不是完整信封
- **THEN** transcript 保持原文，不解析为命令

### Requirement: 本地命令 handoff 渲染

文本 handoff MUST 使用归一化后的本地命令文本，MUST NOT 把 XML 信封原样带给目标 Agent；存在命令输出时 MAY 以可读文本附带。

#### Scenario: [session-chat/local-command-handoff] handoff 不含标签

- **WHEN** 跨 Agent 文本 handoff 包含一条 `/compact` 本地命令
- **THEN** handoff 文本出现 `/compact` 与其可读输出，不出现 `<command-name>` 等标签

### Requirement: Daemon-synthesis 本地命令投影

对 `daemon-synthesis` adapter，Daemon MUST 把命令轮的用户行写为可投影为 LocalCommand 的 command envelope，MUST NOT 写成普通用户文本。Adapter 的本地命令事件 MUST 被合成为 `system/local_command` durable 行并挂接到最近一条本地命令；输出 MUST NOT 被 XML envelope 误解析，空输出 MUST NOT 写入行，错误输出 MUST 携带可投影的错误元数据。没有命令意图的 turn MUST 忽略本地命令事件，MUST NOT 挂接到上一轮。

#### Scenario: [session-chat/synth-local-command] 命令用户行与输出

- **WHEN** Codex daemon-synthesis 会话执行 `/pwd` 并返回本地命令输出
- **THEN** durable transcript 投影为一条 `/pwd` 本地命令，输出挂接在该命令上

#### Scenario: [session-chat/synth-local-command-error] 错误输出

- **WHEN** Codex 本地命令以 `command_invalid_argument` 失败
- **THEN** 投影出的本地命令携带可读错误输出与错误元数据，turn 仍为 completed

#### Scenario: [session-chat/synth-local-command-no-output] 空输出

- **WHEN** adapter 发出空输出的本地命令事件
- **THEN** Daemon 不写入 `system/local_command` 行，transcript 只显示命令本身

### Requirement: 命令轮的上下文投递方式

Daemon MUST 按 Adapter 的原生播种策略决定命令轮的上下文投递：`native-jsonl`/`native-inject` 为 `out-of-band`，`acp-prompt` 为 `prompt`，`none` 或无原生能力为 `text`。命令轮 MUST 被接受，MUST NOT 因待移交上下文返回 `failed_precondition`。Daemon MUST 保持 `TurnInput.input` 为原始 `/name args`，并设置 `TurnInput.command = true`。

#### Scenario: [session-chat/slash-command-out-of-band] out-of-band 命令首轮

- **WHEN** 用户切换到支持 out-of-band 播种的 Agent 后第一条消息是 `/init`，且存在待移交历史
- **THEN** turn 正常执行，Adapter 收到上下文 bundle 与 `command=true`，prompt 仍是 `/init`

#### Scenario: [session-chat/slash-command-deferred] prompt 投递延后

- **WHEN** 用户切换到 ACP Agent 后第一条消息是 `/compact`，且存在待移交历史
- **THEN** turn 正常执行，Adapter 不收到上下文；`turn.started.context.mode` 为 `deferred` 并记录待补区间

#### Scenario: [session-chat/slash-command-text-deferred] 文本移交同样延后

- **WHEN** Adapter 无原生能力，命令轮原本需要文本 handoff
- **THEN** 命令不带前缀执行，worker 不被标记为已建立上下文；下一条普通消息收到完整文本 handoff

### Requirement: 命令轮的延后移交

`prompt`/`text` 投递且需要上下文时，Daemon MUST NOT 注入上下文、MUST NOT 创建 native transfer、MUST NOT 推进 `coveredThroughSeq`。deferred turn MUST 在 `turn.started.context` 记录 `mode=deferred`、`delivery` 与 `fromSeq/throughSeq`。随后第一条非命令 turn MUST 补交从旧水位到当前 head 的完整历史（含 deferred turn）；连续 deferred 命令 MUST 合并为一次补交。

#### Scenario: [session-chat/slash-command-deferred-repeat] 连续命令合并补交

- **WHEN** 切换后连续发送多条命令，期间没有普通消息
- **THEN** 每条命令都不携带上下文、不创建 transfer、coverage 不变；下一条普通消息只补交一次完整区间

#### Scenario: [session-chat/slash-command-deferred-canceled] 延后轮取消

- **WHEN** deferred 命令被取消
- **THEN** coverage 不推进、账本不置 stale；下一条普通消息仍补交待处理区间

#### Scenario: [session-chat/slash-command-deferred-failed] 延后轮失败

- **WHEN** deferred 命令失败
- **THEN** 账本置 stale；下一条普通消息新建原生会话并全量播种，不丢历史

### Requirement: 重置命令

Adapter MAY 在原生上下文能力中声明 `resetCommands`（不含前导 `/`），例如 Claude 的 `clear` 或 Codex 的 `clear`/`new`。Daemon MUST 只对无参数的裸命令应用重置语义，MUST NOT 按命令名自行推断。重置 MUST 跳过上下文注入与 transfer；completed 后 MUST 把账本推进到当前 head；canceled/failed MUST 置 stale 且 MUST NOT 推进 coverage。

#### Scenario: [session-chat/slash-reset-completed] 重置完成

- **WHEN** 切换到声明了 `clear` 的 Agent 后第一条消息是 `/clear`
- **THEN** turn 不携带上下文、不创建 transfer；completed 后 `coveredThroughSeq` 等于当前 head，下一轮原生续接且不再补交清空前历史

#### Scenario: [session-chat/slash-reset-incomplete] 重置未完成

- **WHEN** 重置命令被取消或失败
- **THEN** 账本置 stale，下一轮从 durable 全量重建，不静默丢弃历史

#### Scenario: [session-chat/slash-reset-new] Codex /new 重置

- **WHEN** Codex adapter 声明 `new` 为 resetCommands，用户发送裸 `/new`
- **THEN** turn 不携带上下文，完成后账本推进到当前 head，下一轮续接新原生线程

### Requirement: 命令轮移交失败

当命令轮的 `out-of-band` 上下文投递失败，且 Adapter 的文本回退会改变命令语义时，Adapter MUST 以 `context_handoff_failed` 失败，MUST NOT 把上下文拼到命令 prompt 前，MUST NOT 发送被污染的命令。Adapter 自行展开命令、文本回退不改变命令语义时（Codex 自定义 prompt）MAY 继续使用文本回退。

#### Scenario: [session-chat/slash-command-handoff-failure] 移交失败 fail-closed

- **WHEN** 命令轮的原生播种/注入失败，且文本回退会把 `/name` 变成普通文本
- **THEN** 该 turn 以 `context_handoff_failed` 失败，客户端看到可读错误，命令没有被改写后发出

### Requirement: 会话按最后用户消息时间排序

每个会话 MUST 持久化 `lastUserMessageAt`（Unix 毫秒），创建时 MUST 等于创建时间。仅被接受的 `StartTurn` MUST 用该次提交时间更新；重复 `clientTurnId`、会话非 completed 或其他校验失败 MUST NOT 更新；turn 完成、权限、模型/强度/模式/Agent 切换与结束会话 MUST NOT 更新。`ListSessions` 与 `ListProjectSessions` MUST 按 `lastUserMessageAt` 倒序返回，相同值按 `createdAt` 倒序、会话 ID 升序稳定排序。

#### Scenario: [session-chat/last-user-message-init] 创建时初始化

- **WHEN** 客户端创建会话并读取会话快照
- **THEN** `lastUserMessageAt` 等于 `createdAt`，并出现在 `CreateSession`、`GetSession` 与 `ListSessions` 的返回中

#### Scenario: [session-chat/last-user-message-advance] 接受提交时推进

- **WHEN** completed 会话接受一次新的 `StartTurn`
- **THEN** `lastUserMessageAt` 更新为该次请求的接受时间并持久化

#### Scenario: [session-chat/last-user-message-rejected] 拒绝提交不推进

- **WHEN** 使用相同 `clientTurnId` 重复提交，或会话非 completed 时提交
- **THEN** 请求被拒绝，`lastUserMessageAt` 保持原值

#### Scenario: [session-chat/last-user-message-metadata-only] 元数据变更不推进

- **WHEN** turn 完成、权限变化、模型/强度/模式/Agent 切换或结束会话导致 `updatedAt` 变化
- **THEN** `lastUserMessageAt` 保持不变

#### Scenario: [session-chat/session-list-order] 全局列表顺序

- **WHEN** 客户端请求 `ListSessions` 且存在多个最后用户消息时间不同的会话
- **THEN** 会话按 `lastUserMessageAt` 倒序返回；时间相同时按 `createdAt` 倒序、会话 ID 升序稳定排序

#### Scenario: [session-chat/project-session-list-order] 项目列表顺序

- **WHEN** 客户端按项目请求会话列表
- **THEN** 只返回该项目会话，并使用与全局列表相同的排序规则

### Requirement: StartTurn 绑定图片附件

`StartTurnRequest` MUST 接受本会话已提交的 `attachment_ids`；Daemon MUST 校验每个 ID 属于该会话，并把附件元数据绑定到本轮 `turn.started`。附件字节 MUST NOT 进入 turn 请求或 durable 事件。纯图片轮次 MUST 允许空 `input`，但没有任何文本且没有附件时 MUST 拒绝。相同 `clientTurnId` 的重试 MUST 返回同一 turn，且 MUST NOT 重复绑定或复制附件。

#### Scenario: [session-chat/start-turn-binds-images] 图片附件绑定到 turn

- **WHEN** 客户端用已提交图片的 `attachment_ids` 调用 `StartTurn`，且 `input` 为空
- **THEN** 返回的 turn 与 `turn.started` 引用该附件，turn 正常启动

#### Scenario: [session-chat/start-turn-unknown-attachment] 拒绝未知或跨会话附件

- **WHEN** `StartTurn` 携带不存在或属于其他会话的 `attachment_id`
- **THEN** Daemon 拒绝该请求且不创建 turn

#### Scenario: [session-chat/start-turn-empty-rejected] 空文本且无附件被拒绝

- **WHEN** `StartTurn` 的 `input` 为空且没有 `attachment_ids`
- **THEN** Daemon 拒绝该请求且不创建 turn

#### Scenario: [session-chat/start-turn-attachment-idempotent] 重复 clientTurnId 不重复绑定

- **WHEN** 客户端用相同 `clientTurnId` 和相同附件重复调用 `StartTurn`
- **THEN** 返回同一 turn，附件只绑定一次

### Requirement: 命令轮不接受图片附件

当输入被识别为斜杠命令（首个 token 以 `/` 开头且命令位于 prompt 首位）且携带 `attachment_ids` 时，Daemon MUST 在创建 turn 前拒绝，并返回 `attachments_not_supported_for_command`；MUST NOT 改写命令文本，MUST NOT 在命令前插入附件提示。客户端 MUST 保留输入与附件缩略图。

#### Scenario: [session-chat/command-with-images-rejected] 斜杠命令携带图片被拒绝

- **WHEN** 用户输入 `/review` 并附加一张图片后发送
- **THEN** Daemon 返回 `attachments_not_supported_for_command`，不创建 turn，客户端保留输入和缩略图

### Requirement: 永久删除会话

Daemon MUST 提供按会话 ID 永久删除单个会话的操作。删除 MUST 清除会话记录、消息事件、turn、权限、用量、模型请求与原生上下文数据，并删除 AgentGoHome 下该会话的工作区、附件与 Agent 缓存目录及项目 `.agentgo/uploads/<sessionId>`；MUST 保留项目目录、worktree 与 AgentGoHome 之外的原生文件。删除 MUST 视为资源清理而非状态转换，MUST NOT 发出 `session.ended`。

#### Scenario: [session-chat/delete-session-purges] 永久删除会话数据

- **WHEN** 客户端删除一个已完成或已结束的会话
- **THEN** 会话记录、消息、turn、权限、用量、模型请求、原生上下文与 AgentGoHome 下会话目录被删除，项目目录、worktree 与 AgentGoHome 外文件保留，`GetSession`、`ListSessions`、`ListSessionEvents` 与新事件订阅均不再返回该会话

#### Scenario: [session-chat/delete-session-not-found] 会话不存在

- **WHEN** 客户端删除不存在的会话
- **THEN** 返回 NotFound，且不产生任何删除副作用

#### Scenario: [session-chat/delete-session-busy] 会话忙碌时拒绝删除

- **WHEN** 会话存在进行中的 turn、starting turn、正在打开的 worker 或待响应权限
- **THEN** 返回 FailedPrecondition，会话、事件与目录保持不变

#### Scenario: [session-chat/delete-session-in-progress] 删除进行中拒绝重复删除

- **WHEN** 同一会话已有删除操作进行中，客户端再次请求删除
- **THEN** 返回 FailedPrecondition，已开始的删除继续完成，会话在删除完成前仍不可被其他操作修改

### Requirement: 图片附件限额约束

Daemon MUST 接受本地会话的图片附件。每轮 MUST 最多 4 张、单张 MUST 不超过 100 MiB，且 MUST 只接受 PNG/JPEG/GIF/WebP；超限或类型不符 MUST 返回可诊断错误，MUST NOT 创建 turn。

#### Scenario: [session-chat/images-limit-exceeded] 超过数量或大小被拒绝

- **WHEN** 单轮提交 5 张图片或单张超过 100 MiB
- **THEN** Daemon 拒绝该轮并返回可诊断错误，不创建 turn

#### Scenario: [session-chat/image-type-rejected] 不支持的类型被拒绝

- **WHEN** 提交的不是 PNG/JPEG/GIF/WebP（例如 SVG）
- **THEN** Daemon 拒绝该附件并返回可诊断错误

### Requirement: 修改会话名称

客户端 MUST 能通过 `SetSessionTitle` 显式修改会话名称并持久化。名称 MUST 复用自动标题的规范化规则：压缩连续空白、trim、按 Unicode code point 截断到 80；规范化后为空 MUST 以 `invalid_argument` 拒绝，且 MUST NOT 写入。修改成功 MUST 返回更新后的会话快照，并发出一条包含新名称的 durable `session.updated`；与当前名称相同 MUST 幂等返回成功，MUST NOT 更新 `updatedAt` 或发出重复事件。修改 MUST 在 completed、running、pending 与 ended 会话上可用，MUST NOT 改变会话状态、MUST NOT 中断进行中的 turn、MUST NOT 更新 `lastUserMessageAt`。显式修改的名称 MUST NOT 被后续 turn 覆盖。

#### Scenario: [session-chat/rename-session] 修改名称并持久化

- **WHEN** 用户把一个已完成会话的名称改为新值，随后启动新一轮 turn
- **THEN** 会话快照、列表与后续读取返回新名称，后续 turn 不覆盖它，事件流出现载荷含新名称的 `session.updated`

#### Scenario: [session-chat/rename-session-normalize] 名称按规则规范化

- **WHEN** 客户端提交含连续空白、首尾空白或超过 80 个 code point（含 emoji）的名称
- **THEN** 系统持久化并返回压缩空白、trim、按 code point 截断后的名称

#### Scenario: [session-chat/rename-session-empty] 空名称被拒绝

- **WHEN** 客户端提交空字符串或仅空白的名称
- **THEN** 系统返回 `invalid_argument`，会话名称与 `updatedAt` 保持不变

#### Scenario: [session-chat/rename-session-idempotent] 相同名称幂等

- **WHEN** 客户端提交与当前名称规范化后相同的名称
- **THEN** 系统返回成功，`updatedAt` 不变且不产生新的 `session.updated`

#### Scenario: [session-chat/rename-session-running] 运行中可修改

- **WHEN** 会话处于 running 或 pending 时客户端修改名称
- **THEN** 名称更新，当前 turn 继续运行，会话状态不变

#### Scenario: [session-chat/rename-session-ended] ended 会话可修改

- **WHEN** 客户端修改一个 ended 会话的名称
- **THEN** 名称更新，会话仍为 ended，且不产生 turn

### Requirement: 运行中追加用户消息（Steering）

当会话处于 running 或 pending 且存在 active turn 时，客户端 MUST 能通过 `SteerTurn` 向该 turn 追加一条普通文本消息；系统 MUST 在同一 turn 内把消息投递给 Agent，MUST NOT 创建新 turn，MUST NOT 改变 turn 标识或会话状态。系统 MUST 在消息被接受后写入一条 durable 用户行，并按接受顺序投递。相同 `clientMessageId` 的重复请求 MUST 返回同一结果，MUST NOT 重复投递或重复写行。当不存在 active turn、Agent 未声明 steering、当前 turn 是命令 turn、输入为空或为斜杠命令、或该 turn 正在结束/已结束时，系统 MUST 以 `failed_precondition` 拒绝；拒绝 MUST NOT 写入 durable 行，MUST NOT 改变 turn 或会话状态。steering 在权限等待（pending）期间同样可用，MUST NOT 自动响应或取消未决权限请求。

#### Scenario: [session-chat/steer-running-turn] 运行中注入消息

- **WHEN** 会话处于 running 且存在 active turn，客户端以非空普通文本调用 `SteerTurn`
- **THEN** 系统接受请求，turn 标识与会话状态不变，Agent 在当前 turn 内收到该消息，durable 新增一条对应用户行

#### Scenario: [session-chat/steer-client-message-idempotent] 重复请求幂等

- **WHEN** 客户端以相同 `clientMessageId` 重复调用 `SteerTurn`
- **THEN** 系统返回同一 `turn_id` 与 `message_id`，只投递一次并只写一条用户行

#### Scenario: [session-chat/steer-no-active-turn] 无 active turn 拒绝

- **WHEN** 会话已完成或 active turn 已结束，客户端调用 `SteerTurn`
- **THEN** 系统以 `failed_precondition` 拒绝，不写用户行，会话状态不变

#### Scenario: [session-chat/steer-unsupported-agent] Agent 不支持时拒绝

- **WHEN** 当前 Agent 未声明 steering，客户端调用 `SteerTurn`
- **THEN** 系统以 `failed_precondition` 拒绝，不投递，不写用户行

#### Scenario: [session-chat/steer-command-turn] 命令 turn 拒绝

- **WHEN** 当前 active turn 是斜杠命令 turn，客户端调用 `SteerTurn`
- **THEN** 系统以 `failed_precondition` 拒绝，不投递，不写用户行

#### Scenario: [session-chat/steer-pending-turn] 权限等待中注入

- **WHEN** 会话处于 pending 且存在等待响应权限请求的 active turn，客户端以普通文本调用 `SteerTurn`
- **THEN** 系统接受并投递消息，会话保持 pending，未决权限请求仍保持待处理

### Requirement: Steering 投递失败不写 durable 行

当 Provider 拒绝把 steering 消息并入 active turn（turn 已结束、app-server 拒绝、worker 不可用等）时，Daemon MUST 以 `failed_precondition` 拒绝该 `SteerTurn`，MUST NOT 写入 durable 用户行，MUST NOT 改变 turn 或会话状态。相同 `clientMessageId` 的失败请求 MUST NOT 被记为已接受。

#### Scenario: [session-chat/steer-not-delivered] Provider 拒绝投递

- **WHEN** Daemon 的 active turn 仍存在，但 `worker.steer()` 抛错
- **THEN** `SteerTurn` 返回 `failed_precondition`，不写 durable 用户行，turn 与会话状态保持不变

### Requirement: SetSessionMode 即时生效

`SetSessionMode` MUST 只接受当前 Agent 声明的模式。无 active turn 时成功 MUST 更新 desired 并返回 `effectiveAt = next_turn`。存在 active turn 时，系统 MUST 按适配器策略即时应用：`live` 成功后才写 desired，返回 `effectiveAt = current_turn`、`strategy = live` 与 `turnId`，MUST NOT 中断当前 turn；`restart` MUST 取消当前 turn 并以新模式续跑，返回 `effectiveAt = current_turn`、`strategy = restart` 与新 `turnId`。失败时 MUST 返回可诊断错误；live 失败 MUST NOT 写 desired，restart 失败语义由续跑要求规定。相同模式重复提交 MUST 幂等，不产生重复变更事件；Agent 未声明模式或模式未知时 MUST 拒绝。

#### Scenario: [session-chat/set-mode-live] 运行中即时切换模式

- **WHEN** 会话有 active turn，适配器策略为 live，客户端从 default 切换到 plan
- **THEN** 当前 turn 不中断，后续请求按 plan 执行，desired 与 live 模式更新，reply 返回 current_turn/live

#### Scenario: [session-chat/set-mode-restart] 运行中重启当前轮切换模式

- **WHEN** 会话有 active turn，适配器策略为 restart，客户端切换到 plan
- **THEN** 旧 turn 取消，系统以 plan 快照启动续跑 turn，续跑 turn 的 provider 输出写入 durable transcript 且不新增重复用户行，reply 返回 current_turn/restart 与新 turnId

#### Scenario: [session-chat/set-mode-live-failure] live 失败不写 desired

- **WHEN** live 适配器拒绝或控制调用失败
- **THEN** 系统返回错误，desired 与当前运行模式保持不变，客户端可回滚选择

#### Scenario: [session-chat/set-mode-restart-failure] restart 启动失败保留新 desired

- **WHEN** 旧 turn 已中断但续跑 turn 启动失败
- **THEN** 系统返回可诊断错误，desired 保持新模式，当前没有 active turn，客户端不显示切换提示

#### Scenario: [session-chat/set-mode-no-active-turn] 无 active turn 写 desired

- **WHEN** 会话没有 active turn，客户端设置模式
- **THEN** 系统保存 desired 并返回 `effectiveAt = next_turn`

#### Scenario: [session-chat/set-mode-invalid] 拒绝未知模式

- **WHEN** 客户端提交当前 Agent 未声明的模式
- **THEN** 系统拒绝请求，desired 模式保持不变

#### Scenario: [session-chat/set-mode-same-value] 相同值幂等

- **WHEN** 客户端重复提交当前已生效的模式
- **THEN** 系统返回相同结果，不产生重复的模式变更事件

#### Scenario: [session-chat/set-mode-no-modes] 无模式 Agent 拒绝设置

- **WHEN** 当前 Agent 未声明任何模式，客户端请求设置模式
- **THEN** 系统拒绝请求，会话 desired 模式保持为空

### Requirement: restart 切换以续跑 turn 继续当前任务

当适配器策略为 restart 且需要应用新模式/模型/effort 时，系统 MUST 取消当前 turn，并以 synthetic continuation input 启动新 turn，MUST NOT 要求用户重新发送消息。续跑 turn MUST 使用新的 desired 生成快照，MUST 复用原 turn 的 native 上下文（Agent 支持时），MUST NOT 写入重复的 durable 用户行；续跑 turn 的 provider 输出 MUST 写入 durable transcript。旧 turn 已产生的部分输出 MUST 保留并带取消标记；续跑失败 MUST 返回可诊断错误。restart 期间到达的并发切换 MUST 合并到最新目标，避免重复重启。

#### Scenario: [session-chat/restart-continuation] 续跑不重复用户行

- **WHEN** restart 切换触发续跑
- **THEN** durable 只保留原用户行，新 turn 携带新快照与新的 turnId，旧 turn 的部分输出仍在 transcript 中

#### Scenario: [session-chat/restart-cancels-pending] 重启取消未决请求

- **WHEN** 当前 turn 正在等待权限或计划审批时触发 restart
- **THEN** 未决请求被取消并发出 canceled 结果，旧 turn 结束，续跑 turn 启动

#### Scenario: [session-chat/restart-switch-coalesced] 连续切换合并

- **WHEN** restart 尚未完成时客户端连续切换模式或模型
- **THEN** 系统只以最后一个目标启动一次续跑，不产生多个并行的续跑 turn

### Requirement: RespondPlanApproval 响应计划审批

`RespondPlanApproval` MUST 接受 `session_id`、`approval_id`、`option_id` 与可选 `feedback`。系统 MUST 校验会话归属、审批存在且为 pending、选项属于该审批、feedback 选项携带非空反馈；任一校验失败 MUST 返回 `failed_precondition`，MUST NOT 改变审批或会话状态。成功时 MUST 返回 accepted 与实现轮或当前 turn 的 `turn_id`；相同审批的重复响应 MUST 幂等返回相同结果，MUST NOT 重复发 resolved 或重复启动 turn。

#### Scenario: [session-chat/plan-approval-rpc] 响应计划审批

- **WHEN** 客户端对 pending 审批提交合法 option id
- **THEN** 系统接受请求，in-turn 继续当前 turn 或 post-turn 启动实现轮，并返回对应 turn_id

#### Scenario: [session-chat/plan-approval-unknown] 未知审批拒绝

- **WHEN** 客户端提交不存在的 approval_id，或 approval 不属于该会话
- **THEN** 系统以 `failed_precondition` 拒绝，不改变任何状态

#### Scenario: [session-chat/plan-approval-superseded] 已取代审批拒绝

- **WHEN** 客户端响应已被新 turn 取代、已取消或已 resolved 的审批
- **THEN** 系统以 `failed_precondition` 拒绝，不启动实现轮

#### Scenario: [session-chat/plan-approval-response-idempotent] 重复响应幂等

- **WHEN** 客户端对同一审批重复提交相同选项
- **THEN** 系统返回相同结果，只发一次 resolved，只启动一次实现轮

### Requirement: 计划审批触发实现轮

当 post-turn 计划审批被批准时，系统 MUST 先把 desired 模式切到选项的 `targetMode`，再以 synthetic input 启动实现轮；实现轮 MUST 标记为 continuation，MUST NOT 写入新的 durable 用户行。in-turn 审批批准 MUST 在当前 turn 内继续，MUST NOT 另起 turn；feedback/reject MUST NOT 启动实现轮。实现轮启动失败 MUST 返回可诊断错误并把审批标记为 error。

#### Scenario: [session-chat/plan-approval-implementation-turn] 批准后启动实现轮

- **WHEN** post-turn 审批被批准
- **THEN** 会话以目标模式启动实现轮，`turn.started` 快照包含新模式，durable 不新增用户行

#### Scenario: [session-chat/plan-approval-in-turn-continues] 就地批准不另起轮

- **WHEN** in-turn 审批被批准
- **THEN** 当前 turn 继续执行，不产生第二个 turn，状态从 pending 恢复为 running

#### Scenario: [session-chat/plan-approval-start-supersedes] 新 turn 取代 post-turn 审批

- **WHEN** post-turn 审批 pending 时客户端启动新 turn
- **THEN** 系统先把审批标记 superseded 并发 resolved，再启动新 turn

### Requirement: StartTurn 工作目录可用性预检

绑定项目（含 worktree）的会话在 `StartTurn` 受理前 MUST 校验会话工作目录当前仍是可访问目录；目录不存在、不是目录或无访问权限时 MUST 以 `failed_precondition` 拒绝，错误消息 MUST 包含不可用原因与绝对路径，且 MUST NOT 创建 turn、写入用户行或任何事件、更新 `lastUserMessageAt` 或改动 native 上下文账本。未绑定项目的会话使用 Daemon 自管工作目录，缺失时 MUST 按需创建并正常受理。

#### Scenario: [session-chat/start-turn-workspace-unavailable] 工作目录不可用时拒绝发送

- **WHEN** 会话绑定的项目目录已被移动或删除，客户端调用 `StartTurn`
- **THEN** 返回 `failed_precondition`，错误消息包含不可用原因与会话工作目录绝对路径；不产生 turn、用户行、`turn.started`、`turn.failed`，会话状态与 `lastUserMessageAt` 不变，native 上下文账本不变

#### Scenario: [session-chat/start-turn-workspace-restored] 目录恢复后可发送

- **WHEN** 同一会话的目录恢复到原路径后客户端再次调用 `StartTurn`
- **THEN** Daemon 正常创建 turn 并开始执行，会话不再返回工作目录不可用错误

#### Scenario: [session-chat/start-turn-managed-workspace] 自管工作目录按需创建

- **WHEN** 未绑定项目的会话工作目录尚不存在，客户端调用 `StartTurn`
- **THEN** Daemon 创建该会话工作目录并正常受理本轮，不返回工作目录不可用错误

### Requirement: 文档附件投递

电脑 MUST 在图片类型以外允许 PDF、DOCX、XLSX、PPTX、UTF-8 编码的文本、表格和源码文件（含 HTML、HTM、CSS、JS、JSON、XML、SVG、CSV、TXT、MD），验证类型和大小，禁止跨会话绑定。每轮最多四件，每件至多 100 MiB。含文档的轮次 MUST 将受控工作区路径提供给 Agent，不能把文档作为视觉图片投递。不得将原始附件字节写入消息事件。HTML、SVG 等文件仅作为文档交付，导入和聊天展示时不得执行脚本或加载远程资源。

#### Scenario: [session-chat/document-delivery] 处理文档
- **WHEN** 会话携带文档或文档与图片组合
- **THEN** Agent 能获得工作区内可读的文档路径，文档不会进入图片通道

#### Scenario: [session-chat/document-rejected] 无效文档
- **WHEN** 文件类型不支持、明显伪造、超出限制或来自其他会话
- **THEN** 电脑拒绝请求且不发起本轮处理

#### Scenario: [session-chat/document-retry] 重复提交
- **WHEN** 同一会话同一轮次使用相同的客户端附件标识重传完全相同的文件
- **THEN** 复用已提交的附件，重试启动同一轮任务只处理一次
