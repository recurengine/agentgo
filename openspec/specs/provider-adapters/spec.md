# provider-adapters Specification

## Purpose

定义 Agent 适配器的外部契约：声明 Agent 能力、每逻辑会话一个常驻 worker、事件归一化、权限关联、取消与崩溃清理，以及所有适配器必须通过的一致性要求。

## Requirements

### Requirement: AgentDescriptor 声明 Agent 能力

每个可用的 Agent 适配器 MUST 提供 AgentDescriptor，声明稳定 Agent 标识、显示名称、能力、支持的执行模式与入站协议；系统 MUST 依据该描述创建会话与判断可用性。Adapter MUST 只声明自己能实际执行的模式，MUST NOT 声明无法应用的模式。模式列表的首项 MUST 作为该 Agent 的默认模式。

#### Scenario: [provider-adapters/descriptor] 依据描述创建会话

- **WHEN** 客户端请求使用某个已注册 Agent 创建会话
- **THEN** 系统读取该 Agent 的 AgentDescriptor，并使用其中的标识、能力与协议信息装配会话

#### Scenario: [provider-adapters/descriptor-modes] 模式列表用于会话与客户端

- **WHEN** 客户端为某个 Agent 创建会话或读取 Agent 列表
- **THEN** 系统使用该 Agent 描述中的模式列表确定默认模式，并把同一列表暴露给客户端渲染选项

### Requirement: 每逻辑会话一个常驻 worker

系统 MUST 为每个逻辑会话维护一个受监督的 Agent worker 边界；不同会话 MUST 使用不同 worker，MUST NOT 在不同会话之间共享 worker 或事件流。worker MAY 在每 turn 起子进程，也 MAY 跨 turn 常驻；无论哪种方式，原生会话状态 MUST 通过账本与稳定 home 存活，MUST NOT 绑定到进程生命周期。

#### Scenario: [provider-adapters/one-worker-per-session] 会话各自独立 worker

- **WHEN** 同时存在两个逻辑会话
- **THEN** 每个会话各有自己的 worker，任一 worker 的事件不会出现在另一个会话中

#### Scenario: [provider-adapters/worker-recreate-native] worker 重建不丢原生上下文

- **WHEN** worker 因失败或重启被重建
- **THEN** 新 worker 使用账本中的原生引用恢复会话，而不是重新注入历史

### Requirement: 事件归一化边界

Agent worker 的原始输出 MUST 被归一化为系统事件后再对外输出；原始输出、密钥或内部协议细节 MUST NOT 越过归一化边界暴露给客户端。

#### Scenario: [provider-adapters/normalized-events] 只对外输出归一化事件

- **WHEN** worker 产生原始输出
- **THEN** 客户端只收到归一化事件，原始输出与敏感字段不出现在事件或日志中

### Requirement: 权限请求与响应关联

系统 MUST 为每个权限请求分配关联标识，并把客户端响应准确路由到对应请求；未知、重复或过期的响应 MUST 被拒绝。

#### Scenario: [provider-adapters/permission-correlation] 响应关联到正确请求

- **WHEN** Agent 发出权限请求，客户端携带该请求的关联标识返回允许或拒绝
- **THEN** 系统把响应交给发起请求的 worker，不误投给其他 turn 或会话

#### Scenario: [provider-adapters/stale-permission] 过期响应被拒绝

- **WHEN** 客户端对已解决或未知的权限请求返回响应
- **THEN** 系统拒绝该响应，不改变当前 turn 状态

### Requirement: 中断与关闭清理进程树

当 turn 被中断或会话关闭时，系统 MUST 终止对应 worker 及其派生的子进程；MUST NOT 留下孤儿进程继续运行或继续输出事件。

#### Scenario: [provider-adapters/interrupt-cleanup] 中断清理 worker 与子进程

- **WHEN** 进行中的 turn 被中断或会话被关闭
- **THEN** 对应 worker 及其子进程在限定时间内退出，不再产生事件，系统中不残留孤儿进程

### Requirement: Worker 崩溃不破坏会话一致性

worker 崩溃时系统 MUST 把当前 turn 标记为失败、将会话恢复到 completed，并释放该 worker 资源；MUST NOT 把崩溃输出当作成功完成。

#### Scenario: [provider-adapters/crash-recovery] 崩溃后会话回到 completed

- **WHEN** Agent worker 在 turn 运行中崩溃
- **THEN** 当前 turn 结束为失败，会话回到 completed，资源被释放，后续可以启动新的 turn

### Requirement: 适配器必须通过参数化 conformance

新增或修改的 Agent 适配器 MUST 通过统一的参数化 conformance 套件；MUST NOT 为单个适配器复制或绕过该套件。套件 MUST 覆盖原生上下文能力声明、导出、播种、恢复与 close 后保留 home，并 MUST 覆盖 `execModeSwitch` / `modelSwitchTiming` 声明与控制方法的一致性，以及计划审批能力：只有声明 plan 的适配器可声明 planApproval、选项 id 唯一、targetMode 属于 modes、in_turn 提供响应方法、freshContext 只由支持的适配器声明。

#### Scenario: [provider-adapters/conformance] 新适配器通过统一套件

- **WHEN** 新增一个 Agent 适配器并运行 conformance
- **THEN** 该适配器通过启动、流式事件、权限、取消、崩溃、stderr 与退出码等统一用例，无需修改套件本身

#### Scenario: [provider-adapters/conformance-native-context] 原生上下文用例

- **WHEN** 适配器声明原生上下文能力
- **THEN** 它通过导出、播种一次、恢复与 close 后保留 home 的参数化用例

#### Scenario: [provider-adapters/conformance-switch-strategy] 切换策略用例

- **WHEN** 适配器声明 `live` 或 `restart`
- **THEN** conformance 校验 live 声明具备可调用且可失败的运行中控制方法，restart 声明的新 turn 使用新设置且不依赖运行中控制

#### Scenario: [provider-adapters/conformance-plan-approval] 计划审批用例

- **WHEN** 适配器声明 planApproval
- **THEN** conformance 校验选项契约、placement 与响应方法，并拒绝非法声明

### Requirement: TurnInput 携带完整 turn 快照

Adapter MUST 从 `TurnInput` 读取本轮完整的 `modelRef`、`effort`、`route`、`mode`、网关或原生认证信息、原生上下文引用、可选的 ContextBundle、workspace，以及可选的图片附件 `attachments`（id、名称、mime、大小、sha256、Daemon 路径与 workspace 相对路径）与投递方式 `attachmentDelivery`（`native` 或 `path`）。MUST NOT 依赖 worker 当前状态推断本轮模型或模式。`input` MUST 是用户原始输入；`mode` 缺失时 Adapter MUST 使用自身默认行为；收到未声明的非空模式时 MUST 拒绝该轮，MUST NOT 静默降级为其他模式。

#### Scenario: [provider-adapters/turn-input-snapshot] 每轮显式传入模型

- **WHEN** Daemon 启动一个 turn
- **THEN** 它把该 turn 的 ModelRef、effort、route 与原生上下文引用显式传给 adapter

#### Scenario: [provider-adapters/turn-input-mode] 每轮显式传入模式

- **WHEN** Daemon 启动一个声明了模式的 Agent 的 turn
- **THEN** 它把本轮快照中的 mode 传给 adapter，adapter 按该值配置原生执行策略

#### Scenario: [provider-adapters/turn-input-mode-invalid] 未声明模式被拒绝

- **WHEN** adapter 收到非空且未在自身描述中声明的模式
- **THEN** 该轮失败并返回可诊断错误，不执行任何工具

#### Scenario: [provider-adapters/turn-input-raw-input] 原始输入不被改写

- **WHEN** Daemon 需要通过文本 handoff 或首轮 prompt 播种上下文
- **THEN** 播种发生在 adapter 内部，`TurnInput.input` 仍是用户原始输入

#### Scenario: [provider-adapters/turn-input-attachments] 附件元数据显式传入

- **WHEN** Daemon 启动一个带图片的 turn
- **THEN** adapter 收到附件元数据与 `attachmentDelivery`，而不是只有图片路径或 base64

#### Scenario: [provider-adapters/turn-input-delivery] 投递方式由 Daemon 决定

- **WHEN** 同一张图片分别发给支持 vision 的 Claude 与不支持 vision 的 Agent
- **THEN** 前者收到 `native`，后者收到 `path`，adapter 不自行猜测

### Requirement: Adapter 声明入站协议与切换模式

Adapter MUST 在 AgentDescriptor 中声明入站协议、模型切换机制（perTurn / sessionControl / restartResume / unsupported）与 active turn 的即时切换策略：`execModeSwitch` 与 `modelSwitchTiming`，取值均为 `live` 或 `restart`，缺省 MUST 为 `restart`。Daemon MUST 依据声明做端点解析、preflight 与运行中切换编排，MUST NOT 按 Agent 名称猜测能力。`live` 声明 MUST 伴随对应运行中控制方法的实现；`restart` 声明表示适配器不提供运行中控制，由 Daemon 中断当前 turn 并以新设置续跑。

#### Scenario: [provider-adapters/switch-mode] 按声明选择切换方式

- **WHEN** 会话在同一 Agent 内切换模型
- **THEN** Daemon 按 adapter 声明的切换模式执行，不按 Agent 名称猜测能力

#### Scenario: [provider-adapters/switch-strategy-declared] 即时切换策略随描述暴露

- **WHEN** Daemon 或客户端读取 AgentDescriptor
- **THEN** 该描述包含 `execModeSwitch` 与 `modelSwitchTiming`，且取值只能为 `live` 或 `restart`

#### Scenario: [provider-adapters/switch-strategy-default-restart] 未声明时按 restart

- **WHEN** 适配器未声明 `execModeSwitch` 或 `modelSwitchTiming`
- **THEN** Daemon 把对应策略视为 `restart`，不调用运行中控制方法

### Requirement: Adapter 接受模型切换请求

Adapter MUST 提供 `switchModel(ref, effort)`。当 `modelSwitchTiming = live` 且存在 active turn 时，成功 MUST 表示当前运行已切换到新模型与 effort，后续模型请求使用新值；无法应用时 MUST 返回明确失败，MUST NOT 返回成功但沿用旧值。当 `modelSwitchTiming = restart` 时，Daemon MUST NOT 用该方法应用 active turn 的切换；适配器 MAY 拒绝该调用，新设置 MUST 由续跑 turn 的 `startTurn` 快照应用。

#### Scenario: [provider-adapters/switch-model] fake adapter 接受切换

- **WHEN** Daemon 对声明 `modelSwitchTiming = live` 的 fake adapter 在 active turn 中调用 `switchModel`
- **THEN** adapter 返回成功，当前运行的后续请求使用新的 modelRef/effort

#### Scenario: [provider-adapters/live-switch-requires-method] live 声明必须有控制方法

- **WHEN** 适配器声明 `modelSwitchTiming = live` 或 `execModeSwitch = live`
- **THEN** 它实现对应的 `switchModel` / `switchMode` 并通过 conformance，否则声明无效

#### Scenario: [provider-adapters/restart-switch-turn] restart 由续跑 turn 应用

- **WHEN** 适配器声明 `modelSwitchTiming = restart` 且会话有 active turn
- **THEN** Daemon 不调用运行中 `switchModel`，而是中断当前 turn 并以携带新模型快照的续跑 turn 应用设置

### Requirement: 网关路由的 Adapter 只持有短期令牌

当 `route=gateway` 时，Adapter MUST 只接收网关短期令牌与网关地址，MUST NOT 接收提供商上游 API Key。

#### Scenario: [provider-adapters/gateway-token-only] 不暴露上游 Key

- **WHEN** Daemon 以 gateway route 启动 Agent worker
- **THEN** worker 环境只包含网关地址与短期令牌，不包含任何提供商 Key

### Requirement: 真实适配器通过统一 conformance

Claude 与 Codex 适配器 MUST 通过参数化 conformance；CI MUST 使用 fake SDK / fake app-server 传输，MUST NOT 调用真实 LLM 或真实 Agent CLI。

#### Scenario: [provider-adapters/real-conformance] fake 传输通过 conformance

- **WHEN** 在 CI 中运行 Claude/Codex 适配器 conformance
- **THEN** 适配器使用注入的 fake 传输通过启动、流式、权限、取消、崩溃与退出码用例，不产生真实网络请求

### Requirement: 真实适配器不泄漏原始输出

真实适配器 MUST 只输出归一化 AgentEvent；SDK 消息、app-server JSON-RPC 帧、ACP 原始帧、凭据与面向客户端的内部标识 MUST NOT 越过适配器边界。原生会话引用 MAY 作为 Daemon 内部句柄传递，但 MUST NOT 出现在客户端事件、durable payload 或服务端。

#### Scenario: [provider-adapters/no-raw-output] 不暴露原始帧

- **WHEN** Claude/Codex/ACP 产生原始协议帧
- **THEN** Daemon 与客户端只收到归一化事件，原始帧与敏感字段不出现在事件或日志中

#### Scenario: [provider-adapters/native-handle-internal] 原生引用仅内部

- **WHEN** Adapter 捕获到原生会话引用
- **THEN** 它通过内部事件交给 Daemon，客户端事件与 durable payload 不包含该引用

### Requirement: 真实 Agent 仅人工冒烟

真实 Claude/Codex 调用 MUST 只在显式手工冒烟中执行；默认 CI、E2E 与 conformance MUST NOT 调用真实 Agent CLI 或真实 LLM。

#### Scenario: [provider-adapters/manual-real-smoke] 默认 CI 不触发真实调用

- **WHEN** 运行默认 `pnpm test:unit`、`test:integration`、`test:contract`、`test:e2e`
- **THEN** 不启动真实 Claude/Codex Agent，也不访问真实模型 API

### Requirement: Adapter 发出 item-lifecycle 事件

Adapter MUST 以 item-lifecycle 形式发出本轮内容：`delta` 携带 itemId/provider/parentToolUseId；工具/思考/未知块 MUST 以 `item_started`/`item_completed` 发出，item 结构 MUST 使用归一化 `TranscriptItem`（agentMessage/reasoning/toolCall/raw）并保留 provider 原始内容供本地展示。

#### Scenario: [provider-adapters/item-lifecycle] 工具生命周期

- **WHEN** Agent 开始并完成一次工具调用
- **THEN** Adapter 发出 started 与 completed item，完成 item 含结果/状态

### Requirement: 原始内容边界

归一化事件 MAY 携带工具结果、thinking 文本、签名/加密块等 provider 原始内容，供 Daemon 本地持久化与 UI 展示；MUST NOT 暴露原始 SDK/app-server/ACP JSON-RPC 帧、native session id 或凭据。跨 provider 文本 handoff MUST 剥离签名/加密 reasoning 与 opaque raw；结构化原生转移 MUST 按目标 provider 的导入规则处理这些字段。

#### Scenario: [provider-adapters/raw-normalized] 归一化 raw 不外泄协议帧

- **WHEN** Adapter 采集到 provider 的 thinking/tool 结果
- **THEN** 客户端只能看到归一化 transcript item，看不到原始 JSON-RPC/凭据

#### Scenario: [provider-adapters/bundle-strips-opaque] 转移 bundle 剥离规则

- **WHEN** Daemon 构建跨 provider 的文本 ContextBundle
- **THEN** bundle 保留可见文本与工具结构，剥离签名、密文与 opaque raw；结构化原生播种按目标适配器声明的规则处理

### Requirement: Adapter 声明网关路由支持

每个 Adapter MUST 在 AgentDescriptor 中声明是否支持 gateway 路由；未声明 MUST 视为不支持。Daemon MUST 在创建会话、切换模型与启动 turn 前按 `agentId` 校验；不支持时 MUST 返回 `gateway_unsupported` 并拒绝，MUST NOT 以 native 直连代替。

#### Scenario: [provider-adapters/gateway-support-declared] 能力声明驱动可用性

- **WHEN** Agent 未声明 gateway 路由支持或声明为 false
- **THEN** 需要 gateway 路由的模型显示不可用，原因为 `gateway_unsupported`，且不能创建、切换或启动该 turn

#### Scenario: [provider-adapters/gateway-unsupported-fails-closed] 不注册令牌

- **WHEN** Daemon 解析出的 turn 快照为 gateway 路由但当前 Adapter 不支持
- **THEN** Daemon 返回 failed_precondition，不注册网关令牌、不启动 worker

### Requirement: 通用 CLI 适配器的网关凭据隔离

当 `route=gateway` 时，通用 CLI 适配器 MUST 向子进程注入网关地址与短期令牌，MUST 清理继承环境中的上游 API Key 与端点覆盖变量，MUST 使用会话级、跨 worker 稳定的配置目录隔离用户配置；MUST NOT 让子进程直连上游。令牌轮换导致进程重启时，Adapter MUST 通过原生会话引用恢复，MUST NOT 丢弃原生历史。

#### Scenario: [provider-adapters/cli-gateway-env] 只持有网关凭据

- **WHEN** 通用 CLI Agent 以 gateway 路由启动 turn
- **THEN** 子进程环境包含网关地址与短期令牌，不包含任何上游 Key，请求发往 loopback 网关

#### Scenario: [provider-adapters/cli-gateway-token-rotation] 每轮新令牌

- **WHEN** 同一会话连续启动两个 gateway turn
- **THEN** 第二次 turn 的子进程使用第二轮令牌，不复用已撤销的令牌

#### Scenario: [provider-adapters/cli-gateway-resume] 重启后恢复原生会话

- **WHEN** gateway 令牌轮换需要重启 ACP 子进程
- **THEN** 新进程通过账本中的原生引用恢复会话，不重新注入完整历史

### Requirement: Adapter 声明 transcript 来源

每个 Adapter MUST 声明其 durable transcript 来源为 `native-tail` 或 `daemon-synthesis`。来源为 `native-tail` 时，Adapter MUST 把原生会话行交给 Daemon 的 transcript sink 持久化，并跳过播种/引导行；来源为 `daemon-synthesis` 时，Adapter MUST NOT 自行持久化 transcript，Daemon MUST 从其归一化 `AgentEvent` 合成与 Claude Code 兼容的行。

#### Scenario: [provider-adapters/transcript-source] 来源声明决定行产出

- **WHEN** Daemon 运行一个 turn
- **THEN** `native-tail` Adapter 的原生行经 sink 进入 durable，`daemon-synthesis` Adapter 的行由 Daemon 按事件流合成

#### Scenario: [provider-adapters/transcript-source-native-tail] 原生行跳过播种

- **WHEN** `native-tail` Adapter 的原生文件中包含上下文播种行
- **THEN** Daemon 跳过这些行，不把它们写入客户端可见 transcript

### Requirement: Adapter 声明原生上下文能力

每个 Adapter MUST 在 AgentDescriptor 中声明原生上下文能力：是否支持原生会话、是否支持 resume、是否支持结构化导出、播种方式（原生 JSONL / 原生注入 / ACP prompt / 无）以及原生 home 是否跨 worker 保留。Adapter MUST 只声明自己能实际执行的能力，MUST NOT 伪造支持。Adapter MAY 声明 `resetCommands`：该 CLI 在此 transport 下本地拦截、且会丢弃既有上下文的裸命令名（不含前导 `/`）；Daemon 只按此声明应用重置语义。

#### Scenario: [provider-adapters/native-context-capabilities] 能力声明驱动选择

- **WHEN** Daemon 判断某个 Agent 能否原生复用或接收上下文播种
- **THEN** 它读取该 Agent 的原生上下文能力声明，不按 Agent 名称猜测

#### Scenario: [provider-adapters/native-context-export] 导出能力可用

- **WHEN** 源 Agent 声明结构化导出
- **THEN** 跨 Agent 转移优先使用其原生导出；导出不可用时回退到 durable transcript

#### Scenario: [provider-adapters/native-context-reset-commands] 重置命令声明

- **WHEN** Adapter 声明 `resetCommands`
- **THEN** 名称去重、无前导 `/`、仅包含该 transport 下会丢弃上下文且无参数执行的命令

### Requirement: 原生上下文引用与 bundle 由 Daemon 显式传入

Daemon MUST 在每轮显式向 Adapter 传入原生上下文引用与可选的上下文 bundle；`TurnInput.input` MUST 始终是用户原始输入。Adapter MUST NOT 依赖 worker 上次 turn 的残留状态推断原生会话，MUST NOT 把播种包装文本写入用户可见输入。命令轮 MUST 额外设置 `TurnInput.command = true`；Adapter MUST 保持该输入原样，MUST NOT 在 `command` 为真时把 fallback 上下文拼到 prompt 前。

#### Scenario: [provider-adapters/native-context-ref] 每轮显式传引用

- **WHEN** Daemon 启动一个已有原生会话的 turn
- **THEN** TurnInput 携带该 turn 的原生上下文引用，Adapter 使用该引用而不是内存残留

#### Scenario: [provider-adapters/native-context-bundle] 上下文通过 bundle 传递

- **WHEN** 切换到新 Agent 或需要增量注入
- **THEN** Daemon 通过 ContextBundle 传递翻译后的上下文，Adapter 按自身能力播种；原始用户输入不被改写

#### Scenario: [provider-adapters/turn-input-command] 命令轮标记

- **WHEN** 用户输入是 `/name args`
- **THEN** `TurnInput.input` 保持原样，`TurnInput.command` 为 true；Adapter 不改写或前置文本

### Requirement: 原生会话播种与恢复是一次性的

Adapter MUST 对同一个原生会话最多播种一次完整上下文；播种成功后 MUST 返回可提交的原生引用。播种失败 MUST fail-closed 并暴露可诊断错误，MUST NOT 假装成功。Adapter MUST 支持转移幂等标记，使 Daemon 在重试时能判断是否已注入。当 `TurnInput.command = true` 且原生播种失败时，Adapter MUST 以 `context_handoff_failed` 失败，MUST NOT 回退到 prompt 前缀；Codex 这类由 Adapter 自行展开自定义 prompt、文本回退不破坏命令语义的 Adapter MAY 继续使用文本回退。

#### Scenario: [provider-adapters/native-context-seed-inject] 结构化播种

- **WHEN** 目标 Agent 支持结构化原生注入
- **THEN** Adapter 把完整上下文注入新原生会话一次，并返回可提交的引用

#### Scenario: [provider-adapters/native-context-seed-prompt] Prompt 播种

- **WHEN** 目标 Agent 只能通过首轮 prompt 播种
- **THEN** Adapter 把上下文渲染进首轮 prompt，并在成功后返回原生引用

#### Scenario: [provider-adapters/native-context-seed-failure] 播种失败

- **WHEN** 原生播种被目标 Agent 拒绝或不可用，且该轮不是命令轮
- **THEN** Adapter 返回稳定错误，Daemon 回退到文本 handoff 或新会话，不伪造原生续接

#### Scenario: [provider-adapters/command-context-failure-closed] 命令轮播种失败

- **WHEN** 命令轮的原生播种失败，且 Adapter 不能在保持命令语义的前提下使用文本回退
- **THEN** Adapter 返回 `context_handoff_failed`，不发送被前缀污染的 prompt

#### Scenario: [provider-adapters/native-transfer-idempotent] 重试不重复注入

- **WHEN** Daemon 因崩溃或超时重试一次未确认的播种
- **THEN** Adapter 能通过转移标记判断是否已注入，避免重复上下文

### Requirement: 原生 home 与会话存储跨 worker 保留

声明 `persistentHome` 的 Adapter MUST 使用稳定的原生 home/配置目录，并在 close 时 MUST NOT 删除包含原生会话的目录。worker 重建或 Daemon 重启后，Adapter MUST 能从稳定 home 恢复原生会话；home 缺失或不可读时 MUST 显式报告不可恢复。

#### Scenario: [provider-adapters/native-home-persistent] close 不删除原生 home

- **WHEN** 会话关闭 worker 或切换 Agent
- **THEN** 该 Agent 的原生 home 与会话数据仍保留，供后续恢复

#### Scenario: [provider-adapters/native-home-resume] 重建后恢复

- **WHEN** worker 因崩溃或重启被重建
- **THEN** Adapter 从稳定 home 恢复原生会话，而不是创建新会话

### Requirement: 原生会话标识是 Daemon 内部句柄

原生会话标识 MAY 在 Adapter 与 Daemon 之间传递，但 MUST NOT 出现在客户端可见事件、durable payload、服务端存储或日志中。Adapter MUST 使用稳定的内部事件把原生引用交给 Daemon，由 Daemon 写入本地账本。

#### Scenario: [provider-adapters/native-session-id-private] 客户端不可见

- **WHEN** Adapter 绑定或恢复一个原生会话
- **THEN** 客户端事件与 durable payload 只包含归一化元数据，不包含 native id

#### Scenario: [provider-adapters/native-session-id-no-log] 日志不泄漏

- **WHEN** Adapter 记录错误或诊断
- **THEN** 日志不包含 native session id、原始协议帧或凭据

### Requirement: 通用 CLI 使用 ACP 传输

Gemini、Qwen、opencode、Kimi 与 DeepSeek Harness 适配器 MUST 通过 ACP（JSON-RPC over stdio）启动并与 CLI 通信，MUST 完成 initialize 能力探测，MUST 使用 `session/new`、`session/load`、`session/resume` 与 `session/prompt` 管理原生会话；MUST NOT 使用自定义常驻 JSON 帧协议。DeepSeek Harness MUST 以 `--profile acp` 启动。

#### Scenario: [provider-adapters/acp-initialize] 初始化与能力探测

- **WHEN** 通用 CLI Adapter 启动
- **THEN** 它发送 ACP initialize 并记录协议版本、loadSession/resume 支持、prompt 能力与 Agent 版本；不支持的协议版本 fail-closed

#### Scenario: [provider-adapters/acp-session-attach] 恢复原生会话

- **WHEN** Daemon 传入已有 ACP 会话引用
- **THEN** Adapter 优先 `session/resume`，否则 `session/load`，并抑制 load 期间的历史 replay，避免重复输出

#### Scenario: [provider-adapters/acp-permission] 权限映射

- **WHEN** ACP Agent 发出权限请求
- **THEN** Adapter 映射为带关联标识的权限请求，并把允许/拒绝结果回传 ACP

#### Scenario: [provider-adapters/acp-cancel-cleanup] 取消与清理

- **WHEN** 中断 turn 或关闭会话
- **THEN** Adapter 发送 `session/cancel`（如支持），清理进程树；关闭时 MUST NOT 删除原生会话目录

#### Scenario: [provider-adapters/acp-crash-recovery] 崩溃恢复

- **WHEN** ACP 子进程崩溃
- **THEN** 当前 turn 失败、会话回到 completed；下一轮按账本引用恢复，失败则全量播种或文本回退

### Requirement: ACP 思考块按段累积

通用 CLI ACP 适配器 MUST 在适配器边界累积 `agent_thought_chunk`。同一思考段内的多条文本块 MUST 使用同一个 reasoning item id；每次发出的 `item_completed` MUST 携带该段截至当前的完整文本；MUST NOT 使用到达时间为每个 chunk 生成新 id。思考段 MUST 在可见内容事件（agent 文本、工具调用/更新）或 turn 边界（完成、失败、取消、中断、下一 turn 开始）终止；终止后的下一批思考块 MUST 分配新的 item id。空文本或非文本 chunk MUST 被忽略，MUST NOT 生成 reasoning item，也 MUST NOT 改变当前段。两个不同且均存在的 `messageId` MUST 视为两个段；缺失 `messageId` MUST NOT 单独切段；`messageId` MUST NOT 直接作为 item id。

#### Scenario: [provider-adapters/acp-thought-accumulate] 同一思考段累积

- **WHEN** Kimi 等 ACP Agent 在同一思考段连续发出多条无 `messageId` 或相同 `messageId` 的 `agent_thought_chunk`（含同一毫秒到达）
- **THEN** 它们使用同一个 item id，每次快照携带累计完整文本，客户端最终只渲染一个思考块

#### Scenario: [provider-adapters/acp-thought-segments] 可见内容与 turn 边界切段

- **WHEN** 思考块之间出现 agent 文本、工具调用/更新，或 turn 完成/取消/中断/下一 turn 开始
- **THEN** 当前段终止，后续思考块获得新的 item id，不与旧段合并

#### Scenario: [provider-adapters/acp-thought-ignore-empty] 空块与非文本块忽略

- **WHEN** Agent 发出空文本或非文本 thought chunk
- **THEN** 不生成 reasoning item，当前段 id 与文本不变

### Requirement: 同一 reasoning 快照合并为一条 durable 行

Daemon 的 `daemon-synthesis` durable 行 MUST 将同一 reasoning item id 的连续快照合并为一条 `thinking`/`redacted_thinking` 行，并在段边界（不同 reasoning id、文本、工具或 turn 结束）flush。durable 回放时同一 id MUST 只呈现一个 reasoning item，文本取最后快照。

#### Scenario: [provider-adapters/acp-thought-history] durable 回放合并快照

- **WHEN** 同一 reasoning item id 的多个快照进入 daemon-synthesis durable
- **THEN** 只合成一条 `thinking`/`redacted_thinking` 行，回放得到一个 reasoning item，文本为最后快照

### Requirement: Agent 命令目录可选能力

Provider adapter MAY 通过可选 `listCommands` 暴露当前 Agent 真实声明的斜杠命令。命令目录 MAY 包含 adapter 静态声明的内建命令，但 MUST 使用共享模型（`name` 不含前导 `/`、`description`、可选 `argument_hint`、`aliases`、`builtin`、`source`）并返回 `ready`、`unsupported`、`unavailable` 或 `error` 状态。未实现该能力的 adapter MUST 由 `SessionWorker` 返回 `unsupported`，MUST NOT 由 Daemon 猜测或伪造命令。命令目录 MUST 只读：MUST NOT 执行命令、MUST NOT 读取命令定义以外的文件、MUST NOT 修改会话状态或写入事件。

#### Scenario: [provider-adapters/command-list-contract] 命令目录契约

- **WHEN** 客户端请求一个实现了 `listCommands` 的 adapter 的命令目录
- **THEN** 返回规范化后的命令列表与状态，名称不含前导 `/`，同名项去重且内置项优先

#### Scenario: [provider-adapters/command-list-unsupported] 未实现能力

- **WHEN** 当前 Agent 的 adapter 未实现 `listCommands`
- **THEN** Worker 返回 `state=unsupported`、`code=commands_unsupported`，不启动任何进程

#### Scenario: [provider-adapters/native-builtin-catalog] 静态内建目录

- **WHEN** adapter 声明了不依赖进程探测的内建命令
- **THEN** 命令目录包含这些命令，标记 `builtin=true` 与来源，读取目录不执行命令或写事件

### Requirement: 命令查询参数

`listCommands` MUST 接受 `cachedOnly` 与 `refresh`：`cachedOnly` 为真时 MUST NOT 启动新进程或 ACP peer，只能返回已有缓存、adapter 静态内建目录或 `unavailable`；`refresh` 为真时 MAY 重新探测（仅在会话 completed 时由 Daemon 传入）。探测 MUST 有超时并以状态结果降级，MUST NOT 抛出未处理异常。

#### Scenario: [provider-adapters/command-list-cached-only] 只读缓存

- **WHEN** 会话 running/pending，Daemon 以 `cachedOnly` 请求命令目录
- **THEN** adapter 返回缓存、静态内建目录或 `unavailable/turn_running`，不启动新进程

#### Scenario: [provider-adapters/command-list-cached-only-static] 静态目录绕过进程缓存

- **WHEN** adapter 有静态内建命令目录但尚未产生任何进程探测缓存
- **THEN** `cachedOnly` 返回该静态目录，不启动进程或读盘

### Requirement: 本地命令事件

Provider adapter MAY 通过 `local_command` 事件返回不产生模型输出的本地命令结果，事件 MUST 携带 `name` 与 `output`，MAY 携带 `args`、`isError` 与稳定 `code`。该事件 MUST NOT 单独使 turn 失败；adapter MUST 在其后发出 `completed` 或 `error` 终态。Daemon 的 daemon-synthesis 路径 MUST 持久化并投影该事件；native-tail adapter MAY 不使用该事件。

#### Scenario: [provider-adapters/local-command-event] 本地命令事件消费

- **WHEN** adapter 对一个不产生模型 turn 的命令发出 `local_command` 与 `completed`
- **THEN** Daemon 持久化本地命令结果并将其投影到该命令的用户消息

#### Scenario: [provider-adapters/local-command-error] 本地错误不 fail turn

- **WHEN** adapter 发出带 `isError=true` 与 `code=command_invalid_argument` 的 `local_command`，随后发出 `completed`
- **THEN** turn 状态为 completed，错误只作为命令输出展示

### Requirement: 图片附件投递契约

Daemon MUST 按 Agent 与模型能力选择 `attachmentDelivery`：仅当两者均声明 `vision` 且 route 不丢失图片时选择 `native`，否则选择 `path`。`native` 时 Adapter MUST 用原生 image block 发送图片；`path` 时 Daemon MUST 把 workspace 相对路径与读取提示追加到 `TurnInput.input`，Adapter MUST 原样发送。Adapter MUST NOT 把图片 base64 写入 durable 事件、客户端事件或日志。`native` 读取或投递失败 MUST 降级为 `path` 并在同一 turn 继续。命令轮 MUST NOT 携带图片附件。

#### Scenario: [provider-adapters/attachment-native-delivery] 原生图片投递

- **WHEN** Claude 与所选模型均支持 vision，且 route 不是跨协议 gateway
- **THEN** Daemon 选择 `native`，adapter 用原生 image block 发送图片，prompt 不追加路径提示

#### Scenario: [provider-adapters/attachment-path-fallback] 路径回退投递

- **WHEN** Agent 或模型不支持 vision，或 route 为跨协议 gateway
- **THEN** Daemon 选择 `path`，prompt 包含 workspace 相对路径与读取提示，adapter 只发送文本

#### Scenario: [provider-adapters/attachment-native-failure-fallback] 原生投递失败降级

- **WHEN** `native` 投递因读取失败或超限无法完成
- **THEN** adapter 或 Daemon 在同一 turn 降级为 `path` 并继续执行，不伪造图片已送达

#### Scenario: [provider-adapters/attachment-no-media-in-events] 事件不携带图片字节

- **WHEN** adapter 完成一次带图片的 turn
- **THEN** 它发出的事件与 durable 载荷只含附件元数据，不含 base64 或本地私有路径

#### Scenario: [provider-adapters/attachment-command-no-images] 命令轮不携带图片

- **WHEN** 用户输入斜杠命令并附加图片
- **THEN** Daemon 在调用 adapter 前拒绝该轮，adapter 不会收到图片附件

### Requirement: 命令查询的探测凭据边界

`AgentCommandQuery` MAY 携带 `gateway`（网关 URL、短期令牌、inbound protocol），供 adapter 在不产生模型 turn 的前提下完成 CLI initialize 与命令读取。该凭据 MUST 只用于 daemon-local 的本次探测，MUST 短期有效；adapter MUST NOT 持久化该凭据，MUST NOT 将其写入事件、transcript、日志或错误详情，MUST NOT 将其转发给手机中继帧。`route=gateway` 且未提供该凭据时，adapter MUST 优先返回已有缓存，无缓存时返回 `unavailable/probe_requires_turn`，MUST NOT 以 native 环境冒充网关探测。

#### Scenario: [provider-adapters/command-query-gateway-token] 短期凭据只用于探测

- **WHEN** Daemon 在 gateway 路由下调用 adapter 的 `listCommands`
- **THEN** adapter 只在初始化子进程时使用该凭据，返回结果不包含令牌，事件与 transcript 不含令牌

### Requirement: 上下文窗口用量归一化

Adapter MUST 在可得到当前模型响应 usage 时发出 `context_usage` 归一化事件，包含 `usedTokens` 与可选的 `windowTokens`；MUST NOT 用整轮累计 usage 代替当前上下文占用。Provider 无法提供 used 或 window 时 MUST NOT 伪造事件。

#### Scenario: [provider-adapters/context-usage-claude] Claude 逐响应上下文用量

- **WHEN** Claude 原生 assistant 消息携带 usage
- **THEN** Adapter 发出 `context_usage`，used 为 `input_tokens + cache_creation_input_tokens + cache_read_input_tokens + output_tokens`；存在 `iterations` 时取最后一条非 advisor/compaction 的有效迭代

#### Scenario: [provider-adapters/context-usage-codex] Codex 上下文用量

- **WHEN** Codex 收到 `thread/tokenUsage/updated`
- **THEN** Adapter 发出 `context_usage`，used 为 `last.inputTokens + last.outputTokens`，并在可得到时携带 `modelContextWindow`

#### Scenario: [provider-adapters/context-usage-unavailable] 无数据不伪造

- **WHEN** Provider 没有当前响应的 usage 或窗口信息
- **THEN** Adapter 不发出 `context_usage`，Daemon 不生成上下文窗口用量

### Requirement: AgentDescriptor 声明运行中追加输入能力

每个可用的 Agent 适配器 MUST 在 AgentDescriptor 中声明是否支持运行中追加输入（steering）；未声明 MUST 视为不支持。声明支持的适配器 MUST 实现 `steer`，把普通文本用户消息投递到当前 active turn，MUST NOT 创建新 turn、MUST NOT 等待 turn 结束后再投递。未声明或声明不支持的适配器 MUST 拒绝 steering。能力 MUST 来自适配器的实际实现，MUST NOT 根据 Agent 名称或 Provider 家族推断。

#### Scenario: [provider-adapters/descriptor-steering] 能力按适配器声明

- **WHEN** 客户端读取 Agent 列表或为某个 Agent 创建会话
- **THEN** 系统暴露该适配器声明的 steering 能力；Claude 与 Codex 声明支持，ACP 系适配器声明不支持

#### Scenario: [provider-adapters/descriptor-steering-delivery] 支持者注入当前 turn

- **WHEN** 声明支持 steering 的适配器收到运行中的 `steer` 输入
- **THEN** 适配器把该输入投递到当前 turn 的同一会话/同一轮上下文，不创建新 turn

#### Scenario: [provider-adapters/descriptor-steering-unsupported] 不支持者明确拒绝

- **WHEN** 声明不支持 steering 的适配器收到 `steer` 输入
- **THEN** 适配器返回明确的 unsupported 错误，MUST NOT 静默排队或伪造成功

### Requirement: Steering 成功语义

`ProviderAdapter.steer()` 返回成功 MUST 表示 provider 已把消息并入 active turn，且该 turn 会消费这条消息；当 turn 已结束、provider 拒绝或无法保证消费时，`steer()` MUST 抛错。适配器 MUST NOT 仅因本地输入队列仍可写就返回成功。

#### Scenario: [provider-adapters/steering-delivery-contract] 成功即保证消费

- **WHEN** Daemon 调用 `steer()` 并收到成功
- **THEN** provider 保证该消息会被当前 turn 消费；否则 `steer()` 必须抛错，Daemon 不写 durable 行

### Requirement: Worker 提供运行中模式控制

声明 `execModeSwitch = live` 的适配器 MUST 提供 `switchMode(mode)`：成功 MUST 表示 active turn 的后续请求使用新模式；未知或未声明模式 MUST 返回可诊断错误，且 MUST NOT 改变当前运行。声明 `restart` 的适配器 MUST NOT 依赖该方法应用 active turn 的切换；被调用时 MUST 明确拒绝或返回不支持，MUST NOT 静默忽略。

#### Scenario: [provider-adapters/worker-switch-mode-live] live 模式控制

- **WHEN** Daemon 对 `execModeSwitch = live` 的 adapter 在 active turn 中调用 `switchMode('plan')`
- **THEN** adapter 把当前运行切换到 plan 并返回成功；后续请求按 plan 执行

#### Scenario: [provider-adapters/worker-switch-mode-restart] restart 不使用运行中模式控制

- **WHEN** Daemon 面对 `execModeSwitch = restart` 的 adapter 需要应用新模式
- **THEN** 它不调用 `switchMode`，而是以新模式的续跑 turn 应用，adapter 不伪造运行中切换

### Requirement: AgentDescriptor 声明计划审批能力

声明 `plan` 模式的适配器 MAY 在 AgentDescriptor 中声明 `planApproval`，包含 `placement`（in_turn / post_turn）、选项列表、可选实现提示与 fresh-context preamble。`in_turn` MUST 提供运行中响应方法；`post_turn` 由 Daemon 在回合结束后创建审批。选项 MUST 有稳定唯一 id 与 kind（approve / reject / feedback），`targetMode` MUST 属于该适配器声明的模式；`freshContext` 只允许声明支持的适配器。未声明 plan 的适配器 MUST NOT 声明 planApproval。适配器 MUST NOT 从 CLI 输出推断选项。

#### Scenario: [provider-adapters/descriptor-plan-approval] 能力按适配器声明

- **WHEN** 客户端读取声明 planApproval 的 Agent
- **THEN** 系统暴露其 placement 与选项，未声明 plan 的 Agent 不显示计划审批能力

#### Scenario: [provider-adapters/plan-approval-options] 选项契约合法

- **WHEN** 适配器声明重复 id、非法 targetMode 或在不支持的适配器上声明 freshContext
- **THEN** 该声明无效并返回可诊断错误，不启用计划审批

### Requirement: Worker 提供就地计划审批响应

`placement = in_turn` 的适配器 MUST 提供 `respondPlanApproval(approvalId, optionId, feedback?)`：成功 MUST 表示适配器已按选项应用目标模式并放行/拒绝 Agent 的审批请求；失败 MUST 返回可诊断错误，MUST NOT 假装已批准，MUST NOT 自动改为其他选项。`placement = post_turn` 的适配器 MAY 不实现该方法，由 Daemon 启动实现轮。

#### Scenario: [provider-adapters/worker-respond-plan-approval] 就地响应

- **WHEN** Daemon 对 in_turn 适配器提交计划审批选项
- **THEN** adapter 应用目标模式并放行/拒绝，返回成功；失败时返回错误且不改变 Agent 状态

#### Scenario: [provider-adapters/plan-approval-post-turn] 回合后由 Daemon 编排

- **WHEN** 适配器声明 post_turn
- **THEN** Daemon 不要求 adapter 实现运行中响应，而是按选项启动实现轮或不启动

### Requirement: 计划事件归一化

适配器 MUST 以归一化事件报告计划：`plan_proposed` 携带计划正文与来源（tool input、plan item、final text 之一）；`plan_approval_request` 携带审批标识、计划正文、适配器声明的选项、上下文用量与 turn 标识。事件 MUST NOT 泄漏原始 JSON-RPC 或 CLI 原始输出；缺失计划正文时 MUST NOT 发出计划审批请求。

#### Scenario: [provider-adapters/plan-proposed-event] 计划正文事件

- **WHEN** 适配器捕获到 plan turn 的计划正文
- **THEN** 它发出 `plan_proposed`，包含正文与来源，不包含原始 CLI 输出

#### Scenario: [provider-adapters/plan-approval-request-event] 审批请求事件

- **WHEN** in_turn 适配器需要计划决策
- **THEN** 它发出 `plan_approval_request`，包含 approvalId、正文、选项、上下文用量与 turnId

### Requirement: TurnInput 携带 fresh-context 标志

`TurnInput` MUST 支持 `freshNativeContext`，表示实现轮必须创建新的原生上下文。只有声明支持 fresh context 的适配器可以接受 true；不支持者 MUST 返回 `fresh_context_unsupported`，MUST NOT 静默复用旧上下文或伪造新会话。该标志 MUST NOT 改变普通 turn 的默认续接行为。

#### Scenario: [provider-adapters/fresh-context-input] fresh 标志按能力处理

- **WHEN** Daemon 以 `freshNativeContext = true` 启动 turn
- **THEN** 支持者创建新原生上下文；不支持者返回 `fresh_context_unsupported`，不执行该轮
