# events Specification

## Purpose

定义事件信封、单调游标、append-only 语义与断线续传行为，使 CLI、桌面端与移动端都能以事件作为会话状态的最终依据。

## Requirements

### Requirement: 事件信封

每个事件 MUST 包含会话标识、事件类型、单调游标与载荷；载荷 MUST 足以让客户端重建对应的会话/turn 状态变化。

#### Scenario: [events/envelope] 事件包含标识、类型、游标与载荷

- **WHEN** 会话或 turn 发生状态变化
- **THEN** 系统产生一个事件，包含会话标识、事件类型、单调游标与对应载荷

### Requirement: 游标单调且事件 append-only

事件游标 MUST 严格单调递增；已发布事件 MUST NOT 被修改。除用户显式删除项目并选择删除 AgentGo 关联资源外，已发布事件 MUST NOT 被删除，后续事件 MUST 追加在末尾；读取、路径不可用、后台清理或其他非用户主动操作 MUST NOT 删除事件。

#### Scenario: [events/cursor-monotonic] 新事件游标严格递增

- **WHEN** 系统连续产生多个事件
- **THEN** 每个事件的游标都大于此前事件，且此前事件的载荷保持不变

#### Scenario: [events/project-purge-exception] 用户主动删除项目资源可删除会话事件

- **WHEN** 用户显式删除项目并选择删除 AgentGo 关联资源
- **THEN** 该项目会话的事件 MAY 被删除；其他项目或会话的事件 MUST NOT 受影响，读取与后台操作仍不得删除事件

### Requirement: 从游标订阅

客户端 MUST 能按游标获取事件：订阅时系统 MUST 只返回该游标之后的事件并按游标顺序输出；移动端 MAY 通过变更通知触发的分页拉取获得同一语义，分页 MUST 只返回游标之后的事件。变更通知 MAY 合并、重复或丢失，MUST NOT 替代按游标的完整读取。

#### Scenario: [events/subscribe-from-cursor] 只收到游标之后的事件

- **WHEN** 客户端携带游标 C 订阅事件
- **THEN** 系统按顺序返回游标大于 C 的事件，不返回游标小于或等于 C 的事件

#### Scenario: [events/pull-from-cursor] 通知后按游标分页拉取

- **WHEN** 移动端收到含最新游标的 durable 变更通知并携带本地游标 C 分页拉取
- **THEN** 系统只返回游标大于 C 的事件并按游标顺序输出，移动端最终追平通知中的最新游标

### Requirement: 断线续传不重不漏

订阅连接断开后，客户端 MUST 能携带最后收到的游标重新订阅；系统 MUST 返回断线期间遗漏的全部事件，且 MUST NOT 重复返回已确认的事件。

#### Scenario: [events/resume-no-gap] 断线后按游标补齐

- **WHEN** 订阅在收到游标 C 后断开，客户端随后携带 C 重新订阅
- **THEN** 系统返回游标大于 C 的全部事件，每个事件恰好一次，顺序与原始产生顺序一致

### Requirement: 事件按会话隔离

订阅某个会话的事件流 MUST 只返回该会话的事件；MUST NOT 向订阅方泄漏其他会话或 turn 的事件。

#### Scenario: [events/session-scoped] 不接收其他会话事件

- **WHEN** 客户端订阅会话 A 的事件流，同时会话 B 产生事件
- **THEN** 订阅方只收到会话 A 的事件，不收到会话 B 的任何事件

### Requirement: 事件是客户端最终状态依据

客户端 MUST 能以收到的事件作为会话状态的最终依据；RPC 响应 MAY 用于乐观更新，但状态冲突时 MUST 以事件为准。

#### Scenario: [events/event-wins-over-response] 事件覆盖乐观响应

- **WHEN** RPC 响应与随后收到的事件对同一状态给出不同结果
- **THEN** 客户端采用事件中的状态作为最终状态

### Requirement: turn.started 携带 TurnSnapshot

`turn.started` 事件 MUST 携带本轮 TurnSnapshot；客户端 MUST 能仅凭该事件确定本轮使用的模型、effort、route 与有效上游信息。

#### Scenario: [events/turn-started-snapshot] 事件包含快照

- **WHEN** 系统发出 `turn.started`
- **THEN** 事件载荷包含完整 TurnSnapshot，后续客户端状态更新以该快照为准

### Requirement: turn.completed 携带实际模型与 usage

`turn.completed` MUST 携带实际使用的模型、route、usage 与是否发生 fallback（默认 false）；客户端 MUST 能据此展示本轮实际模型。usage MUST 在可得时包含总输入 token、缓存命中子集、输出 token 与模型请求数；缺失字段 MUST 省略而不是伪造。token 值 MUST 为本 turn 内各模型响应之和；模型请求数 MUST 按可观测响应计数。当本 turn 发生 live 模型切换时，实际模型 MUST 为切换后的模型，usage MUST 仍包含本轮所有模型响应之和，客户端 MUST NOT 假设整轮只使用快照模型。

#### Scenario: [events/turn-completed-actual] 完成事件含实际模型

- **WHEN** turn 完成
- **THEN** 事件载荷包含实际模型与 usage，客户端不依赖请求参数推断本轮模型

#### Scenario: [events/usage-breakdown] 完成事件含缓存与请求数

- **WHEN** 适配器在 turn 中上报了缓存命中与模型响应次数
- **THEN** `turn.completed` 的 usage 包含缓存命中子集与模型请求数；未上报的字段不出现

#### Scenario: [events/turn-completed-live-switch] live 切换后归属新模型

- **WHEN** 运行中完成一次 live 模型切换，随后 turn 完成
- **THEN** `turn.completed` 的实际模型为切换后的模型，usage 为切换前后各模型响应之和

### Requirement: 模型与思考强度变更事件

`SetSessionModel` 成功后系统 MUST 发出 `session.model.changed` 与/或 `session.effort.changed` 事件；载荷 MUST 包含新值、`effectiveAt`、`reason`，并在 `effectiveAt = current_turn` 时包含 `restart` 与 `turnId`。`effectiveAt` MUST 为 `current_turn` 或 `next_turn`；`reason` MUST 为 `user`、`agent_switch` 或 `auto_fallback`：`SetSessionModel` 缺省为 `user`，请求带 `auto_fallback = true`（客户端因当前模型不可见/未登录自动回退）时 MUST 为 `auto_fallback`，由切换 Agent 携带模型变更时 MUST 为 `agent_switch`。live 成功 MUST 标记 `restart = false`；restart 成功 MUST 标记 `restart = true` 且 `turnId` 指向续跑 turn；无 active turn 时 MUST 为 `next_turn`。失败 MUST NOT 产生变更事件。相同值重复提交 MUST NOT 产生重复事件。

#### Scenario: [events/model-changed-current-turn] live 即时生效事件

- **WHEN** 客户端在运行中以 live 策略切换模型
- **THEN** 系统发出模型变更事件，载荷标记 `effectiveAt = current_turn`、`restart = false` 与 turnId，当前快照不被重写

#### Scenario: [events/model-changed-current-turn-restart] restart 即时生效事件

- **WHEN** 客户端在运行中以 restart 策略切换模型
- **THEN** 系统发出模型变更事件，载荷标记 `effectiveAt = current_turn`、`restart = true` 与续跑 turnId

#### Scenario: [events/model-changed-next-turn] 事件表明下一轮生效

- **WHEN** 会话没有 active turn，客户端切换模型或 effort
- **THEN** 变更事件标记 `effectiveAt = next_turn`，不包含 turnId

#### Scenario: [events/model-changed-idempotent] 相同值不重复发事件

- **WHEN** 客户端重复提交相同模型与 effort
- **THEN** 系统返回成功，但不发出重复的变更事件

#### Scenario: [events/model-changed-auto-fallback] 自动回退事件标记

- **WHEN** 客户端以 `auto_fallback = true` 调用 `SetSessionModel`，或未标记地手动切换模型
- **THEN** 前者的 `session.model.changed`（及同时产生的 `session.effort.changed`）载荷 `reason` 为 `auto_fallback`，后者为 `user`；相同值重复提交不发出重复事件

### Requirement: 实时流与持久化流分离

系统 MUST 保持 durable 与 live 两条逻辑流。durable 流 MUST 持久化为会话事件并维护单调游标；live 流 MUST NOT 写入持久化事件、MUST NOT 推进客户端游标。客户端 MAY 通过同一订阅通道同时接收 durable 变更通知与 live 事件；通道合并 MUST NOT 改变两条流的持久化与游标语义。进行中 `turn.snapshot` MUST 只包含当前 turn 中尚未进入 durable 行的进行中项，MUST NOT 携带已持久化的消息历史，且 MUST 受单帧字节预算约束。

#### Scenario: [events/durable-message-rows] durable 一消息一行

- **WHEN** 一个 turn 完成
- **THEN** durable 行包含该轮的 `user`/`assistant`（及 `system`/`attachment`）行以及 `turn.started` 与终态 Daemon 行；不出现 `turn.delta`、`turn.item.started`/`turn.item.completed` 行；终态 Daemon 行不携带 `text` 或 `transcript`

#### Scenario: [events/live-not-persisted] live 事件不入库

- **WHEN** Agent 流式输出文本、工具 item 与 thinking
- **THEN** 订阅 live 流的客户端收到 `turn.delta`/`turn.item.started`/`turn.item.completed`，但 durable 事件与游标不包含这些事件

#### Scenario: [events/live-snapshot] 订阅时补发进行中快照

- **WHEN** 客户端在 turn 进行中订阅 live 流，且该 turn 已有大量 durable 行与少量进行中项
- **THEN** 系统先发送该 turn 的内存 `turn.snapshot`，只包含尚未进入 durable 行的进行中项，再继续发送后续 live 事件；快照不包含已持久化的历史项且不超过字节预算

#### Scenario: [events/merged-transport] 合并订阅不改变流语义

- **WHEN** 客户端通过同一订阅通道同时接收 durable 变更通知与 live 事件
- **THEN** durable 通知只触发按游标拉取且不携带事件正文，live 事件仍不入库、不推进 durable 游标

### Requirement: 订阅流内存有界

Daemon MUST 为 durable 与 live 订阅提供有界内存。durable 订阅 MUST 按持久化游标从事件存储续读，MUST NOT 为每个订阅者缓存无上限的已发布事件。live 订阅的待发送事件 MUST 同时限制条数与字节数；消费者落后导致缓冲超限时，Daemon MUST 立即释放该订阅缓冲并停止投递，以可重试的 `RESOURCE_EXHAUSTED` 错误结束该 live 流。live 断流 MUST NOT 丢失或推进 durable 游标。客户端 MUST 能从 durable 游标补齐事件，并独立重新订阅 live；新 live 订阅继续按「订阅时补发进行中快照」恢复当前 turn 状态。

#### Scenario: [events/durable-subscription-cursor] 暂停 durable 消费后补齐

- **WHEN** durable 订阅者暂停读取期间会话产生新事件
- **THEN** 订阅者不持有随事件数增长的内存缓冲；恢复读取后按顺序收到游标之后的所有事件，每个事件恰好一次

#### Scenario: [events/live-subscription-bounded] 慢 live 消费者被断开

- **WHEN** live 订阅者消费速度低于事件产生速度，待发送事件超过条数或字节上限
- **THEN** Daemon 立即释放该订阅的缓冲并停止投递，live 流以可重试错误结束

#### Scenario: [events/live-reconnect-independent] live 断流不影响 durable

- **WHEN** live 流因消费者落后而结束
- **THEN** 客户端只重新订阅 live，不中断 durable 流；durable 继续按游标补齐，新 live 流以当前 turn 快照恢复状态

### Requirement: durable transcript 使用 ThreadItem 风格

durable transcript MUST 由 `row_kind='line'` 的 durable 行解析为 `TranscriptItem`（`agentMessage`、`reasoning`、`toolCall`、`raw`），并包含 id、status、生命周期与工具结果字段。工具调用与结果 MUST 合并在同一个 `toolCall` item 中。终态 Daemon 行 MUST NOT 内嵌 `transcript` 数组或 `text` 正文。

#### Scenario: [events/threaditem-transcript] transcript 结构与顺序

- **WHEN** 一个 turn 包含文本、工具调用/结果与 thinking
- **THEN** 客户端从行解析出对应 `TranscriptItem`，工具结果位于同一 `toolCall` item 内

### Requirement: 历史 durable 事件分页

系统 MUST 提供按游标与 `limit` 分页读取 durable 事件的接口：`after_seq` 返回该游标之后的事件；`before_seq` 返回该游标之前的最新一页事件；两者同时设置时 MUST 以 `before_seq` 为准。两个方向返回的事件 MUST 按 `seq` 升序，并 MUST 同时返回读取时的最新游标 `last_seq` 与该会话最早 durable 游标 `first_seq`（无事件时为 0）。分页 MUST NOT 截断单条事件内容。

#### Scenario: [events/transcript-pagination] 分页无重无漏

- **WHEN** 客户端按游标分页读取历史 durable 事件
- **THEN** 每页事件按 seq 递增、不重复、不遗漏，最后一页返回最新游标

#### Scenario: [events/transcript-pagination-before] 反向分页读取最新一页

- **WHEN** 客户端携带 `before_seq` 与 `limit` 请求 durable 事件
- **THEN** 返回 `seq < before_seq` 的最新至多 `limit` 条事件、按 seq 升序，并返回读取时的 `last_seq` 与 `first_seq`

#### Scenario: [events/transcript-pagination-first-seq] 最早游标与空会话

- **WHEN** 会话存在事件，或会话没有任何事件
- **THEN** 前者返回该会话最早的 durable seq 作为 `first_seq`，后者返回 `first_seq=0` 与空事件页；向前分页结果不受影响

### Requirement: 跨 provider 剥离 opaque reasoning

文本 handoff 或文本 ContextBundle 渲染 MUST 按目标 provider 过滤 reasoning：同 provider MAY 保留签名/密文；跨 provider MUST 只保留文本/summary，剥离签名、加密块与 opaque raw；provider 未知时 MUST 按跨 provider 处理。结构化原生转移 MUST 按目标 provider 的导入规则处理这些字段，MUST NOT 把源 provider 的 opaque 数据强行注入。

#### Scenario: [events/cross-provider-strip] 跨 provider 剥离签名/密文

- **WHEN** Claude 会话切换到 Codex 并触发文本上下文转移
- **THEN** 注入内容包含 thinking 文本/summary，但不包含 Claude signature/encrypted 数据

#### Scenario: [events/bundle-strip] 转移 bundle 剥离

- **WHEN** Daemon 为跨 provider 转移构建 ContextBundle
- **THEN** bundle 不包含源 provider 的 signature、encrypted 或 opaque raw

### Requirement: 会话元数据不复制消息

会话元数据（`session` 表与 `Session` 快照）MUST 只保存状态、标题、配置与原生上下文元数据；用户消息 MUST 只保存在 `row_kind='line'` 的 `user` 行；助手文本、工具调用/结果与 thinking MUST 只保存在 `row_kind='line'` 的 `assistant`/`user` 行。原生会话存储 MAY 作为模型上下文权威存在于 SQLite 之外，但 MUST NOT 成为第二份客户端可见消息数组。Daemon 事件（含 `turn.started` 与终态事件）MUST NOT 携带消息正文或 `transcript` 数组。

#### Scenario: [events/durable-events-only-history] 消息唯一来源是 durable 事件

- **WHEN** 客户端读取会话历史
- **THEN** transcript 只从 `row_kind='line'` 的 durable 行重建；会话元数据与 Daemon 事件中没有消息正文

#### Scenario: [events/native-ledger-metadata-only] 账本只存元数据

- **WHEN** Daemon 记录原生会话引用
- **THEN** 账本只保存引用、状态、覆盖水位与错误信息，不保存消息正文或 native id 之外的会话内容

### Requirement: 会话元数据变更事件

会话元数据（标题、状态、更新时间、Agent、项目归属、desired 配置等）发生变化并持久化后，系统 MUST 发出 durable `session.updated` 事件；载荷 MUST 包含该会话最新的 `Session` 元数据快照（至少 `id`、`agentId`、`status`、`title`、`createdAt`、`updatedAt`、`lastUserMessageAt`），MUST NOT 包含用户消息、助手正文、工具输出或 transcript 数组。每次元数据变更 MUST 至少产生一条对应事件。`lastUserMessageAt` 在载荷中 MUST 为 JSON number；接受用户消息导致其变化时 MUST 产生包含新值的 `session.updated`。`session.updated` 载荷中的 `status` MUST 为会话状态枚举的数值；`session.status.changed` 与 `session.created` 载荷中的 `status` MUST 为 `completed` / `running` / `pending` / `ended` 字符串。

#### Scenario: [events/session-updated-title] 标题生成后广播

- **WHEN** 新建会话在首个 turn 中生成标题并持久化
- **THEN** 该会话的事件流出现 `session.updated`，载荷中的 `title` 为新生成标题，`updatedAt` 不早于创建时间

#### Scenario: [events/session-updated-status] 状态与时间变化广播

- **WHEN** turn 开始/完成、权限待处理/恢复或会话结束导致状态或更新时间变化
- **THEN** 事件流出现对应的 `session.updated`，载荷包含最新状态与更新时间

#### Scenario: [events/session-updated-no-content] 事件不携带消息内容

- **WHEN** 系统发出 `session.updated`
- **THEN** 载荷只包含会话元数据，不包含消息正文、工具输出或 transcript 数组

#### Scenario: [events/session-updated-last-user-message] 最后用户消息时间广播

- **WHEN** completed 会话接受新的 `StartTurn`
- **THEN** 事件流出现 `session.updated`，载荷 `lastUserMessageAt` 为该次接受时间且为 number；重复或被拒绝的 `StartTurn` 不产生该时间变化的更新

### Requirement: 模式变更事件

`SetSessionMode` 成功后系统 MUST 发出 durable `session.mode.changed` 事件，载荷 MUST 包含新 `mode`、`previousMode`、`effectiveAt` 与 `reason`，并在 `effectiveAt = current_turn` 时包含 `restart` 与 `turnId`。`effectiveAt` MUST 为 `current_turn` 或 `next_turn`；`reason` MUST 为 `user`、`agent_switch` 或 `agent_observed`。Agent 切换导致模式重置时 MUST 标明 `reason = agent_switch`；Daemon 根据 Agent 观测校正 desired 时 MUST 标明 `reason = agent_observed`。相同模式重复提交或观测值未变化 MUST NOT 产生重复事件。事件 MUST NOT 改写进行中 turn 已持久化的快照。

#### Scenario: [events/mode-changed-current-turn] live 即时生效事件

- **WHEN** 客户端在运行中以 live 策略把模式从 default 切换到 plan
- **THEN** 系统发出 `session.mode.changed`，载荷标记 `effectiveAt = current_turn`、`restart = false`、`reason = user` 与 turnId

#### Scenario: [events/mode-changed-current-turn-restart] restart 即时生效事件

- **WHEN** 客户端在运行中以 restart 策略切换模式
- **THEN** 事件标记 `effectiveAt = current_turn`、`restart = true`、`reason = user` 与续跑 turnId

#### Scenario: [events/mode-changed-next-turn] 事件表明下一轮生效

- **WHEN** 会话没有 active turn，客户端切换模式
- **THEN** 事件标记 `effectiveAt = next_turn`，不包含 turnId

#### Scenario: [events/mode-changed-idempotent] 相同值不重复发事件

- **WHEN** 客户端重复提交当前模式
- **THEN** 系统返回成功，但不发出重复的 `session.mode.changed`

#### Scenario: [events/mode-changed-agent-switch] Agent 切换重置带原因

- **WHEN** 切换 Agent 导致当前模式不被支持而被重置
- **THEN** 系统发出 `session.mode.changed`，载荷包含 `reason = agent_switch` 与重置后的模式

#### Scenario: [events/mode-changed-agent-observed] Agent 观测校正模式

- **WHEN** live 会话的 Agent 报告的模式与 desired 不同，且上一个观测值也不是该模式
- **THEN** 系统校正 desired 并发出 `session.mode.changed`，载荷包含 `reason = agent_observed` 与观测到的模式，重复的相同观测不重复发事件

### Requirement: transcript 行一行一记录

系统 MUST 把受支持 Agent 的 transcript 行按「一行 JSONL = 一行 `event`」持久化；Claude Code 行 MUST 保存为 SDK `SessionStoreEntry` 的 JSON，但 `image` 与 `document` 内容块的 base64 数据 MUST 在持久化前替换为等长语义的占位文本（保留 mime 类型与块位置），其余信封字段与文本内容 MUST 原样保留。行 MUST 记录 `uuid`、`parent_uuid`、`timestamp`、`native_session_id`、`subpath`、`is_sidechain` 与 `provider`。

#### Scenario: [events/line-row-per-jsonl] 一行 JSONL 对应一行记录

- **WHEN** Agent 产生一条受支持的 transcript 行
- **THEN** `event` 新增一条 `row_kind='line'` 记录，不含媒体数据时 `payload_json` 与原始行 JSON 深比较一致，行信封字段与行内容一致

#### Scenario: [events/line-row-redacts-media] 图片与文档数据被脱敏

- **WHEN** 原生 transcript 行包含 `image`/`document` 的 base64 数据块
- **THEN** Daemon 在持久化前把数据替换为占位文本，保留 mime 与块位置，SQLite 不存储 base64 字节

#### Scenario: [events/line-row-keeps-text] 文本与工具结果不变

- **WHEN** 原生 transcript 行同时包含文本与图片块
- **THEN** 文本、工具调用与工具结果保持原样，只有媒体数据被替换

### Requirement: 只持久化会话链行

系统 MUST 只持久化 `user`、`assistant`、`system`、`attachment` 类型的会话链行（含 `compact_boundary`）；MUST NOT 持久化 `api-request`、`api-request-blob`、`api-request-shape`、`file-history-*`、`queue-operation`、`cost-state` 等旁路或状态行。上下文播种/引导行 MUST 被标记并跳过，MUST NOT 进入 durable。

#### Scenario: [events/line-row-filter] 旁路行不落库

- **WHEN** Agent transcript 同时包含 `assistant` 行与 `api-request`/`file-history` 行
- **THEN** `event` 中只有会话链行，旁路行不产生记录

#### Scenario: [events/seed-line-skip] 播种行不落库

- **WHEN** 原生 transcript 包含带转移 marker 的播种行
- **THEN** Daemon 跳过该行，不写入 durable

### Requirement: 行信封与 Daemon 事件混合

Daemon 生命周期事件 MUST 与行共享同一 `event` 表与同一单调 `seq` 序列，并以 `row_kind='daemon'` 区分；Daemon 行的 `uuid`/`parent_uuid`/`timestamp`/`native_session_id`/`subpath` 为空。客户端 MUST 只从 `row_kind='line'` 的行重建消息内容，MUST 忽略 Daemon 行的正文。

#### Scenario: [events/daemon-rows-mixed] 混合行共享游标

- **WHEN** 一个 turn 同时产生 transcript 行与会话级/终端 Daemon 事件
- **THEN** 所有记录按 `seq` 单调递增，客户端按 `row_kind` 区分内容行与状态行

### Requirement: transcript 从行解析

客户端 MUST 依据行类型解析 `TranscriptItem`：`assistant` text → `agentMessage`、thinking → `reasoning`（保留签名/密文）、`tool_use` → `toolCall`；`user` `tool_result` MUST 合并进同一 `toolCall`；未知块 → `raw`。行解析出的 item id MUST 可用于替换同 id 的 live item。

#### Scenario: [events/line-transcript-parse] 行解析与合并

- **WHEN** 历史包含 assistant 文本/thinking/tool_use 与后续 user tool_result 行
- **THEN** 客户端按 `seq` 顺序还原 `agentMessage`/`reasoning`/`toolCall`，工具结果位于同一 `toolCall` item 内

### Requirement: subagent transcript 行

系统 MUST 按 `subpath` 保存 subagent transcript 行并标记 `is_sidechain`；主链解析 MUST NOT 把 subagent 行混入主会话顺序。客户端 MAY 在可关联到 Task `tool_use` 时展示嵌套内容。

#### Scenario: [events/subagent-transcript] subagent 行按 subpath 存储

- **WHEN** subagent 产生 transcript 行
- **THEN** 记录带非空 `subpath` 与 `is_sidechain`，主链 transcript 不因此改变顺序

### Requirement: 原生会话是模型上下文权威，durable 是 UI/审计/兜底

durable 事件 MUST 继续作为客户端可见历史、审计日志与原生会话不可用时的兜底；当目标 Agent 原生会话可用时，系统 MUST NOT 把 durable 行渲染为模型上下文。Daemon 事件 MUST NOT 携带消息正文、transcript 数组或 native session id。

#### Scenario: [events/native-authority-durable-role] durable 只服务客户端与兜底

- **WHEN** 原生会话可用且用户启动新 turn
- **THEN** 模型上下文来自原生会话，durable 行只用于客户端展示与审计

#### Scenario: [events/native-available-no-replay] 原生可用时不重放

- **WHEN** 同一 Agent 的原生会话可以 resume
- **THEN** 系统不把 durable transcript 渲染成文本注入该 turn

### Requirement: 播种内容与原生 id 不进入 durable 与客户端历史

上下文播种行 MUST 被标记并在写入 durable 前跳过；用户可见 user 行 MUST 使用用户原始输入，MUST NOT 包含播种包装文本。native session id MUST NOT 出现在客户端可见事件、durable payload 或服务端存储中。

#### Scenario: [events/bootstrap-not-durable] 播种行不落库

- **WHEN** 原生会话包含上下文播种行
- **THEN** durable 中不出现这些行，客户端可见历史不出现播种文本

#### Scenario: [events/native-id-not-in-events] 原生 id 不出现在事件

- **WHEN** Daemon 绑定或恢复原生会话
- **THEN** durable 与 live 事件只包含归一化元数据，不包含 native session id

### Requirement: 上下文转移事件

系统 MUST 在上下文转移的调度、开始、完成与失败阶段发出 durable Daemon 事件，并在原生会话状态变化时发出对应事件；载荷 MUST NOT 包含消息正文、工具结果或 native session id。

#### Scenario: [events/context-transfer-events] 转移事件可观察

- **WHEN** 会话切换 Agent 并触发上下文转移
- **THEN** 客户端按 `seq` 收到 scheduled/started/completed 或 failed Daemon 事件

#### Scenario: [events/context-transfer-no-secrets] 转移事件无敏感内容

- **WHEN** 系统发出上下文转移事件
- **THEN** 载荷不包含消息正文、工具结果、native session id 或原始协议帧

### Requirement: 原生行重放幂等

Daemon 在 worker/Daemon 重启后 MAY 重新读取原生会话文件并重放行；重放 MUST 按 `uuid` 幂等去重，MUST NOT 产生重复 durable 行或重复客户端消息；播种行 MUST 继续被跳过。

#### Scenario: [events/native-line-idempotent-replay] 重放不重复

- **WHEN** Daemon 重启后重新尾随 Claude 原生 JSONL
- **THEN** 已存在的行按 `uuid` 去重，客户端不会看到重复消息

### Requirement: Live item 合并保留工具身份

系统 MUST 按 item id 合并 live `turn.item.started`、`turn.item.completed` 与 `turn.snapshot` 中的工具项。工具结果更新 MUST 保留已有工具项的 name、kind、input 与 raw，MUST NOT 用占位 `tool`/`other` 覆盖真实工具身份；状态、结果、错误与完成时间 MUST 更新为最新值。

#### Scenario: [events/live-tool-identity] 工具结果不覆盖身份

- **WHEN** 客户端先收到 `name=Read` 的 tool_use item，随后收到同 id、仅带 result 的 tool_result item
- **THEN** 合并后的 live item 与 snapshot 仍保留 `name=Read`、`kind` 与 `input`，并更新 status/result/isError

### Requirement: turn.started 携带上下文投递语义

`turn.started` MUST 在存在 NativeTurnPlan 或 Daemon 级 deferred 标记时携带 `context`，包含 `mode`（`native|seed|delta|new|fallback|deferred|reset`）与 `delivery`（`out-of-band|prompt|text`）。`deferred` MUST 携带待补的 `fromSeq/throughSeq`，MUST NOT 携带 `transferId`；`reset` MUST NOT 携带 `transferId`。`handoff: true` MUST 只在 Daemon 真正把上下文文本拼进 prompt 时出现。仅文本 handoff（无 NativeTurnPlan）MAY 只携带 `handoff: true`。

#### Scenario: [events/turn-started-context-deferred] 延后移交可观察

- **WHEN** Daemon 执行一个延后移交的命令轮
- **THEN** `turn.started.context` 包含 `mode=deferred`、`delivery` 与 `fromSeq/throughSeq`，不含 `transferId`；`handoff` 不出现

#### Scenario: [events/turn-started-context-reset] 重置可观察

- **WHEN** Daemon 执行一个重置命令轮
- **THEN** `turn.started.context.mode` 为 `reset`，不含 `transferId`，且该轮不产生上下文转移事件

### Requirement: turn.started 携带附件元数据

`turn.started` MUST 携带本轮图片附件的元数据：附件 id、名称、mime、大小与 sha256；MUST NOT 携带图片字节、base64 或本地文件路径。客户端投影 user 行时 MUST 合并该元数据到对应的用户消息，使重开会话后仍能展示附件。

#### Scenario: [events/turn-started-attachments] turn.started 携带附件元数据

- **WHEN** Daemon 启动一个带图片的 turn
- **THEN** `turn.started` 载荷包含附件元数据，不包含图片字节或 base64

#### Scenario: [events/user-item-attachments-merged] 用户消息合并附件元数据

- **WHEN** 客户端从 durable 行重建包含图片的用户消息
- **THEN** 该用户消息带附件元数据，可据附件 id 读取图片

### Requirement: 附件元数据不替代用户消息正文

附件元数据 MUST 只描述图片，不得把图片内容当作消息正文写入 durable 事件或 `turn.started`；用户文本 MUST 仍来自用户原始输入，图片 MUST 由附件引用单独提供。

#### Scenario: [events/attachment-metadata-not-body] 附件不写入消息正文

- **WHEN** 用户只发送图片、不输入文字
- **THEN** durable user 行的正文为空或只有原始文本，图片只以附件引用出现

### Requirement: Turn 接受即写入用户行

Daemon MUST 在接受 `StartTurn` 时、provider 输出之前，为该 turn 写入且只写入一条客户端可见的**初始**普通用户行；该行内容 MUST 为用户原始输入，MUST NOT 包含 handoff、context 注入或附件路径提示。运行中追加的用户消息 MUST 按「运行中追加消息写入用户行」另行写入，MUST NOT 改变初始用户行的唯一性。daemon-synthesis 的用户行由行合成器写入；native-tail 的用户行由 Daemon 直接写入。native-tail 原生 JSONL 主链中的同一人类 prompt 行 MUST NOT 再次写入 durable。命令 turn 的用户行 MUST 保留用户输入的命令文本；native-tail 的 accepted 行 MAY 使用命令 envelope，使客户端投影为 `LocalCommand`。仅有附件的 turn MAY 使用空文本用户行，附件元数据 MUST 来自 `turn.started`。Daemon 生命周期事件 MUST NOT 携带消息正文。

#### Scenario: [events/accepted-user-row-native-tail] native-tail 接受即落用户行

- **WHEN** Daemon 接受一个 native-tail（Claude）turn
- **THEN** durable 在 `turn.started` 之后、provider 输出之前出现一条内容为原始输入的用户行；没有 steering 注入时，该 turn 完成时客户端仍只看到这一条普通用户 prompt，注入后追加行按「运行中追加消息写入用户行」投影

#### Scenario: [events/accepted-user-row-command] 命令 turn 的用户行

- **WHEN** Daemon 接受一个 native-tail 命令 turn
- **THEN** durable 用户行能投影为 `LocalCommand`，native 命令 envelope 不产生第二条普通用户气泡，命令输出仍可挂载

#### Scenario: [events/accepted-user-row-attachments] 附件-only 的用户行

- **WHEN** Daemon 接受一个只有图片附件、没有文本输入的 turn
- **THEN** durable 用户行为空文本，客户端投影出一个带 `turn.started` 附件元数据的用户 item

### Requirement: durable 变更通知

系统 MAY 在 durable 事件推进时发送不含事件正文的变更通知（会话标识与最新游标）。通知 MAY 合并、重复或丢失；客户端 MUST 以自身游标分页拉取到通知中的最新游标，MUST NOT 依赖通知次数或顺序。

#### Scenario: [events/change-notice-coalesced] 合并通知

- **WHEN** 短时间内多个 durable 事件推进
- **THEN** 系统 MAY 只发送一条包含最新游标的变更通知，客户端拉取后得到该区间全部事件

#### Scenario: [events/change-notice-duplicate] 重复通知幂等

- **WHEN** 客户端连续收到两条相同或乱序的 durable 变更通知
- **THEN** 客户端按自身游标拉取并去重，不重复应用事件，最终游标一致

### Requirement: 上下文窗口用量事件载荷

Daemon MUST 在可得到时把 `contextUsage`（`usedTokens` 与 `windowTokens`）附加到 live `turn.usage` 与 durable `turn.completed` 载荷；缺失时 MUST 省略而不是伪造。客户端 MUST 从 durable `turn.completed` 恢复最近一次上下文用量。

#### Scenario: [events/context-usage-live] 运行中上下文用量

- **WHEN** turn 运行中收到 provider 的 `context_usage`
- **THEN** 后续 `turn.usage` 载荷包含 `contextUsage`，客户端可即时更新环形进度

#### Scenario: [events/context-usage-durable] 完成后持久化恢复

- **WHEN** turn 完成且已有上下文用量
- **THEN** `turn.completed` 载荷包含 `contextUsage`；重开会话时客户端从 durable 事件恢复该值

#### Scenario: [events/context-usage-missing] 无窗口时省略

- **WHEN** provider 只提供 used tokens 而 Daemon 也无法解析模型窗口
- **THEN** `turn.usage` 与 `turn.completed` 不包含 `contextUsage`，客户端隐藏进度

### Requirement: 运行中追加消息写入用户行

Daemon MUST 在 `SteerTurn` 被接受且投递成功时，为每条 steering 消息在 active turn 下写入且只写入一条客户端可见的 durable 普通用户行；行内容 MUST 为用户原始输入，MUST NOT 包含 handoff、context 注入或附件路径提示。该行 MUST 携带稳定的按消息标识（`agentgoClientMessageId`），使客户端能替换乐观项，并使相同 `clientMessageId` 的重复请求不重复写行。steering 行的 durable 顺序 MUST 晚于接收前已写入的 assistant 行，并 SHOULD 早于接收后新产生的 assistant 行；Daemon 会在投递前尽力 drain 已产生的 native 行。native-tail Provider 原生 JSONL 中同一 steering prompt 的副本 MUST NOT 再次写入 durable。未被接受或投递失败的 steering MUST NOT 写入用户行。

#### Scenario: [events/steered-user-row] 注入即写入用户行

- **WHEN** Daemon 接受一条 steering 消息并成功投递
- **THEN** durable 在 active turn 下出现一条内容为原始输入、带 `agentgoClientMessageId` 的用户行，客户端可投影为独立用户消息

#### Scenario: [events/steered-user-row-order] 注入行保持顺序

- **WHEN** turn 已产生 assistant 行后客户端注入消息，随后 Agent 继续输出
- **THEN** 重放 durable 时注入用户行位于此前 assistant 行之后、后续 assistant 行之前

#### Scenario: [events/steered-user-row-native-dedupe] native 副本不重复

- **WHEN** native-tail Agent 的原生 JSONL 随后包含同一 steering prompt
- **THEN** 客户端最终只看到一条用户消息，不出现重复气泡

#### Scenario: [events/steered-user-row-rejected] 拒绝不写行

- **WHEN** `SteerTurn` 因无 active turn、Agent 不支持或输入非法被拒绝
- **THEN** durable 不新增用户行，已有事件与 turn 顺序不变

### Requirement: 合成 no-response 行不进入 transcript

Daemon MUST NOT 把 CLI 合成占位行（`type=assistant`、`message.model` 为 `<synthetic>`、无 API error 标记、唯一文本块为 `No response requested.`）写入 durable transcript，MUST NOT 通过 live 事件或 native mirror 暴露该行。客户端投影 MUST 跳过该行，包括历史会话中已存在的同类 durable 行。带 `isApiErrorMessage=true` 的合成 assistant 行 MUST 继续按既有错误信息展示，MUST NOT 被本规则隐藏。

#### Scenario: [events/synthetic-no-response-hidden] native 合成行不落库

- **WHEN** native-tail Agent 的 JSONL 包含一条符合上述标记的合成 assistant 行
- **THEN** Daemon 不写入该行，客户端看不到 “No response requested.” 文本，同一增量中的其他行不受影响

#### Scenario: [events/synthetic-no-response-legacy] 历史行重放隐藏

- **WHEN** 已存在的 durable transcript 含有一条符合标记的 assistant 行，客户端打开并重放该会话
- **THEN** 投影结果不包含该 assistant 消息，其余消息内容与顺序不变

#### Scenario: [events/synthetic-api-error-kept] API error 行保留

- **WHEN** native JSONL 中的合成 assistant 行带 `isApiErrorMessage=true`
- **THEN** Daemon 仍写入该行，客户端仍能看到错误内容

### Requirement: 原生 meta 用户行不作为用户消息投影

Claude native JSONL 中 `type=user` 且 `isMeta=true` 的行是 CLI 内部注入给模型的上下文（Skill 正文、system reminder、图片标注、命令输出等），不是用户输入。客户端投影 MUST 跳过这些行，MUST NOT 把它们渲染为用户消息；主链与 subagent 侧链、实时与历史重放 MUST 一致，历史会话中已入库的同类行 MUST 立即隐藏。meta 行携带的 `tool_result` MUST 仍合并到对应工具调用。非 meta 的用户行、本地命令 envelope 与附件行 MUST 保持既有行为。

#### Scenario: [events/native-meta-user-row-hidden] meta 用户行不投影

- **WHEN** durable transcript 中存在 `type=user`、`isMeta=true` 的行（例如 Skill 正文或 `<system-reminder>`），同一会话另有普通用户消息与 assistant 消息
- **THEN** 投影结果只包含普通用户消息与 assistant 消息，meta 行文本不出现在任何用户消息中，其余消息顺序不变；同一行携带的 `tool_result` 仍更新对应工具调用

### Requirement: plan.approval.requested 事件

系统创建计划审批时 MUST 写入一条 durable `plan.approval.requested` 事件，载荷 MUST 包含 `approvalId`、`placement`、`plan`、`options`、`turnId` 与可得时的 `contextUsage`。`options` MUST 原样来自适配器声明并包含稳定 id、kind 与目标模式等字段。事件 MUST 在审批可响应之前写入；重连重放时客户端 MUST 能仅凭该事件恢复待审批卡。缺失计划正文时 MUST NOT 写该事件。in-turn 审批写入该事件前，Daemon MUST 先把当前 turn 已产生的原生 transcript 行镜像为 durable line，使计划卡按真实发生顺序排在本轮 planning 输出之后。

#### Scenario: [events/plan-approval-requested] 请求事件载荷完整

- **WHEN** 系统创建计划审批
- **THEN** durable 写入 requested，载荷包含 approvalId、placement、计划正文、选项、turnId 与可得的上下文用量

#### Scenario: [events/plan-approval-requested-reconnect] 重连恢复请求

- **WHEN** 客户端在审批 pending 时重连并重放 durable
- **THEN** 客户端收到 requested 并显示可响应的计划卡，不依赖实时事件

#### Scenario: [events/plan-approval-request-after-lines] 先镜像行再写请求

- **WHEN** in-turn 审批产生时当前 turn 已有原生 transcript 行（例如 Bash、Read、Write 与 ExitPlanMode 工具调用）
- **THEN** 这些行先以 durable line 写入，requested 的 seq 大于它们，计划卡在事件顺序与投影中位于这些工具调用之后

### Requirement: plan.approval.resolved 事件

审批进入终态时系统 MUST 写入且只写入一条 durable `plan.approval.resolved` 事件，载荷 MUST 包含 `approvalId`、`optionId`、`status`，并在适用时包含 `feedback`、`mode`、`turnId` 与 `error`。`status` MUST 为 approved、rejected、feedback、superseded、canceled 或 error。重复响应或重复取消 MUST NOT 写入第二条 resolved。客户端 MUST 用该事件禁用计划卡并展示对应结果。

#### Scenario: [events/plan-approval-resolved] 完成事件只写一次

- **WHEN** 审批被批准、拒绝、反馈或取消
- **THEN** durable 写入一条 resolved，载荷包含终态与相关模式/反馈/turnId

#### Scenario: [events/plan-approval-resolved-idempotent] 重复响应不重复写

- **WHEN** 同一审批被重复响应或重复取消
- **THEN** 系统不写入第二条 resolved，已有结果不变

#### Scenario: [events/plan-approval-replay] 重放不产生重复卡片

- **WHEN** 客户端重放同一审批的 requested 与 resolved
- **THEN** 客户端按 approvalId 合并为一张已处理卡片，不产生重复卡片或重复响应入口

### Requirement: 计划审批卡投影顺序

客户端 MUST 将 requested 事件投影为 transcript 中按事件顺序定位的计划审批条目；resolved 事件 MUST 按 approvalId 原位更新该条目，MUST NOT 追加到 transcript 末尾或生成第二张卡。卡片 MUST 保留在触发审批的 turn 中，后续 transcript 条目与 turn 摘要 MUST 出现在其后。resolved 后卡片 MUST 原位显示用户选择的选项。若对应的 `ExitPlanMode` 工具调用行在 requested 之后才到达（延迟镜像或改动前记录的历史会话），客户端 MUST 将该卡片重排到该工具调用之后，MUST NOT 生成第二张卡。若对应的 `ExitPlanMode` 工具调用仍只存在于 live 条目（原生行尚未镜像），客户端 MUST 将该卡片投影在该 live `ExitPlanMode` 工具调用及其同条助手文本之后；该工具调用或卡片到达/更新时 MUST 保持此顺序；迟到的 durable 行到达并替换 live 条目后 MUST 仍只投影一张卡且保持卡片在该工具调用之后。批准后同 turn 后续产生的 live 条目 MUST 位于卡片之后。

#### Scenario: [events/plan-approval-card-order] 计划卡按事件顺序投影

- **WHEN** requested 之后同一 turn 继续产生 transcript 条目并收到 resolved
- **THEN** 客户端只投影一张计划卡，位置保持 requested 时的顺序，后续条目在其后，status 与所选 optionId 原位更新

#### Scenario: [events/plan-approval-anchor-exit-line] 延迟镜像后卡片重排

- **WHEN** 请求事件写入时对应的 ExitPlanMode 工具调用行尚未落库，该行在 requested 之后才到达
- **THEN** 客户端把卡片重排到该 ExitPlanMode 工具调用之后，仍只投影一张卡，已 resolved 状态与所选 optionId 不变

#### Scenario: [events/plan-approval-anchor-live-exit] live ExitPlanMode 先于卡片锚定

- **WHEN** 请求事件到达时对应的 ExitPlanMode 工具调用及其助手文本仅以 live 条目存在，原生 transcript 行尚未镜像
- **THEN** 客户端把计划卡投影在该助手文本与 ExitPlanMode 工具调用之后；resolved 后卡片仍在原位更新；迟到的 durable ExitPlanMode 行到达后不产生重复工具调用或第二张卡

### Requirement: 计划审批事件顺序

in-turn 审批批准时事件顺序 MUST 为 `session.mode.changed` → `session.status.changed(running)` → `plan.approval.resolved`；若仍有其他未决权限/审批，状态 MUST 保持 pending。post-turn 审批批准时顺序 MUST 为 `session.mode.changed` → `turn.started` → `plan.approval.resolved`；拒绝/feedback 不产生实现轮事件。顺序 MUST 使客户端在 resolved 前已看到模式与新 turn。

#### Scenario: [events/plan-approval-order] 批准顺序稳定

- **WHEN** 计划审批被批准
- **THEN** 模式变更与实现轮（或当前轮恢复）事件先于 resolved，客户端不会先看到已处理再看到待处理
