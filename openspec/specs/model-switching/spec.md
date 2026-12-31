# model-switching Specification

## Purpose

定义会话级模型与思考强度状态、turn 快照、下一轮生效的切换语义，以及按 Agent/环境计算的模型可用性。

## Requirements

### Requirement: 模型用 ModelRef 标识

模型 MUST 由 `{providerId, modelId}` 唯一标识；同一模型在不同 Agent 或协议下 MUST 可解析到不同的有效路由与上游模型 ID。

#### Scenario: [model-switching/model-ref] 同一 ModelRef 按 Agent 解析

- **WHEN** 同一 `ModelRef` 同时用于两个入站协议不同的 Agent
- **THEN** 系统分别返回各自的可用性、有效路由与上游模型 ID，而不是共享一个全局解析结果

### Requirement: 会话保存 desired 模型与 effort

每个会话 MUST 保存当前期望使用的 `desiredModelRef` 与 `desiredEffort`，并记录 desired 的来源与更新时间。live 切换 MUST 在适配器确认成功后才更新 desired；restart 切换 MUST 在启动续跑 turn 前更新 desired。切换失败 MUST NOT 静默写入错误的 desired；restart 在中断后启动失败时 MUST 保留新 desired 供下一条消息使用。

#### Scenario: [model-switching/session-desired] 新会话采用默认或显式模型

- **WHEN** 客户端创建会话并指定模型，或未指定而使用默认模型
- **THEN** 会话的 desired 模型与 effort 被持久化，后续 turn 以此为快照基础

#### Scenario: [model-switching/desired-after-live-success] live 成功后才写 desired

- **WHEN** live 适配器拒绝或控制调用失败
- **THEN** desired 保持原值，后续 turn 不会使用未成功应用的目标

### Requirement: TurnSnapshot 在 turn 开始时冻结

每个 turn MUST 在开始时冻结不可变快照，至少包含 `modelRef`、`effort`、`route`、有效协议（gateway 时）、有效上游模型 ID、Agent 版本与网关版本。live 切换 MUST NOT 重写已冻结或已持久化的快照，只改变该 turn 后续请求使用的 live 模型/effort；restart MUST 通过新 turn 的冻结快照体现新设置。

#### Scenario: [model-switching/turn-snapshot] 快照返回并被后续事件引用

- **WHEN** 客户端启动 turn
- **THEN** `StartTurn` 响应与 `turn.started` 事件携带同一份 TurnSnapshot，本轮后续事件以该快照为准

#### Scenario: [model-switching/turn-snapshot-live] live 切换不重写快照

- **WHEN** 运行中的 turn 发生 live 模型切换
- **THEN** 该轮已下发的 TurnSnapshot 保持不变，后续请求使用新模型，下一轮快照使用新 desired

### Requirement: 每轮可覆盖模型

`StartTurn` MUST 接受可选的本轮模型覆盖；生效模型优先级为「本轮覆盖 > desired 快照」。

#### Scenario: [model-switching/per-turn-override] 单轮覆盖优先

- **WHEN** 会话 desired 为模型 A，客户端启动 turn 时指定模型 B
- **THEN** 本轮快照使用 B，desired 仍保持 A，后续 turn 继续使用 A

### Requirement: 模型可用性按 Agent 计算

系统 MUST 按 `agentId` 计算模型可用性，至少返回 available/degraded/unavailable、稳定 reason code、route、credentialSource、有效端点协议与 warnings。

#### Scenario: [model-switching/availability-per-agent] 不满足硬性能力时不可用

- **WHEN** 编码 Agent 需要 tool calling，而模型未声明该能力
- **THEN** 该模型对该 Agent 的可用性为 unavailable，并返回稳定的 reason code

### Requirement: 禁止静默 fallback

系统 MUST NOT 在模型不可用、凭据失效、网关不可达或 429 时静默切换到其他模型；只能显式报错并保留 desired。创建会话且尚未写入 desired 时按可用性解析默认模型（包括无可用模型时保留静态默认）不属于静默 fallback；desired 写入后仍 MUST NOT 静默切换。

#### Scenario: [model-switching/no-silent-fallback] 网关不可达不换模型

- **WHEN** 目标模型的有效路由不可达
- **THEN** 系统返回错误并保留 desired 模型，不自动使用其他模型或端点

### Requirement: effort 受模型能力约束

可用 effort 级别 MUST 来自当前模型能力；标准级别顺序 MUST 为 `low < medium < high < xhigh < max < ultra < persistent`。模型能力可声明该标准集合的任意子集；Daemon 与客户端 MUST 原样保留并透传模型声明的扩展等级，MUST NOT 将 `xhigh`/`max`/`ultra`/`persistent` 静默降级为 `high`。切换模型或请求的 effort 不被支持时，系统 MUST 按标准顺序选择就近的更低级别并提示，而不是静默使用不支持级别。模型未声明 effort 能力时，客户端 MAY 回退到 `low/medium/high`。

#### Scenario: [model-switching/effort-nearest-lower] 切模型后就近向下

- **WHEN** 当前 effort 为 high，切换到只支持 low/medium 的模型
- **THEN** 系统选择 medium，并在响应或事件中提示 effort 已调整

#### Scenario: [model-switching/effort-extended-levels] 扩展 effort 等级保留与降级

- **WHEN** 模型声明支持 `low/medium/high/xhigh/max/ultra/persistent`，用户选择 `ultra` 或 `persistent`，或切换到仅支持低/中/高的模型
- **THEN** 受支持时系统原样持久化、编码并在 turn 快照中使用扩展等级；不受支持时按标准顺序就近降级为 `high` 并标记 `effortAdjusted`

### Requirement: 默认模型只影响新会话

修改默认模型 MUST 只影响之后创建的会话；已有会话 MUST 保持各自的 desired 模型。

#### Scenario: [model-switching/default-model-new-session] 已有会话不跟随默认值

- **WHEN** 用户修改默认模型
- **THEN** 新建会话使用新默认值，已有会话的 desired 与后续 turn 不受影响

### Requirement: 默认模型配置可读取与清除

Daemon MUST 提供读取已配置默认模型的能力，返回值 MUST 区分“未配置”与具体模型/effort；MUST 支持清除默认模型。已配置默认 MUST 跨重启保留；清除后，新建未指定模型的会话 MUST 走可用默认解析，既有会话 MUST 保持各自 desired 模型。

#### Scenario: [model-switching/default-model-read] 读取默认模型

- **WHEN** 默认模型已配置时客户端读取默认模型
- **THEN** 返回 `configured=true` 与准确的 ModelRef/effort；未配置时返回 `configured=false`

#### Scenario: [model-switching/default-model-clear] 清除默认模型

- **WHEN** 用户清除默认模型
- **THEN** 读取返回 `configured=false`；之后新建未指定模型的会话走可用默认解析，既有会话的 desired 模型与 effort 不变

#### Scenario: [model-switching/default-model-persist-restart] 默认模型跨重启保留

- **WHEN** Daemon 以同一数据库重启
- **THEN** 已配置默认模型仍可读取且值不变

### Requirement: 官方内置供应商的 native 登录态门禁

系统 MUST 按 `agentId` 计算内置官方供应商的可用性，并考虑 Agent CLI 的原生登录态。确定未登录时 MUST 返回 unavailable 与稳定 reason `agent_not_authenticated`，route MUST 为 `native`，MUST NOT 回退到 gateway。无法确定登录态时 MUST NOT 伪造为未登录，模型保持可用并沿用 native 路由。登录态变化 MUST 在创建会话的默认模型解析、切换模型、启动 turn 与列出模型时生效；不得只依赖客户端缓存。

#### Scenario: [model-switching/native-auth-gate] 未登录时官方模型不可用

- **WHEN** 内置官方供应商对应 Agent CLI 的登录态为 unauthenticated
- **THEN** 该官方模型返回 unavailable，reason 包含 `agent_not_authenticated`，route 为 native，且不会注册网关令牌或改用 gateway

#### Scenario: [model-switching/native-auth-unknown] 无法确定登录态不阻塞

- **WHEN** Daemon 无法确定 Agent CLI 的登录态（探测失败或超时）
- **THEN** 该官方模型保持 available，route 为 native，登录态标记为 unknown，不伪造未登录

#### Scenario: [model-switching/native-auth-preflight] 登录态在会话路径生效

- **WHEN** 登录态从不阻塞变为 unauthenticated
- **THEN** `ListModels` 标记官方模型不可用；显式请求该官方模型的 `CreateSession`、`SetSessionModel`、`StartTurn` 返回 failed_precondition；`CreateSession` 未指定模型时 MUST 按「未指定模型时的可用默认解析」处理，MUST NOT 因官方模型不可用而拒绝创建

### Requirement: native 模型范围

内置官方供应商在 native 路由下 MUST 只把该 Agent 原生可选择的模型标记为 available。模型范围 MUST 来自该 Agent CLI 报告的目录：Codex 与 Claude MUST 开放全部报告模型；有自有官方厂商的 ACP CLI（Gemini/Qwen/Kimi/DeepSeek）MUST 在报告模型且支持原生切换时开放这些模型，不支持切换时仅开放当前/默认模型。其余内置模型 MUST 返回 `agent_no_model_switch`，MUST NOT 静默忽略模型选择。

#### Scenario: [model-switching/native-model-scope] ACP 仅默认模型 native 可用

- **WHEN** 当前 Agent 为 Codex、Claude 或 ACP CLI，且 CLI 报告了具体模型目录
- **THEN** Codex/Claude 的全部报告模型为 native available；ACP 在支持原生切换时全部报告模型 available，否则仅当前/默认模型 available，其余 unavailable 且 reason 包含 `agent_no_model_switch`

### Requirement: 默认模型的跨 Agent 解析

全局默认模型 MUST 只对与其匹配的 Agent 生效。当已配置的默认模型属于其他 Agent 的内置官方供应商时，目标 Agent 未指定模型的会话 MUST NOT 使用该模型，MUST 按「未指定模型时的可用默认解析」选择：优先该 Agent 官方供应商由 CLI 报告的默认模型（无官方映射时使用默认 fake 模型），该模型不可用时继续选择可用模型；若没有任何可用模型，仍 MUST 以该 Agent 的静态默认模型（CLI 报告默认，否则静态快照首个模型，否则官方 `default`）创建会话。

#### Scenario: [model-switching/default-model-cross-agent] 其他 Agent 的内置默认不回退

- **WHEN** 全局默认模型为 Anthropic 官方模型，用户创建 Codex 会话且未指定模型
- **THEN** 该会话不使用 Anthropic 模型；使用 Codex CLI 报告或静态快照的 OpenAI 默认具体模型，若其不可用则选择其他可用模型，若均不可用仍以该静态默认模型创建

### Requirement: 未指定模型时的可用默认解析

创建会话未显式指定模型时，系统 MUST 在写入 desired 前按可用性解析默认模型：属于该 Agent 的已配置默认（available 时）→ 该 Agent 官方供应商由 CLI 报告的默认模型（available 时）→ `ListModels` 顺序中第一个非 unavailable 模型；`degraded` MUST 视为可用。选中的模型 MUST 持久化为 desiredModel/desiredEffort，来源 MUST 为 `default`；effort MUST 从请求 effort → 已配置默认 effort → `medium` 取值后就近向下钳制。没有任何可用模型时，系统 MUST 仍以静态默认模型（已配置默认，否则 CLI 报告默认，否则静态快照首个模型，否则官方 `default`）创建会话并保留其 desired，MUST NOT 因 unavailable 拒绝创建；该模型 MUST 在 `ListModels` 中保持 unavailable，后续 `StartTurn` MUST 按既有门禁拒绝。该解析只发生在创建会话且未指定模型时。

#### Scenario: [model-switching/implicit-default-available] 官方未登录时选择可用供应商

- **WHEN** 内置官方模型因 `agent_not_authenticated` unavailable，且存在可用的已添加供应商模型，客户端创建会话未指定模型
- **THEN** 会话创建成功，desiredModel 为该可用模型，source 为 `default`，后续 turn 使用该模型的可用路由

#### Scenario: [model-switching/implicit-default-configured-unavailable] 已配置默认不可用时继续回退

- **WHEN** 已配置默认模型属于该 Agent 但 unavailable，且存在其他可用模型，客户端创建会话未指定模型
- **THEN** 系统跳过已配置默认模型，选择后续可用模型并创建成功；effort 按就近向下钳制

#### Scenario: [model-switching/implicit-default-concrete] 未指定模型时落具体默认模型

- **WHEN** 客户端创建会话未指定模型，且 CLI 目录已就绪
- **THEN** desiredModel 为 CLI 报告的默认具体 modelId（不是 `default`），来源为 `default`

#### Scenario: [model-switching/implicit-default-none] 无可用模型仍创建

- **WHEN** 客户端创建会话未指定模型，且该 Agent 没有任何可用模型
- **THEN** 会话仍创建成功并保留静态默认模型的 desired；`ListModels` 对该模型返回 unavailable 与稳定 reason；`StartTurn` 返回 failed_precondition 且不产生 turn

### Requirement: 旧 default 引用兼容

已持久化为 `{officialProviderId, default}` 的旧会话 MUST 继续可解析并可在登录态允许时启动 turn；该条目 MUST NOT 出现在模型选择器。新建会话 MUST NOT 再写入 `default`。

#### Scenario: [model-switching/legacy-default-resolves] 旧 default 会话仍可运行

- **WHEN** 会话的 desired 模型为 `openai/default` 或 `anthropic/default`
- **THEN** 可用性解析返回 native available（登录态允许时），`StartTurn` 正常执行；`ListModels` 不返回该条目

### Requirement: 网关路由不支持时的模型可用性

模型可用性 MUST 考虑 Agent 是否支持 gateway 路由；不支持时 MUST 返回 unavailable 与稳定 reason `gateway_unsupported`，MUST NOT 回退到 native 直连。

#### Scenario: [model-switching/gateway-unsupported] 不支持网关的 Agent

- **WHEN** 自定义提供商模型只能通过网关使用，而当前 Agent 不支持 gateway 路由
- **THEN** 该模型显示 unavailable，reason 包含 `gateway_unsupported`

### Requirement: 跨 Agent 内置供应商模型不可用

非当前 Agent 官方映射的 builtin 供应商模型 MUST 对该 Agent 返回 unavailable，reason MUST 包含 `agent_no_model_switch`，route MUST 为 `native`，credentialSource MUST 为 `none`。该约束 MUST 在 `ListModels`、`SetSessionModel`、切换 Agent 的 preflight 与 `StartTurn` 中一致生效；不可用模型 MUST NOT 进入执行路径。当前 Agent 的官方内置供应商模型继续按登录态与 native 模型范围计算。

#### Scenario: [model-switching/cross-agent-builtin-unavailable] 跨 Agent 内置模型不可用

- **WHEN** 为 Claude 会话计算 `openai/gpt-6.2-sol` 的可用性
- **THEN** 返回 unavailable，reason 包含 `agent_no_model_switch`，route 为 native，credentialSource 为 none

#### Scenario: [model-switching/cross-agent-builtin-turn-blocked] 发送门禁拒绝跨 Agent 模型

- **WHEN** 会话 Agent 为 Claude、desired 模型为 OpenAI 内置模型，客户端启动 turn
- **THEN** `StartTurn` 返回 failed_precondition，不产生 turn，不启动 Agent CLI

#### Scenario: [model-switching/cross-agent-builtin-official-unchanged] 官方模型不受影响

- **WHEN** 计算当前 Agent 自己官方内置供应商模型的可用性
- **THEN** 仍按登录态与 native 模型范围返回 available 或 unavailable，不受跨 Agent 约束影响

### Requirement: 会话写入按会话串行化

同一会话的切换 Agent、切换模型、切换模式、启动 turn 与结束会话 MUST 按到达顺序串行生效。每个操作 MUST 基于前一操作完成后的最新会话状态进行读写；并发请求 MUST NOT 用旧快照覆盖其他操作已写入的 Agent、desired 模型、effort 或状态。单个操作失败 MUST NOT 阻塞该会话的后续操作。

#### Scenario: [model-switching/session-write-serialized] 并发切模型与切 Agent 不互相覆盖

- **WHEN** 客户端在同一会话上并发发起 `SetSessionModel` 与 `SetSessionAgent`
- **THEN** 两个操作按到达顺序串行生效，最终 Agent 与 desired 模型同时保留两个结果，旧值不会覆盖新值

#### Scenario: [model-switching/session-write-serialized-failure] 失败请求不阻塞后续写入

- **WHEN** 一个会话写入请求因模型不可用等原因失败
- **THEN** 该失败被返回，后续请求仍按序执行，会话保持最后一次成功写入的状态

### Requirement: SetSessionModel 幂等且即时生效

`SetSessionModel` MUST 幂等。无 active turn 时成功 MUST 写入 desired 并返回 `effectiveAt = next_turn`。存在 active turn 且策略为 live 时，MUST 先应用控制成功，再写 desired，返回 `effectiveAt = current_turn`、`strategy = live`、`turnId`，MUST NOT 中断 turn。策略为 restart 时 MUST 取消当前 turn 并以新设置续跑，返回 `effectiveAt = current_turn`、`strategy = restart` 与新 `turnId`。失败 MUST 返回可诊断错误；相同 `clientRequestId` 重复提交 MUST 返回相同结果，不产生重复事件。

#### Scenario: [model-switching/set-live-current-turn] live 即时生效

- **WHEN** 会话有 active turn，适配器策略为 live，客户端切换到另一个模型
- **THEN** 当前 turn 不中断，后续请求使用新模型，desired 更新，reply 返回 current_turn/live

#### Scenario: [model-switching/set-restart-current-turn] restart 即时生效

- **WHEN** 会话有 active turn，适配器策略为 restart，客户端切换模型或 effort
- **THEN** 旧 turn 取消，新 turn 以新模型/effort 快照续跑，续跑 provider 输出写入 durable transcript，reply 返回 current_turn/restart 与新 turnId

#### Scenario: [model-switching/set-live-failure-rollback] live 失败不写 desired

- **WHEN** live 控制方法失败或超时
- **THEN** 系统返回错误，desired 与 live 模型保持不变，客户端回滚选择

#### Scenario: [model-switching/set-restart-failure] restart 失败语义

- **WHEN** 中断后续跑 turn 启动失败
- **THEN** 系统返回可诊断错误，desired 保留新值，没有 active turn

#### Scenario: [model-switching/set-no-active-next-turn] 无 active turn

- **WHEN** 会话没有 active turn，客户端切换模型或 effort
- **THEN** 系统只写 desired 并返回 `effectiveAt = next_turn`

#### Scenario: [model-switching/set-idempotent] 相同请求重复提交

- **WHEN** 客户端使用相同 `clientRequestId` 重复调用 `SetSessionModel`
- **THEN** 系统返回相同结果，不产生重复的模型变更事件

#### Scenario: [model-switching/set-same-value] 相同值不重复事件

- **WHEN** 客户端提交与当前 desired 相同的模型与 effort
- **THEN** 系统返回成功，不产生重复的变更事件，也不触发重启

### Requirement: 运行中切换按适配器策略执行

active turn 中的模型或 effort 切换 MUST 按适配器策略执行，MUST NOT 静默退化为下一轮生效。`live` MUST NOT 取消或重启当前 turn；`restart` MUST 取消当前 turn 并以新设置续跑。续跑 MUST 复用原 turn 的 native 上下文（Agent 支持时），保留旧 turn 的部分输出，且 MUST NOT 写入重复的 durable 用户行；续跑 turn 的 provider 输出 MUST 写入 durable transcript。并发切换 MUST 合并到最新目标。

#### Scenario: [model-switching/live-noninterrupting] live 不取消当前轮

- **WHEN** live 会话在 running 或 pending 中切换模型
- **THEN** 当前 turn 的事件与输出保持连续，不出现 `turn.canceled`，后续请求使用新模型

#### Scenario: [model-switching/restart-replaces-turn] restart 替换当前轮

- **WHEN** restart 会话在 running 或 pending 中切换模型或 effort
- **THEN** 旧 turn 被取消，新 turn 以新快照启动，transcript 保留旧轮已有输出

#### Scenario: [model-switching/no-silent-next-turn] active turn 不得静默延后

- **WHEN** 会话有 active turn，客户端成功切换模型或 effort
- **THEN** reply 的 `effectiveAt` MUST 为 `current_turn`，只有无 active turn 时才为 `next_turn`

### Requirement: 即时切换后的用量归属

live 模型切换后，该 turn 的完成事件 MUST 使用切换后的模型作为实际模型，usage MUST 汇总本轮内各模型响应。restart 产生的旧 turn 与新 turn MUST 分别归属各自快照模型与 usage，MUST NOT 把两轮 token 混算或把新模型归到旧 turn。客户端 MUST 能展示每条完成事件对应的实际模型。

#### Scenario: [model-switching/live-switch-usage-attribution] live 用量归属新模型

- **WHEN** 一个 turn 内先使用模型 A，随后 live 切换到模型 B 并完成
- **THEN** `turn.completed` 的实际模型为 B，usage 包含 A 与 B 的响应之和，fallback 为 false

#### Scenario: [model-switching/restart-usage-split] restart 用量分轮归属

- **WHEN** restart 把模型 A 的旧 turn 替换为模型 B 的续跑 turn
- **THEN** 旧 turn 的 usage 只归 A，新 turn 的 usage 只归 B，两个 turn 的完成/取消事件不混合
