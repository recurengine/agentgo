# mobile-remote-access Specification

## Purpose

定义手机远程接入的完整外部行为：必须登录、电脑配对与多电脑切换、远程会话查看与继续、权限/中断、事件游标与断线重连，以及服务端配对目录与只转发密文的中继边界。

## Requirements

### Requirement: 电脑配对

桌面端 MUST 经本机 Daemon 在登录后开启手机接入，并由 Daemon 生成一次性、短时有效的登录凭证（绑定当前电脑）。登录凭证 MUST 通过二维码或可复制文本离线交付，载荷 MUST 携带该电脑的配对密钥；服务端 MUST NOT 接收或保存该密钥。未登录手机使用登录凭证登录后 MUST 自动完成该电脑的绑定；已登录手机 MUST 能通过扫描或粘贴同一登录凭证添加其他电脑，且 MUST NOT 因此获得新令牌或改变现有登录态。已登录手机提交的登录凭证属于其他账号时，服务端 MUST 拒绝且 MUST NOT 消费该凭证或建立绑定；手机 MUST 保持原登录态并提示用户先退出当前账号。无效、过期或已被使用的登录凭证 MUST 被拒绝且不得建立绑定。Daemon MUST 使用自身云会话注册与更新电脑（ID、名称）并完成配对管理；注册 MUST NOT 签发额外会话或返回令牌，电脑归属 MUST 绑定 Daemon 会话用户。桌面端 MUST NOT 直接调用服务端。

#### Scenario: [mobile-remote-access/computer-registration] 注册电脑不签发会话

- **WHEN** 已登录 Daemon 使用云会话注册电脑
- **THEN** 服务端只创建或更新该用户的 `computer`（ID、名称），不保存公钥、不签发新会话，后续配对与中继可使用该电脑

#### Scenario: [mobile-remote-access/credential-auto-pair] 凭证登录自动绑定电脑

- **WHEN** 手机使用未过期且未使用的登录凭证登录
- **THEN** 服务端建立该账号、电脑与手机的绑定；手机本地保存载荷中的配对密钥，展示该电脑且无需再输入其他信息

#### Scenario: [mobile-remote-access/credential-single-use] 登录凭证单次使用

- **WHEN** 同一登录凭证被第二次兑换（无论首次用于登录还是添加电脑）
- **THEN** 第二次兑换被拒绝，不签发令牌、不建立新的绑定

#### Scenario: [mobile-remote-access/pairing] 登录凭证绑定电脑

- **WHEN** 已登录手机扫描或粘贴 Daemon 生成的未过期登录凭证
- **THEN** 服务端建立该账号、电脑与手机的绑定；手机本地保存载荷中的配对密钥，展示该电脑并可进入其会话；手机 MUST NOT 获得新令牌且登录态保持不变

#### Scenario: [mobile-remote-access/pairing-invalid] 无效登录凭证被拒绝

- **WHEN** 手机提交过期、已使用或格式错误（含缺失或非法配对密钥）的登录凭证
- **THEN** 兑换失败并显示可诊断错误，不产生新的电脑绑定

#### Scenario: [mobile-remote-access/credential-account-mismatch] 跨账号凭证被拒绝

- **WHEN** 已登录手机提交属于其他账号的未过期且未使用的登录凭证
- **THEN** 服务端拒绝并不消费该凭证、不建立绑定；手机保持原登录态并提示先退出当前账号；该凭证仍可被其所属账号兑换

### Requirement: 多电脑选择与撤销

手机端 MUST 只展示当前账号已配对且本地持有配对密钥的电脑及其在线状态，并允许切换电脑；桌面端撤销配对后，服务端 MUST 关闭该手机的在途中继连接，该手机后续中继连接 MUST 被拒绝，且 MUST 不能再通过中继访问该电脑。手机 MUST 在当前电脑配对已失效时停止重连、清除本地登录态（账号令牌、电脑列表与配对密钥）并进入登录页（含扫码登录入口）提示重新扫码连接；网络错误或服务端临时故障 MUST NOT 清除本地登录态。

#### Scenario: [mobile-remote-access/multi-computer] 切换已配对电脑

- **WHEN** 账号存在两台已配对电脑时用户在手机端切换电脑
- **THEN** 会话列表与当前会话切换为目标电脑的数据，且不混入另一台电脑的会话；缺少本地配对密钥的电脑 MUST NOT 展示

#### Scenario: [mobile-remote-access/revoke] 撤销后不可访问

- **WHEN** 桌面端撤销某台手机配对
- **THEN** 服务端关闭该手机的在线中继连接，其后续中继连接被拒绝，无法读取或继续该电脑的会话；手机停止重连、清除本地登录态并进入登录页（含扫码登录入口）提示重新扫码连接；其他已配对手机不受影响

### Requirement: 远程会话查看与继续

手机端 MUST 以本地 Daemon 为事实依据，展示所选电脑的会话列表、durable transcript 与状态；MUST 能发送新 turn、接收流式增量、响应权限请求并中断 turn。中继会话快照的 `status` MUST 使用 `completed` / `running` / `pending` / `ended`。

#### Scenario: [mobile-remote-access/session-list] 查看会话

- **WHEN** 手机选择一台在线电脑并打开会话列表
- **THEN** 列表、`title` 与 durable transcript 来自该电脑 Daemon，状态随 Daemon 事件更新

#### Scenario: [mobile-remote-access/continue-chat] 继续对话

- **WHEN** 用户在手机端选择已完成会话并发送消息
- **THEN** Daemon 启动 turn，手机端随 `turn.delta` 显示增量并在 `turn.completed` 后显示最终结果

#### Scenario: [mobile-remote-access/permission] 远程权限确认

- **WHEN** Agent 在手机继续的 turn 中请求工具权限
- **THEN** 手机端显示待处理与权限卡片，允许或拒绝结果回传 Daemon 并继续该 turn 的处理

#### Scenario: [mobile-remote-access/interrupt] 远程中断

- **WHEN** 用户在手机端中断运行中或待处理中的 turn
- **THEN** Daemon 取消该 turn，手机端回到已完成并保留已产生的 durable transcript

### Requirement: 事件游标与断线重连

Daemon MUST 在有 durable 事件推进时向该会话的订阅连接推送 `SessionEventsChanged{session_id,last_seq}` 变更通知，MUST NOT 逐条推送事件正文。手机 MUST 持久化每个会话最后应用的 durable 游标，并在收到通知或重连后通过 `list_session_events(after_seq,limit)` 分页拉取到 `last_seq`。通知 MAY 合并或重复；手机 MUST 以游标去重，最终状态 MUST 与 Daemon 一致。Daemon 重连上线后 MUST 广播 `ResubscribeRequired` 让手机立即重发 session 订阅。

#### Scenario: [mobile-remote-access/events-cursor] 按游标续传

- **WHEN** 手机收到会话变更通知并携带最后应用游标分页拉取
- **THEN** Daemon 只返回游标之后的事件，手机按序应用且不会重复应用已消费事件

#### Scenario: [mobile-remote-access/reconnect] 断线后补齐

- **WHEN** turn 运行中手机进程被关闭后重新打开
- **THEN** 手机恢复已配对电脑与会话，从本地缓存游标补齐事件并展示最终消息与已完成状态

#### Scenario: [mobile-remote-access/notice-coalesced] 合并通知仍完整补齐

- **WHEN** 短时间内多个 durable 事件推进只产生一条 `SessionEventsChanged`
- **THEN** 手机从自身游标分页拉取到通知中的 `last_seq`，所有事件恰好应用一次

### Requirement: 中继连接错误生命周期

手机端 MUST 在中继连接失败时展示可诊断错误；错误摘要 MUST 使用应用当前语言的可读文案，MUST NOT 以内部错误码前缀（如 `[unknown]`）或原始异常字符串作为主文案；MUST 保留可展开或可复制的诊断详情。已建立的中继连接断开后 MUST 先进入连接中状态并在 App 级横幅位置显示非错误的「连接中…」提示，MUST NOT 立即展示连接错误横幅；同一连接在连续 3 次重连尝试失败之前 MUST 保持连接中提示，连续 3 次重连失败后 MUST 升级为可诊断的连接错误横幅。首次连接失败 MUST 立即展示可诊断错误。同一连接错误 MUST 只在 App 级全局横幅展示一次，页面内 MUST NOT 重复展示。横幅 MUST 提供立即重试入口；重试进行中 MUST 显示进行中状态。连接恢复后 MUST 清除连接中提示与此前的连接错误并恢复依赖连接的数据加载，MUST NOT 继续显示旧错误。会话页 MUST 通过 App 级全局横幅展示共享中继的连接错误，并在连接恢复后随重新水合清除。

#### Scenario: [mobile-remote-access/relay-reconnect-connecting] 已建立连接断开先显示连接中

- **WHEN** 已建立的中继连接断开且应用尚未判定离线
- **THEN** App 级横幅位置显示中性的「连接中…」提示，不显示黄色连接错误横幅，也不提供重试按钮

#### Scenario: [mobile-remote-access/relay-offline-after-retries] 多次重连失败后显示离线错误

- **WHEN** 连接中状态下连续 3 次重连尝试均失败
- **THEN** 连接中提示升级为可诊断的连接错误横幅，显示可读摘要与「重试」入口；之后重连成功时清除连接中提示与错误

#### Scenario: [mobile-remote-access/relay-error-cleared] 重连成功后清除连接错误

- **WHEN** 中继首次连接失败后自动重连成功
- **THEN** 会话、项目、抽屉与管理页不再显示旧的连接错误，并重新加载依赖连接的数据

#### Scenario: [mobile-remote-access/session-relay-error] 会话页展示共享连接错误

- **WHEN** App 级共享中继连接失败，且会话页已打开或随后打开
- **THEN** 会话页通过 App 级全局横幅显示一条可诊断错误并保持离线状态；重连成功后清除错误并按游标补齐

#### Scenario: [mobile-remote-access/relay-error-readable] 连接错误显示可读摘要

- **WHEN** 中继连接失败且底层错误为 `fetch failed: java.net.ConnectException...` 或等价网络异常
- **THEN** 横幅主文案显示应用当前语言的可读摘要（简体中文基线为「无法连接到服务器」），不含 `[unknown]` 前缀或 Java/Node 原始异常文本；原始异常保留在可展开详情中

#### Scenario: [mobile-remote-access/relay-error-single-surface] 同一连接错误只展示一次

- **WHEN** 共享中继连接失败且用户停留在会话列表页
- **THEN** 页面只出现一条 App 级全局连接错误横幅，会话列表内容区不重复展示同一错误

#### Scenario: [mobile-remote-access/relay-error-retry] 立即重试连接

- **WHEN** 用户点击连接错误横幅上的「重试」
- **THEN** 客户端清理退避并立即发起重连，按钮显示进行中且不可重复点击；重连成功后横幅清除

### Requirement: 密文中继与访问控制

服务端中继 MUST 只转发端到端密文，MUST NOT 持久化或缓冲会话内容；中继连接 MUST 要求同一账号登录。电脑连接 MUST 使用 `kind=daemon` 会话，且该会话用户 MUST 拥有请求的 computer_id；手机连接 MUST 使用 `kind=mobile` 会话并额外校验有效电脑配对。手机与电脑 MUST 使用登录凭证载荷离线交付的电脑级预共享密钥加密帧；服务端 MUST NOT 参与密钥交付、持有或解析密文。同一电脑的已配对手机共享该密钥。服务端 MAY 解析 `Frame.route` 的 kind、source_conn_id、target_conn_id 与 target_role 以完成连接级投递，MUST NOT 解析 nonce/ciphertext 内的业务载荷。服务端 MAY 生成不含业务数据的 presence 控制帧（电脑在线/离线通知）：该帧 MUST 使用 `route.kind=NOTICE`、空 `nonce`，并在 `ciphertext` 字段承载服务端生成的明文 `ServerPush`；MUST NOT 承载端到端加密的业务载荷、配对密钥、令牌或会话内容。手机 `REQUEST` MUST 只投递给电脑连接；电脑 `RESPONSE` MUST 只投递给请求发起的连接；电脑 `PUSH` MUST 只投递给目标连接或按 `target_role=MOBILE` 广播给手机。MUST NOT 把手机请求投递给其他手机。

#### Scenario: [mobile-remote-access/relay-ciphertext] 中继只见密文

- **WHEN** 手机与电脑通过服务端中继交换请求、响应或事件
- **THEN** 服务端只看到路由元数据与密文，看不到配对密钥、消息、令牌或会话明文

#### Scenario: [mobile-remote-access/desktop-session-relay] 电脑使用 desktop 会话连接

- **WHEN** 已登录 Daemon 以自身 Daemon 云会话及其拥有的 computer_id 连接电脑侧中继
- **THEN** 服务端接受连接，并在该电脑的房间内按 route 转发密文帧

#### Scenario: [mobile-remote-access/foreign-computer-relay] 非归属电脑被拒绝

- **WHEN** 其他账号的 Daemon 会话、mobile/runner 会话或未注册的所有者会话尝试连接某电脑的电脑侧中继
- **THEN** 服务端拒绝连接，不向该客户端转发任何帧

#### Scenario: [mobile-remote-access/revoked-desktop-relay] 桌面会话撤销关闭中继

- **WHEN** daemon 云会话被登出或撤销
- **THEN** 该会话的电脑侧中继连接被关闭，使用原 access 重连被拒绝

#### Scenario: [mobile-remote-access/unauthorized-relay] 未授权连接被拒绝

- **WHEN** 未登录、账号不匹配或未配对的客户端尝试连接移动中继
- **THEN** 服务端拒绝连接，且不向该客户端转发任何帧

#### Scenario: [mobile-remote-access/request-isolation] 手机请求不投递给其他手机

- **WHEN** 同一电脑有两台已配对手机，其中一台发送 `REQUEST`
- **THEN** 只有电脑连接收到该请求，另一台手机不收到任何请求帧

#### Scenario: [mobile-remote-access/response-routing] 响应只回请求发起的连接

- **WHEN** 电脑响应一台手机发起的请求
- **THEN** 服务端只把响应投递给该请求的发起连接，其他已配对手机不收到该响应

### Requirement: 手机端登出

手机端设置中的「退出登录」MUST 在用户点击后先展示二次确认，MUST NOT 立即执行登出。取消确认 MUST 保持登录状态、本机令牌与中继密钥不变。用户确认后，手机端 MUST 尽力撤销服务端会话、清除本机令牌与全部中继密钥并回到登录页；MUST NOT 删除电脑端会话数据，桌面端登出 MUST 停止手机中继。

#### Scenario: [mobile-remote-access/logout] 手机登出

- **WHEN** 用户在手机设置中点击退出登录并在二次确认中确认
- **THEN** 手机撤销服务端会话并清除账号令牌与全部中继密钥，显示登录页，无法继续访问远端会话

#### Scenario: [mobile-remote-access/logout-cancel] 取消退出登录

- **WHEN** 用户在二次确认中选择取消
- **THEN** 手机保持登录状态与本地数据不变，仍可继续访问当前会话

### Requirement: 移动中继双流方法

移动中继 MUST 支持 `list_session_events(after_seq,before_seq,limit)` 分页返回 durable events、最新游标 lastSeq 与会话最早游标 firstSeq，并 MUST 支持 `sync_subscriptions{session_ids}` 全量同步该连接的 session 订阅；`before_seq` 存在时 MUST 返回该游标之前的最新一页（仍按 seq 升序）并优先于 `after_seq`。同一 session 订阅 MUST 同时承载 durable 变更通知、live 事件与 workspace summary。durable events MUST 同时包含 `row_kind='line'` 的行与 `row_kind='daemon'` 的生命周期行，并 MUST 携带行信封字段（`row_kind`、`uuid`、`parent_uuid`、`subpath`、`is_sidechain`、`timestamp`、`provider`）。`native_session_id` MUST 仅保留在 Daemon 本地账本，MUST NOT 进入中继事件信封。live 事件 MUST 包含 `turn.snapshot`/`turn.delta`/`turn.item.*`，且 MUST NOT 推进 durable 游标。`sync_subscriptions` MUST 同时作为 session 订阅的租约续期。

#### Scenario: [mobile-remote-access/session-events] 历史事件分页

- **WHEN** 移动端请求 `list_session_events`
- **THEN** 返回按游标分页的 durable 事件（含行信封字段）与最新 lastSeq

#### Scenario: [mobile-remote-access/session-events-before] 反向分页读取更早历史

- **WHEN** 移动端携带 `before_seq` 请求 `list_session_events`
- **THEN** 返回该游标之前最新一页 durable 事件（按 seq 升序）与 lastSeq、firstSeq；不重复返回已加载事件

#### Scenario: [mobile-remote-access/session-events-envelope] 行信封透传

- **WHEN** 手机拉取一条 `row_kind='line'` 的 durable 行
- **THEN** 手机收到经移动端展示投影后的合法 `payload_json` 与完整行信封字段，可按行重建 transcript 展示投影

#### Scenario: [mobile-remote-access/live-snapshot] 重连快照

- **WHEN** 手机在 turn 进行中发送包含该会话的 `sync_subscriptions` 或重连后重发订阅
- **THEN** 进行中的 turn 收到 `turn.snapshot`，随后继续收到 live 事件

#### Scenario: [mobile-remote-access/merged-subscription] 单一订阅承载两类事件

- **WHEN** 手机为一个会话建立 session 订阅
- **THEN** 同一订阅上收到 durable 变更通知、live 事件与 workspace summary，不需要单独的 live 订阅方法

#### Scenario: [mobile-remote-access/subscription-replace] 全量同步替换旧订阅

- **WHEN** 手机发送的 `sync_subscriptions` 不再包含此前订阅的某个会话
- **THEN** Daemon 停止该会话的变更通知、live 事件与 workspace summary 推送

### Requirement: 移动中继工具载荷展示投影

移动中继（`list_session_events` 与 live 事件推送）MUST 只向手机下发用于展示的投影载荷：对 `row_kind='line'` 的工具块 `tool_use.input`、`tool_result.content`、`agentgo_raw.item` 与行级 `toolUseResult`，以及 live `toolCall` item 的 `input`/`result`/`raw` 与 `turn.snapshot` 中的工具 item，MUST 限制单个字符串与单个工具字段的总字符预算并对超限内容写入可识别的截断标记；MUST 保留工具 id、name、kind、status、exitCode、路径/文件变更结构、错误标记与截断后的短预览等展示字段。MUST NOT 截断普通用户/助手/思考文本。投影 MUST 生成合法 JSON 字符串，MUST NOT 修改 Daemon durable 事件存储，MUST NOT 改变桌面端 gRPC 事件读取的完整载荷。

#### Scenario: [mobile-remote-access/mobile-tool-payload-projection] durable 工具事件下发投影

- **WHEN** durable 行包含数百 KB 或 MB 级的 tool_use、tool_result、agentgo_raw 或 toolUseResult 载荷，手机通过 `list_session_events` 拉取
- **THEN** 手机收到的 `payload_json` 仍为合法 JSON，工具字段被截断并带截断标记，工具名称/状态/元数据与短预览保留；普通助手或用户文本不被截断；Daemon 本地存储的原始 durable 行保持完整

#### Scenario: [mobile-remote-access/mobile-live-tool-payload-projection] live 工具事件下发投影

- **WHEN** 进行中 turn 的 `turn.item.*` 或 `turn.snapshot` 包含大工具 input/result/raw
- **THEN** 手机收到的 live 事件中 toolCall 载荷被截断并保留工具身份、状态与预览，非工具 assistant/reasoning item 保持不变

### Requirement: 移动会话列表标签

移动中继的 `list_sessions`、`list_project_sessions` 与 `get_session` MUST 返回会话 `title`，MUST NOT 返回消息历史；手机端 MUST 用 `title` 作为列表与会话头部的名称，`title` 为空时 MUST 回退为“会话 \<id 前 8 位\>”。

#### Scenario: [mobile-remote-access/session-list-title] 列表返回标题

- **WHEN** 手机请求会话列表或会话详情
- **THEN** 响应包含 `title` 与元数据，不包含消息历史；列表以 `title` 或 ID 兜底展示

### Requirement: 移动端模式选择与中继方法

手机端 MUST 从 `list_agents` 获取每个 Agent 声明的模式，并在会话输入区的 Agent 与模型之间显示模式选择器；选项 MUST 只来自当前 Agent 声明的列表，无模式时 MUST 禁用并显示明确空态。选项文本 MUST 直接使用 Agent 声明的模式 id（英文，与对应 Agent CLI 的命名一致），MUST NOT 本地化、翻译或改写大小写。选择模式 MUST 通过 `set_session_mode` 更新所选电脑的 Daemon；`get_session` 与 `list_sessions` MUST 返回会话的 `desiredMode`。running 或 pending 时 MUST 允许切换，并按 reply 的 `effective_at`/`strategy` 即时生效：`live` MUST 立即生效，`restart` MUST 重启当前轮并携带新 `turn_id`；客户端 MUST NOT 显示“已应用到当前轮”或“已重启当前轮”等切换成功提示；无 active turn 时 MUST NOT 显示切换提示。reply 与 `session.mode.changed` MUST 透传 `effectiveAt`、`reason`、`restart` 与 `turnId`。Agent 切换导致模式重置时 MUST 按返回的会话模式更新选择器。

#### Scenario: [mobile-remote-access/mode-selector] 按 Agent 渲染模式

- **WHEN** 用户在手机端打开一个 Claude 会话
- **THEN** 输入区在 Agent 与模型之间显示 default/plan/auto/acceptEdits；切换到无模式 Agent 时控件禁用

#### Scenario: [mobile-remote-access/set-session-mode] 选择模式回写 Daemon

- **WHEN** 用户在手机端选择 plan
- **THEN** 手机端发送 `set_session_mode`，Daemon 保存 desired 模式，后续 turn 使用 plan 模式

#### Scenario: [mobile-remote-access/set-session-mode-live] live 模式即时生效

- **WHEN** 会话有 active turn，Daemon 以 live 策略应用手机端提交的新模式
- **THEN** reply 返回 `effective_at = current_turn`、`strategy = live` 与 turnId，手机端立即更新模式且不显示切换成功提示

#### Scenario: [mobile-remote-access/set-session-mode-restart] restart 模式重启当前轮

- **WHEN** 会话有 active turn，Daemon 以 restart 策略应用手机端提交的新模式
- **THEN** reply 返回 `effective_at = current_turn`、`strategy = restart` 与新 turnId，手机端更新事件流且不显示切换成功提示

#### Scenario: [mobile-remote-access/mode-agent-switch] Agent 切换后同步模式

- **WHEN** 手机端切换 Agent 且当前模式不被新 Agent 支持
- **THEN** 返回的会话携带重置后的模式，选择器更新为新 Agent 的首个模式

### Requirement: 移动中继暴露原生上下文元数据但不含原生 id

移动中继 MAY 向手机暴露会话的原生上下文状态与覆盖水位等元数据；MUST NOT 暴露 native session id、prompt、消息正文或原始协议帧。上下文转移事件 MUST 作为 Daemon 元数据转发；手机 MUST NOT 依赖或请求 native id 来恢复会话。

#### Scenario: [mobile-remote-access/native-context-metadata] 暴露状态元数据

- **WHEN** 手机读取会话状态
- **THEN** 它可以获得原生上下文状态与覆盖水位，但不能获得 native session id

#### Scenario: [mobile-remote-access/no-native-id] 中继不发送原生 id

- **WHEN** Daemon 向手机转发上下文转移事件
- **THEN** 中继帧与手机可见载荷不含 native id、prompt 或消息正文

#### Scenario: [mobile-remote-access/transfer-event-forwarding] 转移事件按游标转发

- **WHEN** 会话在手机上处于打开状态并发生上下文转移
- **THEN** 手机按 durable 游标收到转移 Daemon 事件，不重复应用已消费事件

### Requirement: 移动会话列表顺序与最后用户消息时间

移动中继的 `list_sessions` 与 `list_project_sessions` MUST 返回每个会话的 `lastUserMessageAt`（`int64` Unix 毫秒数值），并按该字段倒序返回；相同值 MUST 按 `createdAt` 倒序、会话 ID 升序稳定排序。返回顺序 MUST 与 Daemon 的 `ListSessions` / `ListProjectSessions` 一致，MUST NOT 由移动端或中继按 `updatedAt` 重新排序。

#### Scenario: [mobile-remote-access/session-list-order] 中继列表顺序

- **WHEN** 手机请求 `list_sessions` 或 `list_project_sessions`
- **THEN** 每项包含 number 类型的 `lastUserMessageAt`，顺序按该时间倒序并按创建时间、会话 ID 稳定兜底

#### Scenario: [mobile-remote-access/session-list-time-immutable] 非消息变化不改变时间

- **WHEN** 会话只发生 turn 完成、权限或模式/模型切换等非用户发送消息的变化
- **THEN** `lastUserMessageAt` 与列表顺序保持不变

### Requirement: 移动中继会话 Git 状态

移动中继的 `list_sessions`、`list_project_sessions`、`get_session`、`set_session_title`、`set_session_agent` 与 `create_project_session` MUST 在会话 Git 状态可判定时于 `MobileSession` 携带 `gitStatus`，`list_session_changes` MUST 在会话快照中同样携带；不可判定时 MUST 省略。响应 MUST 只包含状态、分支与计数等摘要，MUST NOT 包含 diff、文件内容或 Git 命令输出。该字段 MUST 复用既有 sealed Session 编码，MUST NOT 新增中继方法；Go 服务端 MUST NOT 解析或依赖该字段。

#### Scenario: [mobile-remote-access/session-git-status-list] 列表与详情携带状态

- **WHEN** 手机请求 `list_sessions`、`list_project_sessions` 或 `get_session`，且会话工作区存在未提交变更或未合并提交
- **THEN** 响应中的 MobileSession 携带 `gitStatus`，包含状态、分支与计数，不含 diff 或文件内容

#### Scenario: [mobile-remote-access/session-git-status-catalog] 增量快照携带状态

- **WHEN** 手机通过 `list_session_changes` 增量同步会话目录
- **THEN** 每个会话快照在可判定时携带 `gitStatus`，删除墓碑与分页游标语义不变

#### Scenario: [mobile-remote-access/session-git-status-omitted] 无状态时省略

- **WHEN** 会话干净、无新增提交、已合并、非 Git 或探测失败
- **THEN** 响应中的 MobileSession 不包含 `gitStatus`

### Requirement: 手机端凭证登录

手机端 MUST 在未登录时只展示登录页，MUST NOT 展示会话、电脑列表或其他账号数据。登录 MUST 仅通过桌面端生成的二维码或登录凭证完成，MUST NOT 要求用户输入服务器地址；二维码与登录凭证 MUST 携带服务器地址、一次性登录凭证与该电脑的配对密钥，手机 MUST 使用该地址兑换账号令牌并保存在设备安全存储中，MUST NOT 向服务端发送配对密钥。兑换成功 MUST 返回 access + refresh token 与过期时间；手机之后 MUST 使用 refresh 轮换续期。已登录手机的本地登录态被服务端拒绝或配对失效时，手机 MUST 清除本地登录态并直接展示登录页（含扫码登录入口）及重新扫码提示，MUST NOT 停留在主界面持续重试。

#### Scenario: [mobile-remote-access/login-required] 未登录门禁

- **WHEN** 本地没有登录凭证的用户首次启动手机端
- **THEN** 只显示登录页，登录页不包含服务器地址、邮箱或验证码输入，不能进入会话或电脑列表，也不请求远端会话数据

#### Scenario: [mobile-remote-access/login-qr] 扫码登录

- **WHEN** 用户扫描桌面端展示的登录二维码
- **THEN** 手机解析其中的服务器地址、一次性凭证与配对密钥，向该地址兑换令牌并自动绑定生成二维码的电脑，本地保存配对密钥并进入该电脑的会话

#### Scenario: [mobile-remote-access/login-credential] 粘贴登录凭证

- **WHEN** 用户粘贴桌面端复制的登录凭证并提交
- **THEN** 手机解析其中的服务器地址、一次性凭证与配对密钥，兑换令牌并自动绑定生成凭证的电脑，本地保存配对密钥

#### Scenario: [mobile-remote-access/login-credential-invalid] 无效凭证被拒绝

- **WHEN** 手机提交格式错误（含缺失或非法配对密钥）、已过期或已使用的登录凭证
- **THEN** 登录失败并显示可诊断错误，不签发令牌、不建立电脑绑定

### Requirement: 手机设备标识上报

手机使用登录凭证兑换或添加电脑时 MUST 上报包含机型与系统版本的设备名称（例如 `iPhone 17 Pro · iOS 26.2`），MUST NOT 只上报固定产品名。服务端 MUST 按最新上报更新该配对记录的名称，并在列出已配对设备时返回该名称。机型信息不可用时手机 MUST 回退为平台名称与系统版本，登录与添加电脑 MUST 仍然成功。

#### Scenario: [mobile-remote-access/pairing-device-name] 上报机型与系统版本

- **WHEN** 手机首次使用登录凭证登录，或已登录手机添加另一台电脑
- **THEN** 兑换请求携带由机型与系统版本组成的设备名称；桌面端已配对设备列表展示该名称；同一设备再次配对时名称按最新上报更新

### Requirement: 移动 Agent 目录

Daemon 移动中继 MUST 通过 `list_agents` 返回当前电脑的 Agent 目录。除既有协议、能力与模式字段外，每个 Agent MUST 包含 `installed`、`latestVersion`、`executablePath`、`loginStatus`、`updateAvailable`、`isDefault` 与 `sessionCount`；`sessionCount` MUST 为该 Agent 在当前电脑上的会话数。中继 MUST 提供 `detect_agents`，触发一次安装与登录检测并返回与 `list_agents` 相同的目录结构。检测或最新版本查询失败时 MUST 返回空的最新版本且 `updateAvailable` 为 false，MUST NOT 伪造成功；Daemon 未启用 Agent 服务时 MUST 返回注册目录回退而不是失败。

#### Scenario: [mobile-remote-access/relay-agent-fields] Agent 目录字段

- **WHEN** 手机请求当前电脑的 `list_agents`
- **THEN** 返回每个 Agent 的安装状态、当前/最新版本、可执行文件、登录状态、可更新与默认标记及关联会话数；注册但非内置的 Agent 回退为已安装且可执行文件为空、登录状态未知

#### Scenario: [mobile-remote-access/relay-agent-detect] Agent 目录检测

- **WHEN** 手机请求 `detect_agents`
- **THEN** Daemon 执行一次检测并返回刷新后的版本与最新版本；最新版本查询失败时最新版本为空且不可升级，其余已安装字段保持真实

### Requirement: 桌面端关闭后的手机接入恢复

桌面端 MUST 经本机 Daemon 开启手机接入；Daemon MUST 持久化用户启用意图，并在桌面端关闭、Daemon 重启后，只要云会话仍有效，就自动恢复电脑注册与中继连接。桌面端未登录启动 MUST NOT 自动关闭 Daemon 已持久化的启用意图；只有显式登出或更换服务器地址才关闭。

#### Scenario: [mobile-remote-access/desktop-closed-relay] 桌面关闭后恢复中继

- **WHEN** 用户开启手机接入后关闭桌面端，随后 Daemon 进程重启
- **THEN** Daemon 使用已持久化的意图与云会话重新注册电脑并连接中继，手机仍能访问该电脑

### Requirement: 手机令牌刷新与 relay 续期

手机端 MUST 在凭证登录后持久化 access/refresh token 与过期时间；MUST 在启动、回到前台或 relay 重连前确保 access token 可用，并在 access 临近过期或服务端返回未认证时刷新：access 仍有效且未临近过期时 MUST NOT 触发 refresh token 轮换。刷新 MUST 轮换 refresh token 并持久化新值；刷新返回的新令牌 MUST 先保留在客户端内存中，持久化失败 MUST NOT 丢失新令牌或使刷新失败，MUST 记录持久化失败诊断日志并在后续持久化时写入最新值。单飞刷新 MUST 避免并发重复轮换；刷新因网络错误或响应丢失失败且不是服务端拒绝时 MUST 在服务端 30 秒重试宽限内自动重试一次，仍失败 MUST NOT 清除登录态并 MUST 记录诊断日志；只有 refresh 被拒绝/过期或服务端明确拒绝当前令牌时才清除本地登录态并进入登录页（含扫码登录入口）提示重新扫码连接。诊断日志 MUST NOT 包含 access token 或 refresh token 明文。手机登出 MUST 尽力撤销服务端会话并清除本机令牌。

#### Scenario: [mobile-remote-access/login-refresh-token] 登录返回令牌

- **WHEN** 手机使用有效登录凭证兑换
- **THEN** 服务端返回 access/refresh token 与过期时间，手机存入设备安全存储

#### Scenario: [mobile-remote-access/token-refresh] 自动刷新

- **WHEN** access 临近过期或 401
- **THEN** 手机单飞刷新并重试一次；网络错误保留登录态

#### Scenario: [mobile-remote-access/foreground-refresh-fresh] 回前台且 access 有效不轮换

- **WHEN** 手机回到前台且本地 access token 仍有效、未临近过期
- **THEN** 手机直接使用当前 access token，不发起 refresh token 轮换

#### Scenario: [mobile-remote-access/refresh-transient-retry] 刷新瞬时失败宽限内重试

- **WHEN** 刷新请求因网络错误或响应丢失失败，且错误不是服务端拒绝当前令牌
- **THEN** 手机在服务端 30 秒重试宽限内自动重试一次；重试成功则更新令牌并保留登录态，仍失败则保留登录态并记录诊断日志，不进入登录页

#### Scenario: [mobile-remote-access/token-persist-failure] 令牌持久化失败保留新令牌

- **WHEN** 刷新成功但把新令牌写入本地安全存储失败
- **THEN** 本次刷新仍成功，内存中保留新的 refresh token 且不触发登录失效，并记录持久化失败诊断日志；后续持久化时写入最新令牌

#### Scenario: [mobile-remote-access/refresh-failure-log] 刷新失败诊断日志

- **WHEN** 刷新请求失败或令牌持久化失败
- **THEN** 客户端诊断日志记录失败事件与错误信息，且不包含 access token 或 refresh token 明文

#### Scenario: [mobile-remote-access/relay-token-renewal] relay 重连刷新

- **WHEN** 手机中继断线重连且刷新或获取 access token 失败
- **THEN** 手机停止重连、清除本地登录态并进入登录页（含扫码登录入口）提示重新扫码连接

#### Scenario: [mobile-remote-access/logout-revokes] 登出撤销

- **WHEN** 用户确认退出登录
- **THEN** 手机尽力撤销服务端会话并清除本机令牌，不删除桌面数据

### Requirement: 移动中继心跳与前台恢复

手机中继连接期间 MUST 周期性发送密封 `ping` 并等待响应；超时 MUST 关闭 socket 并复用指数退避重连。中继连接或重连成功建立后 MUST 立即发送一次密封 `ping`，MUST NOT 等待下一个周期。AppState 回到 active MUST 立即发起心跳或重连，MUST NOT 等待退避计时器；若此时中继 socket 仍在建立中，MUST NOT 中止该 socket，MUST 让其在既有连接超时内完成并随后立即心跳。AppState 回到 active 后对既有 socket 的首次心跳若超时，MUST 视为原连接可能已失效并立即关闭 socket 重连、进入连接中状态，MUST NOT 仅凭该次超时判定电脑离线或展示「电脑端未连接」；重连后新连接上的心跳确认电脑无响应时 MUST 展示「电脑端未连接」。presence 离线通知导致的 pending 请求拒绝 MUST NOT 被心跳视为 `ping` 超时，MUST NOT 因此关闭中继 socket。Daemon MUST 以密封 `pong` 响应 `ping`，服务端仍只转发密文。

#### Scenario: [mobile-remote-access/foreground-stale-heartbeat] 回前台旧连接心跳超时按断线处理

- **WHEN** 应用从后台回到 active，既有 socket 仍看似连接但首次心跳超时
- **THEN** 手机不报告电脑离线，关闭该 socket 并立即重连、显示连接中提示；重连后的心跳确认电脑无响应时才显示「电脑端未连接」

#### Scenario: [mobile-remote-access/relay-heartbeat] 心跳超时触发重连

- **WHEN** 手机在连接期间发送 `ping` 且超过允许时间未收到 `pong`
- **THEN** 手机关闭当前 socket，并按指数退避使用 fresh access token 重连

#### Scenario: [mobile-remote-access/foreground-reconnect] 回到前台立即恢复

- **WHEN** 应用从后台回到 active 且中继连接已失效
- **THEN** 手机立即发起心跳或重连，不等待下一次退避计时

#### Scenario: [mobile-remote-access/relay-ping-method] ping 走密封中继

- **WHEN** 手机发送 `ping` 请求
- **THEN** Daemon 返回密封 `pong` 响应，服务端观察到的仍是密文

#### Scenario: [mobile-remote-access/relay-heartbeat-on-open] 连接建立后立即心跳

- **WHEN** 中继 socket 首次连接或重连成功后
- **THEN** 手机立即发送一次密封 `ping`，Daemon 返回 `pong`，状态在下一次周期心跳之前完成同步

#### Scenario: [mobile-remote-access/foreground-reconnect-pending] 前台恢复不打断在建连接

- **WHEN** AppState 回到 active 时中继 socket 仍处于 CONNECTING
- **THEN** 不关闭该 socket，连接按既有超时完成，随后立即发送心跳

#### Scenario: [mobile-remote-access/relay-notice-not-timeout] 离线通知不关闭中继 socket

- **WHEN** 服务端发送「电脑离线」通知使进行中的心跳被拒绝
- **THEN** 手机保持中继 socket 打开，不触发重连；后续心跳继续探测恢复

### Requirement: 移动端水合与重连语义

手机首次打开会话 MUST 先渲染本地缓存（若有），再向 Daemon 对账 durable 游标：缓存存在时从缓存最后应用的 seq 分页拉取向前缺口；缓存可只覆盖部分区间，用户上翻到顶部或最新窗口不足一屏时 MUST 按 `before_seq=已加载最早 seq` 每次只加载一页更早历史，直到 `first_seq`。缓存不存在时 MUST 只加载最新一页 durable 事件（`before_seq=get_session.lastSeq+1`，初始约 20 条），再补齐到读取时最新游标并建立 session 订阅，MUST NOT 从 0 全量加载，MUST NOT 在成功加载最新窗口前建立订阅。更早历史 MUST 按需加载，MUST NOT 在打开时一次性全量拉取；最新窗口不足一屏时 MUST 自动逐页补齐到可滚动或历史耗尽。用户手势在顶部结束（即使 offset 未变化）MUST 触发一页更早历史；前置页未增加可视内容高度时 MUST NOT 自动连续补齐下一页，避免页面反复前置跳动；仅在用户再次上翻、顶部手势结束，或最新窗口仍不足一屏时 MAY 继续请求下一页；加载期间 MUST NOT 并发重复请求。最新窗口加载失败 MUST 保持已加载游标并退避重试，MUST NOT 用 `get_session.lastSeq` 跳过历史。更早页加载失败 MUST 保留已加载内容与游标、展示可诊断错误并允许重试，MUST NOT 清空已加载内容，MUST NOT 在失败后继续自动请求。同一进程重连 MUST 只按本地游标补齐向前缺口，MUST NOT 再次全量加载或重复拉取已加载的更早历史。Daemon 的 `store_epoch` 变化或 Daemon lastSeq 小于本地游标 MUST 视为数据重置，清空该会话缓存后按最新窗口重建。离开会话 MUST 从订阅意图中移除该会话；手机 MUST 按周期续期，Daemon MUST 在租约过期后停止推送。

#### Scenario: [mobile-remote-access/cold-start-cache-first] 缓存优先水合

- **WHEN** 手机打开一个已有本地缓存的会话
- **THEN** 先展示缓存 transcript 与游标，再从该游标分页拉取缺口并更新 UI

#### Scenario: [mobile-remote-access/cold-start-hydrate] 冷启动全量水合

- **WHEN** 手机首次打开一个没有本地缓存的已有历史会话
- **THEN** 只加载最新一页 durable 行并补齐到读取时最新游标，重建 transcript 后建立 session 订阅；不从 `after_seq=0` 全量加载

#### Scenario: [mobile-remote-access/hydrate-failure-no-skip] 加载失败不跳过历史

- **WHEN** 首次最新窗口加载失败
- **THEN** 手机保持游标不变、展示可诊断错误并退避重试，不订阅，不按 `get_session.lastSeq` 跳过历史，也不回退到从 0 加载

#### Scenario: [mobile-remote-access/reconnect-resume] 重连只补缺口

- **WHEN** 同一进程内中继断开后重连
- **THEN** 手机不再全量加载历史，只从本地游标分页拉取缺口并恢复订阅，不重复拉取已加载的更早历史

#### Scenario: [mobile-remote-access/store-epoch-reset] 数据重置后重建

- **WHEN** `get_session` 返回的 `store_epoch` 与本地缓存不一致，或 Daemon lastSeq 小于本地游标
- **THEN** 手机清空该会话缓存并按最新窗口重新加载，不把旧事件应用到新数据，不回到游标 0 全量加载

#### Scenario: [mobile-remote-access/scroll-back-history] 上翻按需加载更早历史

- **WHEN** 已加载窗口的最早 seq 大于 `first_seq`，用户上翻到顶部，或最新窗口不足一屏自动补齐
- **THEN** 手机按 `before_seq=已加载最早 seq` 只请求一页更早事件，升序前置到 transcript 并写入缓存，已加载窗口扩展到该页最早 seq

#### Scenario: [mobile-remote-access/scroll-back-invisible-no-auto-continuation] 不可见更早页不自动续拉

- **WHEN** 内容高于视口，前置的一页事件没有增加可视内容高度且用户仍在顶部，已加载最早 seq 仍大于 `first_seq`
- **THEN** 手机只前置这一页并停止请求，不连续自动加载下一页；保留已加载内容与游标，用户再次上翻或顶部手势结束时再按新的 `before_seq` 请求下一页；失败时停止自动请求并保留已加载内容

#### Scenario: [mobile-remote-access/scroll-back-no-more] 到达最早游标停止

- **WHEN** 反向请求返回空页，或已加载最早 seq 等于 `first_seq`
- **THEN** 手机不再请求更早历史，并隐藏顶部加载状态

#### Scenario: [mobile-remote-access/history-page-failure] 更早页失败保留内容

- **WHEN** 更早历史请求失败
- **THEN** 手机保留已加载 transcript 与游标，在列表顶部展示可诊断错误并允许重试，不清空内容、不回退到 0、不在失败后继续自动请求

#### Scenario: [mobile-remote-access/unsubscribe-live-teardown] 离开会话取消双订阅

- **WHEN** 用户离开会话页面
- **THEN** 手机移除该会话的 durable 与 live 订阅意图，Daemon 停止为该会话推送，不在后台继续拉取或缓存实时事件

### Requirement: 配对密钥离线交付

桌面端 MUST 在登录凭证载荷中携带电脑级配对密钥，并通过二维码或可复制文本交付；Daemon MUST NOT 通过服务端协议或中继帧发送该密钥；服务端 MUST NOT 接收、保存或转发该密钥。手机 MUST 只在本地安全存储中保存该密钥，兑换请求 MUST NOT 携带该密钥。

#### Scenario: [mobile-remote-access/pairing-key-delivery] 载荷交付密钥

- **WHEN** 桌面端展示登录凭证载荷
- **THEN** 载荷包含服务器地址、一次性登录凭证以及配对密钥；手机解析后本地保存密钥，兑换请求不含密钥

#### Scenario: [mobile-remote-access/pairing-key-server-blind] 服务端零接触密钥

- **WHEN** 手机兑换登录凭证并建立中继
- **THEN** 服务端请求、数据库与日志均不含配对密钥，中继只转发密文

### Requirement: 移动中继密封帧编码

手机与电脑之间的 `/relay` 数据帧 MUST 为单一二进制 `Frame{route,encoding,nonce,ciphertext}`。`route` MUST 为明文，包含 kind、source_conn_id、target_conn_id 与 target_role；数据帧（`REQUEST`/`RESPONSE`/`PUSH`）的 `encoding` MUST 声明 `nonce/ciphertext` 解出的业务载荷编码，`nonce/ciphertext` MUST 为端到端 AES-GCM 密封后的业务载荷；服务端生成的 `NOTICE` 控制帧 MUST 不使用 `encoding`、使用空 `nonce`，并让 `ciphertext` 承载明文 `ServerPush`。MUST NOT 存在明文业务载荷或 JSON 文本帧。服务端 MUST 只解析 route 并按 computer 房间内的连接/角色转发，MUST 原样转发 `encoding`、`nonce` 与 `ciphertext`；MUST 回填 source_conn_id 且 MUST NOT 信任客户端提供的 source；MUST NOT 解释编码或解析、记录、保存 nonce/ciphertext 内的业务内容与密钥。`list_session_events` 与变更通知中的 `payload_json` MUST 为合法 JSON 字符串并保留行信封与展示所需字段，移动中继 MAY 对工具调用/结果载荷做展示投影与截断；MUST NOT 截断普通对话文本，MUST NOT 修改 durable 存储中的原始行。

#### Scenario: [mobile-remote-access/relay-frame-encoding] 所有帧密封二进制

- **WHEN** 手机与电脑经 `/relay` 建立连接并交换请求、响应、事件或心跳
- **THEN** 每个数据帧均为二进制 `Frame`，文本帧被忽略；route 只含连接/角色元数据，密文内不含 native session id 的明文，服务端日志不含明文或配对密钥

#### Scenario: [mobile-remote-access/relay-source-stamping] 服务端回填来源连接

- **WHEN** 手机发送 `REQUEST` 或电脑发送 `RESPONSE`/`PUSH`
- **THEN** 服务端用实际连接 ID 覆盖 `source_conn_id` 后再转发，客户端提供的 source 不被信任

### Requirement: 配对密钥重置

Daemon MUST 支持重置电脑级配对密钥：轮换并持久化新密钥、清空设备绑定与订阅，并尽力撤销该电脑的全部配对；撤销失败 MUST NOT 回滚已轮换的密钥。重置后旧密钥 MUST NOT 解密任何中继帧；桌面端 MUST 重新生成携带新密钥的登录凭证载荷并提示所有手机重新扫码；手机 MUST 停止对失效电脑的重试、清除本地登录态并进入登录页（含扫码登录入口）提示重新扫码。

#### Scenario: [mobile-remote-access/pairing-key-reset] 重置轮换密钥

- **WHEN** 用户在桌面端确认重置配对密钥
- **THEN** Daemon 轮换并持久化密钥、撤销该电脑全部配对；桌面端登录凭证载荷换用新密钥并提示重新扫码；旧密钥无法解密新帧

#### Scenario: [mobile-remote-access/pairing-key-reset-phone] 手机提示重新扫码

- **WHEN** 重置或撤销后手机连接、重连或冷启动刷新电脑
- **THEN** 手机检测到本机配对已失效，停止重试、清除本地登录态并进入登录页（含扫码登录入口）提示重新扫码连接

#### Scenario: [mobile-remote-access/pairing-key-reset-revoke-failure] 撤销失败仍轮换

- **WHEN** 服务端不可达导致撤销配对失败
- **THEN** Daemon 仍完成密钥轮换，旧密钥无法解密，桌面端如实提示部分失败

### Requirement: 移动事件类型枚举
手机中继的 durable 与 live 事件 `type` MUST 以枚举编码，MUST NOT 使用任意字符串。`EventType` MUST 按号段区分词汇：`1–99` 为 `row_kind='line'` 的 transcript 行类型（`user`、`assistant`、`system`、`attachment`），`100+` 为 `row_kind='daemon'` 的生命周期事件；`LiveEventType` MUST 独立枚举 `turn.snapshot`、`turn.delta`、`turn.item.started`、`turn.item.completed`、`turn.usage`。手机端解码后 MUST 映射回与 Daemon 一致的稳定事件名；未知枚举值 MUST NOT 导致整帧丢弃。

#### Scenario: [mobile-remote-access/event-type-enum] 枚举编码与号段

- **WHEN** 中继转发 durable 行或 live 事件
- **THEN** `type` 为枚举值：`1–99` 只对应 transcript 行类型，`100+` 只对应 Daemon 生命周期事件；live 事件使用独立枚举

#### Scenario: [mobile-remote-access/event-type-enum-roundtrip] 解码映射回稳定名称

- **WHEN** 手机解码枚举事件
- **THEN** 得到 `user`/`assistant`/`system`/`attachment`、`session.*`/`turn.*`/`permission.*` 或对应的 live 名称，历史重建与实时渲染行为不变

#### Scenario: [mobile-remote-access/event-type-enum-unknown] 未知枚举值不丢帧

- **WHEN** 手机收到未来版本新增的枚举值
- **THEN** 帧仍被接受，未知类型被忽略且 durable 游标继续推进

### Requirement: 移动中继 session 订阅租约与重订阅

手机 MUST 在 session 订阅意图变化、socket 打开、收到 `ResubscribeRequired` 时以及至少每 20 秒发送一次 `sync_subscriptions`。Daemon MUST 为该连接刷新所有列出的 session 订阅租约，并 MUST 在最后一次续期超过 60 秒后删除该连接的订阅、停止推送。Daemon 每次中继连接成功 MUST 广播 `ResubscribeRequired`，让在线手机立即重发订阅；Daemon 进程重启后 MUST 通过该广播与手机重发重建订阅。

#### Scenario: [mobile-remote-access/lease-renewal] 周期续期保持推送

- **WHEN** 手机保持会话打开并每 20 秒发送 `sync_subscriptions`
- **THEN** Daemon 持续刷新租约并继续推送该会话的变更通知与 live 事件

#### Scenario: [mobile-remote-access/lease-expiry] 停止续期后停止推送

- **WHEN** 手机断开或停止续期超过 60 秒
- **THEN** Daemon 删除该连接的 session 订阅，不再上报该会话的变更通知或 live 事件

#### Scenario: [mobile-remote-access/resubscribe-after-daemon-reconnect] daemon 重连后自动重订阅

- **WHEN** Daemon socket 重连或进程重启后广播 `ResubscribeRequired`
- **THEN** 在线手机立即重发 session 订阅，无需重新打开会话页即可恢复事件推送

### Requirement: 移动会话列表增量同步与广播

Daemon MUST 在会话创建、更新、删除或保留清理后向所有手机广播一次 `SessionsChanged`，MUST NOT 按客户端重复上报；服务端负责 fan-out。手机 MUST 以 `(updated_at, session_id)` 游标分页调用 `list_session_changes`，合并会话快照与删除墓碑，直到 `has_more=false`。响应 MUST 携带 `store_epoch`；epoch 变化 MUST 使手机清空该电脑的本地会话与事件缓存并从头同步。

#### Scenario: [mobile-remote-access/catalog-incremental] 增量拉取会话变更

- **WHEN** 手机收到 `SessionsChanged` 并携带本地最大更新时间分页拉取
- **THEN** 只收到游标之后的会话快照或删除项，并合并到列表与缓存，不重复应用旧项

#### Scenario: [mobile-remote-access/catalog-deletion] 删除墓碑移除缓存

- **WHEN** 会话被显式删除或保留策略清理后手机增量同步
- **THEN** `list_session_changes` 返回该会话的删除墓碑，手机从列表与缓存中移除该会话及其事件

#### Scenario: [mobile-remote-access/catalog-store-epoch-reset] epoch 变化清空缓存

- **WHEN** 手机同步会话列表时发现响应中的 `store_epoch` 与本地不同
- **THEN** 手机清空该电脑的会话与事件缓存，并从无游标重新全量同步

#### Scenario: [mobile-remote-access/catalog-broadcast-once] 多客户端只广播一次

- **WHEN** 同一电脑有多个手机打开会话列表，Daemon 发生一次会话变更
- **THEN** Daemon 只发送一次 `SessionsChanged`，服务端 fan-out 给各手机；各手机按自己的游标独立拉取

#### Scenario: [mobile-remote-access/catalog-pagination-ties] 同时间戳分页不丢项

- **WHEN** 多个会话具有相同的 `updated_at` 且跨分页边界
- **THEN** 以 `(updated_at, session_id)` 复合游标继续拉取，所有变更恰好返回一次

### Requirement: 移动端本地缓存优先

手机 MUST 在本地磁盘持久化全部会话元数据与已打开会话的 durable 事件；MUST 先渲染缓存再与 Daemon 同步，MUST 在同步到新数据后更新页面。缓存 MAY 只覆盖部分区间（最新窗口与按需加载的更早页），不要求从会话最早事件连续；写入更早事件时缓存高水位 MUST 只取已存事件的最大 seq，MUST NOT 用 Daemon 读取时 lastSeq 推进到未缓存区间。缓存 MUST 使用服务器地址与 computer_id 隔离；MUST 以约 1 GiB 为上限按最近访问整会话淘汰事件并保留会话元数据；MUST NOT 缓存 live 事件；MUST NOT 在该缓存中持久化账号令牌或配对密钥。

#### Scenario: [mobile-remote-access/cache-first-list] 列表先展示缓存

- **WHEN** 手机打开会话列表且本地已有缓存
- **THEN** 立即展示缓存会话，随后增量同步并更新状态、标题与删除项

#### Scenario: [mobile-remote-access/cache-first-session] 会话先展示缓存

- **WHEN** 手机打开一个已有本地缓存的会话
- **THEN** 立即展示缓存 transcript，再从 Daemon 拉取缺口并更新 UI

#### Scenario: [mobile-remote-access/cache-partial-range] 部分区间缓存

- **WHEN** 本地缓存只包含会话的一段（例如最新窗口与已上翻的更早页），而 Daemon 还有更早或更新的区间
- **THEN** 手机先渲染缓存区间，按游标补齐向前缺口，并在上翻时继续补齐更早区间；缓存高水位保持为已存事件的最大 seq

#### Scenario: [mobile-remote-access/cache-lru-eviction] 超预算淘汰事件

- **WHEN** durable 事件缓存超过约 1 GiB
- **THEN** 手机按最近访问时间整会话删除最久未使用会话的事件，保留其会话元数据，且不淘汰当前打开会话

#### Scenario: [mobile-remote-access/cache-isolation] 不同电脑缓存隔离

- **WHEN** 用户切换到另一台已配对电脑
- **THEN** 手机只读取目标电脑的缓存与会话游标，不混入原电脑的会话或事件

### Requirement: 移动端缓存记录会话最早游标

移动端事件缓存 MUST 持久化 Daemon `list_session_events` 响应中的会话最早 durable 游标 `first_seq`，并随向前补齐、反向更早页、最新窗口替换及空页响应更新；`first_seq` 为 0 时 MUST 视为未知且 MUST NOT 覆盖已记录的已知值；替换缓存窗口 MUST 丢弃旧值并以替换响应或清空值（未知）为准。缓存恢复 MUST 使用已缓存最早事件 seq 与持久化的 `first_seq` 判定是否存在更早历史：已缓存最早 seq 不大于 `first_seq` 时 MUST 视为历史已耗尽，打开会话 MUST NOT 为更早历史发起 `list_session_events` 请求，MUST NOT 展示顶部加载状态；已缓存最早 seq 大于 `first_seq` 或 `first_seq` 未知时 MUST 保留按需加载与不足一屏自动补齐行为。

#### Scenario: [mobile-remote-access/cache-first-seq-persist] 持久化最早游标

- **WHEN** 移动端通过向前补齐、反向更早页、最新窗口替换或空页响应写入事件缓存，或替换、清空缓存窗口
- **THEN** 缓存保存响应中的 `first_seq` 并在重开时读回；未知值不覆盖已记录的最早游标；替换或清空后以新值为准

#### Scenario: [mobile-remote-access/cache-earliest-no-refetch] 缓存已含最早事件时打开不重拉

- **WHEN** 本地缓存已覆盖会话最早事件（已缓存最早 seq 不大于持久化 `first_seq`），用户打开该会话，内容不足一屏或上翻到顶部
- **THEN** 手机不发起更早历史 `list_session_events` 请求，不展示顶部加载状态；仅缓存部分区间时仍按 `before_seq` 按需加载

### Requirement: 中继修改会话名称

移动中继 MUST 提供 `set_session_title` 方法，参数 MUST 包含 `sessionId` 与 `title`；成功 MUST 返回更新后的会话快照，其中包含新名称与更新后的 `updatedAt`。Daemon MUST 对名称应用会话名称规范化规则；规范化后为空 MUST 返回 `invalid_argument`，会话不存在 MUST 返回 `not_found`。失败 MUST NOT 修改会话名称或更新时间，MUST NOT 中断连接。

#### Scenario: [mobile-remote-access/session-rename-relay] 名称往返

- **WHEN** 手机调用 `set_session_title` 提交一个新名称
- **THEN** 响应返回含新名称的会话快照，后续 `get_session` 与 `list_sessions` 返回同一名称，`lastUserMessageAt` 不变

#### Scenario: [mobile-remote-access/session-rename-relay-reject] 空名称与未知会话被拒绝

- **WHEN** 手机提交空名称或对一个不存在的会话调用 `set_session_title`
- **THEN** 分别返回 `invalid_argument` 或 `not_found`，会话数据保持不变

### Requirement: 中继删除会话

移动中继 MUST 提供 `delete_session` 方法，参数 MUST 包含 `sessionId`；成功 MUST 返回被删除的会话 ID 与非致命警告列表。Daemon MUST 在会话存在进行中的 turn、starting turn、正在打开 worker 或待响应权限时以 `failed_precondition` 拒绝；会话不存在 MUST 返回 `not_found`。失败 MUST NOT 删除任何会话数据，MUST NOT 中断连接。

#### Scenario: [mobile-remote-access/session-delete-relay] 删除往返

- **WHEN** 手机对一个已完成会话调用 `delete_session`
- **THEN** 返回该会话 ID 与警告列表，后续 `get_session` 与 `list_sessions` 不再包含该会话，目录变更推送删除墓碑

#### Scenario: [mobile-remote-access/session-delete-relay-busy] 忙碌会话拒绝删除

- **WHEN** 手机对一个 running 或 pending 会话调用 `delete_session`
- **THEN** 返回 `failed_precondition`，会话与事件保持不变

### Requirement: 移动中继 list_providers 官方订阅元数据

Daemon 移动中继 MUST 在 `list_providers` 响应中同时返回当前电脑已添加的供应商与 Agent 官方订阅元数据。官方订阅 MUST 只包含本机已安装且支持官方订阅额度查询的 Agent（Claude Code / Codex / Gemini CLI），字段 MUST 包含 `agentId`、`agentName`、`providerName`、`installed`、`authenticated`、`subscriptionLogin`、`loginStatus` 与 `planName`；`planName` 不可得时 MUST 为空字符串。官方订阅元数据 MUST NOT 包含令牌、OAuth 凭据或上游响应体。官方订阅服务不可用、未启用或查询失败时 MUST 返回空数组，且 MUST NOT 使已添加供应商列表失败或阻塞页面。

#### Scenario: [mobile-remote-access/relay-official-subscriptions] 返回官方订阅元数据

- **WHEN** 已安装 Claude Code、Codex 或 Gemini CLI 的手机客户端请求 `list_providers`
- **THEN** 响应包含对应 Agent 的官方订阅元数据与登录状态，且不包含令牌或凭据内容

#### Scenario: [mobile-remote-access/relay-official-subscriptions-empty] 官方订阅不可用返回空数组

- **WHEN** 官方订阅服务未启用、不可用或查询失败
- **THEN** `list_providers` 仍成功返回已添加供应商，官方订阅为空数组，不使请求失败

### Requirement: 移动中继余量查询

Daemon 移动中继 MUST 支持 `list_usages{refresh?}`，返回当前电脑已添加供应商与已安装且受支持 Agent 官方订阅的归一化余量条目（目标、状态、原因、金额、额度窗口、查询时间与 stale 标记）；条目 MUST 以目标 `kind`（`added_provider` / `official_subscription`）与对应 ID 区分两类来源。MUST 支持 `get_provider_usage{providerId,refresh?}`，返回单个已添加供应商的同一结构。`refresh=true` MUST 绕过 Daemon 余量缓存；缺省或 false MUST 复用缓存。查询语义、缓存、stale 保留与原因码 MUST 与桌面端对应余量一致。

供应商余量服务或官方订阅服务未启用、不可用或查询失败时，`list_usages` MUST 仍成功返回另一类可用条目（均不可用时返回空条目），而不是使请求失败。未知供应商的 `get_provider_usage` MUST 返回可诊断的 not_found。响应 MUST NOT 包含供应商 API Key、OAuth token、凭据内容、Authorization 头或上游响应体；单条余量查询失败 MUST NOT 使其他条目或供应商/官方订阅列表失败。

#### Scenario: [mobile-remote-access/provider-usage-relay] 中继读取余量

- **WHEN** 手机经中继请求 `list_usages` 或 `get_provider_usage`
- **THEN** 返回当前电脑 Daemon 的归一化余量；refresh 绕过缓存；未知供应商返回 not_found；响应中不含凭据或上游响应体

#### Scenario: [mobile-remote-access/official-subscription-usage-relay] 中继读取官方订阅余量

- **WHEN** 手机经中继请求 `list_usages` 且当前电脑存在已安装的官方订阅 Agent
- **THEN** 返回目标为 `official_subscription` 的官方订阅归一化余量；refresh 绕过缓存；未启用时不含官方订阅条目且不使请求失败；响应中不含凭据或上游响应体

### Requirement: 电脑端在线状态通知

服务端中继 MUST 在同一电脑的电脑连接加入时，向该房间内的所有手机广播「电脑在线」；在同一电脑最后一条电脑连接离开时广播「电脑离线」。手机 `REQUEST` 到达时若房间内没有电脑连接，服务端 MUST 立即向该手机回「电脑离线」通知，MUST NOT 把该请求排队、缓冲或延迟重放。通知 MUST 是服务端生成的 `NOTICE` 控制帧：`nonce` 为空，`ciphertext` 承载明文 `ServerPush`；MUST NOT 承载端到端加密的业务载荷、配对密钥、令牌或任何会话内容。

#### Scenario: [mobile-remote-access/desktop-offline-notice] 电脑离线时请求即时收到通知

- **WHEN** 电脑没有任何中继连接时，已配对手机发送 `REQUEST`
- **THEN** 该手机立即收到「电脑离线」通知，中继连接保持打开，请求不被投递给任何连接、不排队也不缓冲

#### Scenario: [mobile-remote-access/desktop-offline-broadcast] 电脑断开广播离线

- **WHEN** 电脑的最后一条中继连接断开，且房间内仍有已配对手机连接
- **THEN** 房间内所有手机收到「电脑离线」通知，手机连接不被关闭

#### Scenario: [mobile-remote-access/desktop-online-broadcast] 电脑恢复广播在线

- **WHEN** 电脑重新建立中继连接并加入房间
- **THEN** 房间内所有已连接手机收到「电脑在线」通知

#### Scenario: [mobile-remote-access/desktop-offline-no-replay] 离线请求不补投

- **WHEN** 电脑离线期间手机发送过请求，随后电脑重新上线
- **THEN** 服务端与 Daemon MUST NOT 补投或重放这些请求，手机需重新发起请求

### Requirement: 电脑端未连接提示

手机端 MUST 把「电脑离线」与服务端不可达区分开：收到电脑离线通知或心跳确认电脑无响应时，MUST 立即以「电脑端未连接」类可读错误快速失败进行中的请求与后续请求，MUST NOT 等待请求超时，MUST NOT 用「服务器暂未响应」「无法连接到服务器」描述电脑离线。全局连接横幅 MUST 在服务端连接正常但电脑离线时展示该提示，并在收到电脑在线通知或心跳恢复后清除。会话列表与会话详情 MUST 展示同一语义的提示；发送消息、加载历史等失败 MUST NOT 被静默隐藏。

#### Scenario: [mobile-remote-access/desktop-offline-request-fails-fast] 离线请求快速失败

- **WHEN** 手机已知电脑离线，用户打开会话、加载历史或切换文件/变更列表
- **THEN** 请求在约 1 秒内失败并展示「电脑端未连接」类可读错误，而不是等待 15 秒后显示「连接超时」

#### Scenario: [mobile-remote-access/desktop-offline-banner] 离线横幅准确展示

- **WHEN** 手机中继 socket 正常但电脑离线
- **THEN** App 级横幅展示「电脑端未连接」及电脑端启动/网络恢复提示，MUST NOT 显示为服务器连接失败

#### Scenario: [mobile-remote-access/desktop-offline-session-hint] 会话操作提示未发送

- **WHEN** 电脑离线时用户在会话页发送消息
- **THEN** 乐观消息回滚，页面展示「电脑端未连接」并说明消息未发送，MUST NOT 以「服务器暂未响应」提示

#### Scenario: [mobile-remote-access/desktop-offline-recovered] 电脑恢复后清除提示

- **WHEN** 手机收到电脑在线通知或心跳恢复成功
- **THEN** 横幅与页面内离线提示自动清除，依赖连接的数据按既有重试/水合逻辑恢复，无需重启 App

### Requirement: 移动中继运行中追加消息

移动中继 MUST 支持 `steer_turn` 密封请求，请求 MUST 包含 `session_id`、`client_message_id` 与 `input`；Daemon MUST 把它注入当前 active turn，并返回 `turn_id` 与 `message_id`。请求与响应 MUST 使用与 `start_turn` 相同的密封帧与服务端仅转发密文语义；Go 服务端 MUST NOT 解析方法或消息正文。会话不满足 steering 准入时 MUST 返回可读错误，MUST NOT 创建新 turn 或写入 durable 用户行。手机 MUST 能通过既有 durable 事件流看到注入消息，并在重连后按游标重建。

#### Scenario: [mobile-remote-access/steer-running-turn] 远程运行中注入

- **WHEN** 手机在 running 会话发送普通文本并调用 `steer_turn`
- **THEN** Daemon 在同一 turn 内注入消息并返回 turn/message 标识；手机从 durable 事件看到该用户消息，不出现新 turn

#### Scenario: [mobile-remote-access/steer-rejected] 远程注入被拒绝

- **WHEN** 会话没有 active turn 或 Agent 不支持 steering，手机调用 `steer_turn`
- **THEN** 手机收到可读错误，Daemon 不创建新 turn、不写 durable 用户行

### Requirement: 移动中继会话当前分支

移动中继的 `list_sessions`、`list_project_sessions`、`get_session`、`set_session_title`、`set_session_agent` 与 `create_project_session` MUST 在会话工作区当前 HEAD 分支可解析时于 `MobileSession` 携带 `gitBranch`，`list_session_changes` MUST 在会话快照中同样携带；不可解析时 MUST 省略。分支 MUST 与 Daemon 返回的 `Session.git_branch` 一致，MUST NOT 来自项目根目录或创建基线。该字段 MUST 复用既有 sealed Session 编码，MUST NOT 新增中继方法；Go 服务端 MUST NOT 解析或依赖该字段。

#### Scenario: [mobile-remote-access/session-git-branch-list] 列表与详情携带分支

- **WHEN** 手机请求 `list_sessions`、`list_project_sessions` 或 `get_session`，且会话工作区分支可解析
- **THEN** 响应中的 MobileSession 携带与 Daemon 一致的 `gitBranch`，不新增中继方法

#### Scenario: [mobile-remote-access/session-git-branch-catalog] 增量快照携带分支

- **WHEN** 手机通过 `list_session_changes` 增量同步会话目录
- **THEN** 每个会话快照在分支可解析时携带 `gitBranch`，删除墓碑与分页游标语义不变

### Requirement: 移动中继计划审批响应

移动中继 MUST 支持 sealed `respond_plan_approval`，参数包含 `session_id`、`approval_id`、`option_id` 与可选 `feedback`，并 MUST 返回与 Daemon 一致的 accepted、turn_id 与 error。中继 MUST 只转发密文，MUST NOT 解析计划正文或选项。durable 事件枚举 MUST 包含 `PLAN_APPROVAL_REQUESTED = 116` 与 `PLAN_APPROVAL_RESOLVED = 117`，手机端解码后 MUST 映射回 `plan.approval.requested` / `plan.approval.resolved`；未知枚举值 MUST NOT 导致整帧丢弃。

#### Scenario: [mobile-remote-access/respond-plan-approval] 提交审批响应

- **WHEN** 手机端对 pending 审批提交 option_id 与 feedback
- **THEN** 中继以 sealed 请求转发到 Daemon，并返回 accepted/turn_id/error，手机端按结果更新计划卡

#### Scenario: [mobile-remote-access/plan-approval-event-enum] 枚举往返

- **WHEN** 中继转发计划审批 requested/resolved
- **THEN** 手机端得到稳定的 `plan.approval.requested` / `plan.approval.resolved` 名称，载荷字段完整，重连回放一致

#### Scenario: [mobile-remote-access/plan-approval-reconnect] 重连恢复审批

- **WHEN** 手机端在审批 pending 时断线并重连
- **THEN** durable 回放恢复计划卡与可响应状态，不依赖实时推送

### Requirement: 会话列表分页

Daemon 的 `ListSessions` 与移动中继的 `list_sessions` MUST 使用 `(updated_at, session_id)` 降序的 keyset 游标分页，单页大小有界并返回是否还有下一页及下一页游标；不得一次返回全部会话或使用 OFFSET 扫描。客户端 MUST 逐页读取直到没有下一页，不得假设首次响应包含全部会话。翻页快照只用于读取，不承担删除对账；删除与更新仍由增量目录同步负责。

#### Scenario: [mobile-remote-access/list-sessions-page] 按游标翻页

- **WHEN** 会话数量超过单页上限且客户端请求会话列表
- **THEN** 首次响应只含一页会话并携带下一页游标，客户端继续请求后不重不漏地取得剩余会话

#### Scenario: [mobile-remote-access/list-sessions-stable-tie] 同一更新时间稳定切页

- **WHEN** 多个会话具有相同 `updated_at`
- **THEN** 以 `session_id` 降序作为兜底顺序，下一页游标不重复或跳过这些会话

### Requirement: 移动端同工作区 Git 状态同步

移动端收到任一权威会话快照的 Git 字段后 MUST 将同一 `projectPath` 的所有本地会话写为相同的 `gitStatus` 与 `gitBranch`，不需要额外请求；快照省略 Git 字段时 MUST 清除该工作区所有本地会话的旧值。不同 `projectPath` 的 worktree 会话 MUST NOT 相互影响，目录字段与同步游标 MUST 保持不变。本地缓存中同一工作区出现不一致的旧 Git 字段时，客户端 MUST 向 Daemon 取一次权威会话结果并写回整组；一致时 MUST NOT 为此发请求。

#### Scenario: [mobile-remote-access/workspace-git-propagate] 目录只变更一个会话

- **WHEN** 同 `projectPath` 的两个会话中只有一个出现在增量目录变更里并带回新的 Git 状态
- **THEN** 客户端把新状态写入该工作区的两个本地会话，两个列表项显示一致

#### Scenario: [mobile-remote-access/workspace-git-clear] 状态消失

- **WHEN** 工作区变更快照不再携带 Git 状态
- **THEN** 同一 `projectPath` 的其他本地会话的旧状态也被清除

#### Scenario: [mobile-remote-access/workspace-git-conflict] 旧缓存状态冲突

- **WHEN** 启动时本地缓存的同一 `projectPath` 会话带有互相矛盾的 Git 状态
- **THEN** 客户端只取其中一个会话的权威结果并写回整组，随后两个列表项一致

### Requirement: 移动中继会话快照返回真实最新事件游标

移动中继的 `list_sessions`、`list_project_sessions`、`get_session` 与 `list_session_changes` 返回的每个 `MobileSession.lastSeq` MUST 等于该会话事件的最大 `seq`（空会话为 0），并与该会话 `list_session_events` 返回的 `lastSeq` 一致。Daemon 批量汇总会话游标与项目计数时 MUST 用与会话/项目调用方一致的字符串 ID 键映射 SQLite 的整数列，MUST NOT 因驱动返回 number 而丢失命中。手机端 MUST 以该 `lastSeq` 判断本地缓存是否有向前缺口或数据回退。

#### Scenario: [mobile-remote-access/session-last-seq] 会话快照携带真实最新游标

- **WHEN** 会话产生 durable 事件后，手机请求 `get_session`、`list_sessions`、`list_session_changes` 或 `list_project_sessions`
- **THEN** 返回的 `MobileSession.lastSeq` 等于 `list_session_events` 返回的最新游标且大于 0；手机端不会把陈旧缓存误判为数据回退并从 0 逐页加载

### Requirement: 中继帧载荷压缩

Daemon 与手机之间的密封数据帧 MUST 在 `Frame` 中声明载荷编码，取值为原始 protobuf 或 Zstandard。发送方 MUST 在 AES-GCM 密封前压缩，接收方 MUST 先认证再按声明解压；压缩 MUST NOT 跨消息维护字典。服务端 MUST 原样转发编码字段、nonce 与密文，MUST NOT 解释或改写编码和业务载荷。编码字段 MUST 与电脑标识一同参与认证，改动任一者 MUST 导致解密失败。`NOTICE` 帧不适用载荷编码。

发送方 MUST 只在实际减小载荷时使用压缩；小载荷、无收益内容或发送拥塞时 MUST 发送原始载荷。接收方 MUST 在解压前检查声明的原始大小，并在解压过程中执行输出上限；超限、截断或解压失败 MUST 按无效帧丢弃。压缩是异步的，但同一连接上的消息 MUST 保持提交与到达顺序。

#### Scenario: [mobile-remote-access/relay-compressed-payload] 大载荷端到端压缩

- **WHEN** 手机请求包含大段会话事件的历史页，Daemon 用 zstd 压缩后密封并发送
- **THEN** 手机按帧中的 zstd 编码验密并解压，得到与压缩前完全一致的 protobuf；中继看到的仍只有编码标识、nonce 和密文

#### Scenario: [mobile-remote-access/relay-encoding-authenticated] 编码被改动

- **WHEN** 中继把一帧的编码从 zstd 改为原始 protobuf
- **THEN** 接收方用改动后的编码重建 AAD，AES-GCM 验证失败并丢弃该帧

#### Scenario: [mobile-remote-access/relay-compression-not-worthwhile] 压缩没有收益

- **WHEN** 载荷过小或压缩结果没有明显变小
- **THEN** 发送方把编码写为原始 protobuf 并直接发送未压缩字节，接收方无需解压

#### Scenario: [mobile-remote-access/relay-decompression-bounded] 解压超出上限

- **WHEN** zstd 帧声明或实际解出的字节数超过允许上限，或帧尾被截断
- **THEN** 接收方在分配完整结果前拒绝该帧，不向业务层交付部分数据

#### Scenario: [mobile-remote-access/relay-async-order] 异步压缩保持顺序

- **WHEN** 同一连接连续提交多个大小不同的推送，其中部分需要异步压缩
- **THEN** 对端仍按提交顺序收到全部消息；队列有积压时后续消息不等待压缩而直接发送原始载荷

### Requirement: 移动中继事件分页响应字节预算

移动中继的 `list_session_events` 单页响应 MUST 受 Daemon 的 payload 字节预算（约 2 MiB）约束，避免多条大事件合并为超过中继写超时的超大帧。`after_seq` 分页 MUST 返回从游标起连续且预算内的最早前缀；`before_seq` 分页 MUST 返回紧邻游标、连续且预算内的最新片段，并仍按 `seq` 升序。单条事件自身超过预算时 MUST 单独返回该条以保证游标前进；MUST NOT 因预算跳过中间事件。沿返回页游标继续分页 MUST 能无重复、无遗漏地遍历该会话全部 durable 事件。

#### Scenario: [mobile-remote-access/session-events-page-budget] 单页响应受字节预算约束

- **WHEN** 会话连续事件中包含多条数 MB 的大事件，移动端请求 `list_session_events`
- **THEN** 非超大单条页的 payload 总字节不超过约 2 MiB 预算；反向分页只返回紧邻 `before_seq` 的最新连续片段；超过预算的单条事件单独成页并推进游标

#### Scenario: [mobile-remote-access/session-events-page-budget-cursor] 字节预算分页游标连续

- **WHEN** 移动端按返回页的事件 seq 逐页正向或反向遍历包含超大事件的会话
- **THEN** 各页事件顺序严格递增，合并后完整覆盖该会话全部 durable 事件且无重复、无遗漏

### Requirement: 移动中继快照字节预算与超限帧保护

移动中继的 `turn.snapshot` 推送载荷 MUST 受独立字节预算约束（约 1–2 MiB），只保留最新的连续进行中项；单条进行中项投影后自身超过预算时 MUST 省略该快照并由 durable 游标补齐，MUST NOT 生成超过中继解压上限的帧。Daemon 与手机的中继发送端 MUST 在发送前检查明文载荷大小，明文超过解压上限（16 MiB）的载荷 MUST 被丢弃且不发送，MUST NOT 因此关闭或重启中继连接。

#### Scenario: [mobile-remote-access/live-snapshot-budget] 超长进行中快照受字节预算约束

- **WHEN** 进行中 turn 的 live 项投影后超过快照字节预算
- **THEN** Daemon 发送的快照只包含最新的连续进行中项且编码后帧远低于 16 MiB，服务端中继连接不因该帧断开，剩余内容由 durable 游标补齐

#### Scenario: [mobile-remote-access/relay-oversized-frame-dropped] 超限出站帧被丢弃

- **WHEN** 中继发送端提交明文超过 16 MiB 的载荷
- **THEN** 发送端不发送该帧且不关闭连接，后续较小帧仍可正常发送
