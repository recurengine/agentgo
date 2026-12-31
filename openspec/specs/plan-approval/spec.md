# plan-approval Specification

## Purpose
定义计划审批的完整外部行为：何时请求审批、选项从何而来、计划正文与上下文用量如何呈现、批准/拒绝/反馈如何影响模式与后续 turn，以及审批的持久化、幂等、取消与重连语义。

## Requirements

### Requirement: 计划审批的适用与时机

只有同时声明 `plan` 模式与 `planApproval` 的适配器可以产生计划审批。`placement = in_turn` 的适配器 MUST 在当前 plan turn 内、执行修改类工具之前请求审批；`placement = post_turn` 的适配器 MUST 在 plan turn 完成后、启动实现轮之前请求审批。未声明 `plan` 或未声明 `planApproval` 的适配器 MUST NOT 产生计划审批，系统 MUST NOT 伪造审批。系统 MUST NOT 从 TUI 或 CLI 输出猜测选项列表。

#### Scenario: [plan-approval/in-turn-requested] 回合内请求审批

- **WHEN** Claude 在 plan turn 中调用 `ExitPlanMode`
- **THEN** 系统创建计划审批、将会话置 pending，并发出 `plan.approval.requested`，在当前 turn 内等待响应

#### Scenario: [plan-approval/post-turn-requested] 回合后请求审批

- **WHEN** Codex 或 ACP 的 plan turn 完成且捕获到计划正文
- **THEN** 系统在 completed 会话上创建计划审批并发出 `plan.approval.requested`，不启动实现轮

#### Scenario: [plan-approval/no-plan-agent] 非 plan 适配器不产生审批

- **WHEN** 当前 Agent 未声明 plan 模式或未声明 planApproval
- **THEN** 系统不创建计划审批，也不发出计划审批事件

### Requirement: 选项由适配器声明

计划审批选项 MUST 由适配器声明；`AgentDescriptor.planApproval.options` MUST 声明该适配器的基础选项，in-turn 适配器 MAY 按当前模型能力把首个等价 approve 选项替换为回退选项（例如 Claude 的 auto → accept_edits），但 MUST NOT 由 Daemon 或客户端增删。requested 事件 MUST 原样携带适配器本次选定的选项；每个选项 MUST 有稳定唯一的 `id` 与 `kind`（approve / reject / feedback），`targetMode` MUST 属于该适配器声明的模式，`freshContext` 只允许支持的适配器声明。Daemon 与客户端 MUST NOT 按 Agent 名称硬编码选项列表，MUST NOT 从计划正文推断选项。客户端对已知 id 使用本地化文案，对未知 id MUST 回退使用适配器提供的 `label`，再回退显示 id。

#### Scenario: [plan-approval/options-adapter-declared] 选项来自描述

- **WHEN** 适配器声明 planApproval 选项并创建审批
- **THEN** requested 事件中的选项与适配器本次声明一致（允许模型能力导致的等价替换），Daemon 与客户端不增删或改写选项

#### Scenario: [plan-approval/options-valid] 选项契约校验

- **WHEN** 适配器声明重复 id、非法 targetMode 或不支持的 freshContext
- **THEN** 该声明无效，系统拒绝启用计划审批并返回可诊断错误

#### Scenario: [plan-approval/option-label-fallback] 未知选项回退文案

- **WHEN** 客户端收到无法本地化的 option id
- **THEN** 客户端显示适配器提供的 label；label 缺失时显示 id，仍可正常提交该选项

### Requirement: 计划正文与上下文用量来自 Agent 事件

计划正文 MUST 来自 Agent 事件：Claude 取 `ExitPlanMode` 的 `toolInput.plan`，Codex 取 plan item / plan delta，ACP 取 plan turn 的最终 assistant 文本。系统 MUST NOT 伪造或补写计划正文；无法捕获正文时 MUST NOT 创建审批。上下文用量 MUST 来自可得的 turn usage 或适配器上报，缺失时 MUST 省略字段并显示未知，MUST NOT 估算伪造。当选项声明 `showContextUsage` 时，requested 事件 MUST 在可得时携带上下文用量。

#### Scenario: [plan-approval/plan-text-captured] 正文来自 Agent

- **WHEN** 适配器捕获到计划正文并创建审批
- **THEN** requested 事件包含该正文，客户端按 Markdown 展示，不显示模型未提供的计划内容

#### Scenario: [plan-approval/context-usage] 上下文用量透传

- **WHEN** 计划审批创建时存在可得的上下文用量
- **THEN** requested 事件携带用量；客户端在选项要求时展示，缺失时不显示伪造数值

#### Scenario: [plan-approval/plan-text-missing] 无正文不创建审批

- **WHEN** plan turn 完成但没有捕获到任何计划正文
- **THEN** 系统不创建计划审批，也不发出 requested 事件

### Requirement: Claude 就地计划审批

Claude 适配器 MUST 把 `ExitPlanMode` 作为计划审批而非普通权限请求。选项 MUST 按原生顺序提供三个选项：第一项在 auto 可用时为 auto（目标 auto），不可用时 MUST 为 accept_edits（目标 acceptEdits），MUST NOT 省略第一项或伪造 auto；第二项 MUST 为 manual（目标 default），第三项 MUST 为 feedback。auto 可用性 MUST 以当前模型的 `supportsAutoMode` 能力为准。批准时适配器 MUST 先对当前 query 应用目标 `permissionMode`，成功后才允许 `ExitPlanMode`；顺序 MUST NOT 颠倒。反馈 MUST 以拒绝消息返回 Agent 并保持 plan；不得启动实现轮。

#### Scenario: [plan-approval/claude-auto] 使用 auto 模式批准

- **WHEN** 用户选择 auto 选项
- **THEN** 适配器先 `setPermissionMode('auto')` 再允许 ExitPlanMode，当前 turn 继续执行，后续工具按 auto 模式

#### Scenario: [plan-approval/claude-manual] 手动批准编辑

- **WHEN** 用户选择 manual 选项
- **THEN** 适配器先 `setPermissionMode('default')` 再允许 ExitPlanMode，后续修改类工具仍需权限

#### Scenario: [plan-approval/claude-feedback] 反馈继续规划

- **WHEN** 用户选择 feedback 并提交文本
- **THEN** 适配器拒绝 ExitPlanMode 并把反馈作为拒绝消息返回 Claude，会话保持 plan，不进入实现轮

#### Scenario: [plan-approval/claude-order] 先切模式再放行

- **WHEN** 用户批准 ExitPlanMode
- **THEN** 目标 permissionMode 的应用发生在 allow 之前；应用失败时不得 allow

#### Scenario: [plan-approval/claude-auto-unavailable] auto 不可用时回退 accept edits

- **WHEN** 当前模型不支持 auto 模式
- **THEN** 第一项为 accept_edits（目标 acceptEdits），manual 与 feedback 仍可用，选项列表保持三项且不声称 auto 可用

### Requirement: Codex 回合后计划审批

Codex 适配器 MUST 从 plan item / plan delta 捕获计划正文，并在 plan turn 完成后声明 post-turn 选项：implement（目标 default，同一 thread 实现）、implement_fresh（目标 default，清空上下文、新 thread、显示上下文用量）、stay（保持 plan）。批准 implement MUST 以 synthetic input 启动实现轮，MUST NOT 写入重复用户行；fresh MUST 创建新 thread 并使用 preamble + 完整 plan；stay MUST NOT 启动新 turn。

#### Scenario: [plan-approval/codex-implement] 同 thread 实现计划

- **WHEN** 用户选择 implement
- **THEN** 系统把模式切到 default，并在同一 thread 以 synthetic input 启动实现轮，transcript 不新增用户行

#### Scenario: [plan-approval/codex-fresh-context] 清空上下文实现

- **WHEN** 用户选择 implement_fresh
- **THEN** 系统创建新 thread，使用 preamble + 完整 plan 启动实现轮，不 resume 旧 thread，并在选项上展示上下文用量

#### Scenario: [plan-approval/codex-stay] 留在 plan

- **WHEN** 用户选择 stay
- **THEN** 系统不启动实现轮，desired 模式保持 plan，审批标记为已拒绝

### Requirement: ACP 回合后计划审批

声明 plan 的 ACP 适配器 MUST 从 plan turn 的最终 assistant 文本捕获计划正文，并声明 post-turn 选项：implement（切到首个非 plan 模式并自动启动实现轮）与 stay（保持 plan）。实现轮 MUST 在 prompt 前应用目标模式，MUST NOT 写入重复用户行。ACP MUST NOT 支持 fresh context；收到 `freshNativeContext = true` 时 MUST 返回 `fresh_context_unsupported`，MUST NOT 伪造新会话。

#### Scenario: [plan-approval/acp-implement] 切模式并实现

- **WHEN** 用户选择 implement
- **THEN** 系统把 desired 模式切到首个非 plan 模式，在 prompt 前应用该模式并启动实现轮

#### Scenario: [plan-approval/acp-stay] 留在 plan

- **WHEN** 用户选择 stay
- **THEN** 系统不启动实现轮，desired 模式保持 plan

#### Scenario: [plan-approval/acp-fresh-unsupported] 拒绝 fresh context

- **WHEN** ACP 适配器收到 `freshNativeContext = true`
- **THEN** 该轮以 `fresh_context_unsupported` 失败，不创建新会话，不静默降级

### Requirement: 审批状态由事件持久化

Daemon MUST 以 durable `plan.approval.requested` / `plan.approval.resolved` 事件作为审批的唯一持久事实源，MUST NOT 依赖独立审批表。Daemon MAY 在进程内缓存审批记录；缓存丢失或 Daemon 重启后 MUST 能从 durable 事件重建。pending 审批重建后 MUST 取消并补发 resolved；已 resolved 审批的重复响应 MUST 仍返回相同结果，MUST NOT 重复发 resolved。

#### Scenario: [plan-approval/event-sourced-state] 缓存丢失后从事件重建

- **WHEN** Daemon 重启或进程内审批索引丢失
- **THEN** pending 审批由 requested/resolved 事件推导并补发 canceled resolved；已 resolved 审批的重复响应仍返回相同结果，且不写重复 resolved

### Requirement: 计划审批生命周期

每个审批 MUST 有稳定的 `approvalId` 与单一终态：approved、rejected、feedback、superseded、canceled 或 error。同一审批的重复响应 MUST 幂等并返回相同结果，MUST NOT 重复发 resolved 或重复启动实现轮；已 resolved 后提交不同选项 MUST 被拒绝。in-turn 审批 MUST 令会话 pending 并在响应后按其他未决请求决定是否恢复 running；post-turn 审批 MUST NOT 阻塞 completed 会话的新 turn，新 turn MUST 把旧审批标为 superseded。中断、restart、切换 Agent、结束、删除、worker 崩溃或 Daemon 重启 MUST 取消 pending 审批并补发 resolved。pending 审批 MUST 在重连时通过事件回放恢复。

#### Scenario: [plan-approval/idempotent] 重复响应幂等

- **WHEN** 客户端对同一审批重复提交相同选项
- **THEN** 系统返回相同结果，只发一次 resolved，只启动一次实现轮

#### Scenario: [plan-approval/superseded-by-new-turn] 新 turn 取代审批

- **WHEN** post-turn 审批 pending 时客户端启动新 turn
- **THEN** 旧审批标记 superseded，旧响应返回失败，新 turn 正常执行

#### Scenario: [plan-approval/cancel-on-interrupt] 中断取消审批

- **WHEN** in-turn 审批 pending 时客户端中断 turn
- **THEN** 审批标记 canceled 并发出 resolved，ExitPlanMode 不会被自动允许

#### Scenario: [plan-approval/restart-cancels] restart 取消审批

- **WHEN** 模式/模型 restart 切换发生在审批 pending 时
- **THEN** 旧审批取消并发出 resolved，旧 turn 取消，续跑 turn 不受旧审批阻塞

#### Scenario: [plan-approval/pending-status] 状态与 pending 计数

- **WHEN** in-turn 审批等待响应
- **THEN** 会话为 pending；审批响应后只有没有其他未决权限/审批时才恢复 running；post-turn 审批不改变 completed 状态

#### Scenario: [plan-approval/steer-during-approval] 审批等待中可 steering

- **WHEN** in-turn 审批 pending 时客户端注入普通文本
- **THEN** steering 被接受并投递，审批保持 pending，MUST NOT 自动响应或取消

#### Scenario: [plan-approval/reconnect-pending] 重连恢复待审批

- **WHEN** 客户端在审批 pending 时断线并重连
- **THEN** 通过 durable 回放收到 requested 与未 resolved 的状态，计划卡恢复可响应

#### Scenario: [plan-approval/restart-recovery] Daemon 重启取消待审批

- **WHEN** Daemon 启动时从 durable 事件推导出 pending 审批
- **THEN** 补发 canceled resolved，客户端不永久显示待审批

### Requirement: 计划审批响应与实现轮

`RespondPlanApproval` MUST 校验会话、审批、选项与反馈：未知审批或已取代审批 MUST 返回 `failed_precondition`；feedback 选项 MUST 携带非空反馈，否则 MUST 拒绝；reject 选项 MUST NOT 携带目标模式。批准后系统 MUST 先把 desired 模式切到 `targetMode` 并发 `session.mode.changed`，再启动实现轮；实现轮 MUST 使用 synthetic input 与 `continuation: true`，MUST NOT 写入新的 durable 用户行。实现轮的输入与 fresh 语义 MUST 来自适配器声明；客户端 MUST NOT 自行拼接实现提示。

#### Scenario: [plan-approval/option-invalid] 非法选项拒绝

- **WHEN** 客户端提交审批中不存在的 option id 或对 reject 选项提交 targetMode
- **THEN** 系统拒绝请求，审批保持原状态，不启动 turn

#### Scenario: [plan-approval/feedback-required] feedback 必须非空

- **WHEN** 客户端选择 feedback 选项但反馈为空
- **THEN** 系统拒绝请求，审批保持 pending，ExitPlanMode 不被放行

#### Scenario: [plan-approval/implementation-turn-no-user-row] 实现轮不写用户行

- **WHEN** 审批批准并启动实现轮
- **THEN** durable 不新增客户端可见用户行；实现轮的 provider 输出 MUST 以 durable line 行落库（daemon-synthesis 与 native-tail 适配器一致），transcript 只新增实现轮输出与审批 resolved 状态

#### Scenario: [plan-approval/implementation-order] 模式先于实现轮

- **WHEN** 审批批准且目标模式与当前不同
- **THEN** 系统先发 `session.mode.changed`，再发实现轮 `turn.started`，最后发 `plan.approval.resolved`
