# daemon Specification

## Purpose

定义本地 Daemon 的可观察行为：作为单实例常驻进程在 loopback 上提供 RPC，写入可供本地客户端发现的 endpoint 文件，并对每个请求校验 Bearer 凭据。

## Requirements

### Requirement: Daemon 单实例运行

系统 MUST 在同一 `AGENTGO_HOME` 下最多运行一个 Daemon；重复启动 MUST 复用现有实例，不得产生第二个监听者。`daemon ensure` 需要升级运行中实例时 MUST 先停止旧实例并等待其退出后再启动新实例，任一时刻 MUST NOT 存在两个 Daemon 进程或两个监听端口。

#### Scenario: [daemon/single-instance] 重复启动复用现有 Daemon

- **WHEN** 已有 Daemon 在运行，客户端再次请求启动同版本 Daemon
- **THEN** 系统返回现有 Daemon 的就绪结果，且不会创建第二个监听端口或第二个 Daemon 进程

### Requirement: Daemon 仅通过 loopback 暴露 RPC

Daemon MUST 只在 `127.0.0.1` 或 `::1` 上监听；MUST NOT 在非 loopback 地址上暴露 RPC。

#### Scenario: [daemon/loopback-only] 非 loopback 不暴露

- **WHEN** Daemon 启动并完成监听
- **THEN** 只有本机 loopback 地址可连接，非 loopback 地址无法访问该 Daemon

### Requirement: endpoint 文件暴露端口与 Bearer 凭据

Daemon MUST 在就绪后于 `AGENTGO_HOME` 下写入 endpoint 文件，包含实际 loopback 端口、Bearer 凭据以及自身版本与构建标识 `buildId`；该文件 MUST 仅对当前用户可读写。

#### Scenario: [daemon/endpoint-discovery] 客户端从 endpoint 发现 Daemon

- **WHEN** Daemon 完成启动
- **THEN** endpoint 文件包含可连接的端口、凭据、版本与 `buildId`，客户端使用其中信息可以成功发起 RPC

#### Scenario: [daemon/endpoint-permissions] endpoint 凭据不暴露给其他用户

- **WHEN** Daemon 写入 endpoint 文件
- **THEN** 文件权限限制为当前用户，其他系统用户不可读取其中的 Bearer 凭据

### Requirement: 每个 RPC 必须校验 Bearer 凭据

Daemon MUST 对每个 RPC 请求校验 Bearer 凭据；缺失或不匹配的请求 MUST 被拒绝，且不得返回业务数据。

#### Scenario: [daemon/bearer-required] 缺失或错误凭据被拒绝

- **WHEN** 客户端未携带 Bearer 凭据或携带错误凭据发起 RPC
- **THEN** 系统返回未认证错误，不执行该 RPC，也不返回任何会话或事件数据

### Requirement: 版本握手

Daemon MUST 在连接建立后允许客户端查询 Daemon 版本、构建标识 `buildId` 与协议兼容信息，供 CLI 与客户端判断是否可继续使用以及是否需要升级。

#### Scenario: [daemon/version-handshake] 查询 Daemon 版本

- **WHEN** 客户端携带有效凭据发起版本查询
- **THEN** 系统返回 Daemon 版本、`buildId` 与协议兼容信息，客户端据此判断兼容性与升级需求

### Requirement: 优雅退出

Daemon MUST 在收到停止请求后停止接受新请求、结束或取消进行中的请求、释放单实例锁与 endpoint 文件，然后退出；退出后 MUST 可以再次启动。

#### Scenario: [daemon/graceful-shutdown] 停止后清理并可重启

- **WHEN** 客户端请求停止 Daemon
- **THEN** daemon 退出并释放 endpoint 文件与单实例锁，随后再次启动可以成功就绪

### Requirement: 已注册 Agent 目录可查询

Daemon MUST 提供只读的已注册 Agent 目录查询，返回稳定 Agent 标识、名称、入站协议、能力与切换模式；查询 MUST NOT 暴露凭据或 Agent 原始输出。

#### Scenario: [daemon/list-agents] 查询已注册 Agent

- **WHEN** 已授权的桌面端请求 Agent 目录
- **THEN** Daemon 返回当前注册的 Agent 描述（标识/名称/入站协议/能力/切换模式），不包含令牌或上游 Key

### Requirement: 移动中继身份与配置

Daemon MUST 提供受 Bearer 保护的移动中继身份查询与启停配置。身份查询 MUST 返回稳定的电脑标识、配对密钥（仅限本机认证调用方，用于生成二维码）、用户启用意图与连接状态，MUST NOT 返回账号令牌或服务端凭据；启用时 Daemon MUST 使用自身云会话注册电脑（computer ID、名称），并 MUST 直接使用云会话的 access token 连接中继；MUST NOT 为中继创建独立服务端会话，MUST NOT 持久化中继 refresh token。中继重连或云 access 临近过期时，Daemon MUST 通过云会话获取刷新后的 access。用户启用意图与配对密钥 MUST 持久化，Daemon 重启后 MUST 恢复；Daemon 正常退出 MUST NOT 改变该意图。禁用或登出后 MUST 停止中继连接。云会话失效时 MUST 保持启用意图并标记认证失败，MUST NOT 无休止热重试。

#### Scenario: [daemon/mobile-relay-info] 查询电脑身份

- **WHEN** 已授权客户端请求移动中继身份
- **THEN** Daemon 返回稳定电脑标识、配对密钥、启用意图与连接状态，不包含账号令牌或服务端凭据

#### Scenario: [daemon/mobile-relay-toggle] 启停移动中继

- **WHEN** 已授权客户端启用移动中继后再禁用
- **THEN** Daemon 在启用时用云会话注册电脑并建立服务端中继连接，禁用时关闭连接并拒绝后续手机帧

#### Scenario: [daemon/mobile-relay-persist] 持久化启用意图

- **WHEN** 用户开启手机接入
- **THEN** Daemon 把启用意图写入本机持久化设置；Daemon 正常退出不改变该意图

#### Scenario: [daemon/mobile-relay-restore] 重启恢复中继

- **WHEN** Daemon 重启时持久化意图为开启且云会话有效
- **THEN** Daemon 重新注册电脑并连接中继，无需桌面端重新开启

#### Scenario: [daemon/mobile-relay-close-keeps-intent] 退出不覆盖意图

- **WHEN** Daemon 因退出/重启而关闭运行时
- **THEN** 持久化的启用意图保持不变；Daemon 不持有需要删除的中继凭据

#### Scenario: [daemon/mobile-relay-register] 用云会话注册电脑

- **WHEN** 已登录 Daemon 开启手机接入
- **THEN** 它用云会话调用 `RegisterComputer` 注册电脑（只含电脑标识与名称，不含公钥或配对密钥），并用云 access 连接中继；不创建独立会话、不写入 vault，info 不返回 token

#### Scenario: [daemon/mobile-relay-token-refresh] 重连使用云会话新 access

- **WHEN** Daemon 的 access 临近过期或中继断开重连
- **THEN** 它通过云会话刷新并轮换 refresh token，再用新的云 access 注册电脑并建立连接；启用意图保持不变

#### Scenario: [daemon/mobile-relay-auth-lost] 会话失效降级

- **WHEN** 恢复或重连时云会话已失效
- **THEN** 启用意图保持为开启，Daemon 标记认证失败并停止热重试，等待桌面端重新登录后恢复

#### Scenario: [daemon/mobile-relay-identity-persist] 配对密钥跨重启保持

- **WHEN** Daemon 重启
- **THEN** 电脑标识与配对密钥保持不变，已扫码的手机无需重新扫码即可继续解密中继帧

### Requirement: 云网关与本地会话

Daemon MUST 提供受 Bearer 保护的本地云网关，代表桌面端访问服务端并持有服务端会话。Daemon MUST 在加密凭据库中保存服务端令牌，MUST NOT 通过本地 RPC 向桌面端返回 access/refresh token。网关 MUST 提供登录、轮询登录、登出、会话查询、服务器地址设置与健康检查，并 MUST 代理手机配对与模型目录等桌面所需的服务端功能。未登录时受保护方法 MUST 返回未认证；服务端网络错误 MUST NOT 清除本地会话，只有服务端明确拒绝（未认证/过期）才清除。Daemon MUST 将“运行时服务器地址”与“用户显式保存的服务器地址偏好”作为两个独立状态持久化。服务器地址设置 MUST 通过 `save_preference` 区分显式保存与仅应用运行时：显式保存 MUST 写入偏好；运行时推送 MUST NOT 修改偏好。会话查询 MUST 返回当前运行时地址、是否存在用户偏好与偏好值。运行时地址变化 MUST 清除云会话与手机中继；仅偏好变化 MUST NOT 清除会话。

#### Scenario: [daemon/cloud-session] 登录后保存会话

- **WHEN** Daemon 完成 GitHub Device Flow 授权并把服务端令牌写入加密凭据库
- **THEN** 本地 `GetCloudSession` 返回已登录用户与服务器地址，但不返回 access/refresh token

#### Scenario: [daemon/cloud-login] 经 Daemon 发起登录

- **WHEN** 桌面端请求 Daemon 发起登录并按间隔轮询
- **THEN** Daemon 调用服务端登录接口，展示状态/用户/间隔；授权成功时保存令牌，本地响应不含令牌

#### Scenario: [daemon/cloud-gateway] 代理桌面所需功能

- **WHEN** 已登录桌面端通过 Daemon 请求手机配对或模型目录
- **THEN** Daemon 使用自身云会话调用服务端并返回结果；未登录时返回未认证

#### Scenario: [daemon/cloud-logout] 登出清理

- **WHEN** 桌面端请求登出
- **THEN** Daemon 尽力撤销服务端会话、清除本地令牌与用户、关闭手机中继，并返回未登录状态

#### Scenario: [daemon/cloud-server-url] 更改服务器地址

- **WHEN** 桌面端以 `save_preference=false` 推送与当前不同的合法服务器地址
- **THEN** Daemon 清除云会话与手机中继、持久化新运行时地址并检测 `/healthz`；地址未变化时只重新检测

#### Scenario: [daemon/cloud-server-preference-save] 显式保存服务器地址偏好

- **WHEN** 桌面端以 `save_preference=true` 推送合法服务器地址
- **THEN** Daemon 持久化该地址为用户偏好；地址与当前运行时不同时同时清除云会话与手机中继并切换运行时，地址相同时保持会话并只重新检测

#### Scenario: [daemon/cloud-server-runtime-only] 运行时推送不改偏好

- **WHEN** 已存在用户偏好时桌面端以 `save_preference=false` 推送另一个合法地址
- **THEN** Daemon 切换到新运行时地址且偏好保持不变

#### Scenario: [daemon/cloud-server-preference-absent] 无偏好可区分

- **WHEN** 用户从未显式保存服务器地址
- **THEN** 会话查询返回 `has_server_url_preference=false` 且偏好值为空，同时仍返回当前运行时地址

#### Scenario: [daemon/cloud-server-preference-restart] 偏好跨重启保留

- **WHEN** Daemon 以同一数据库重启，且期间只发生过运行时推送
- **THEN** 用户偏好仍为最近一次显式保存的地址，运行时地址保持最近一次的运行时值

### Requirement: 优雅退出终结活跃 turn

Daemon 优雅退出前 MUST 把每个活跃 turn 以 `canceled` 终结，写入 durable 终态事件与 `session.status.changed(completed)`，然后再关闭 worker。退出 MUST NOT 留下 running/pending 会话。

#### Scenario: [daemon/shutdown-finalizes-turn] 退出前终结活跃 turn

- **WHEN** Daemon 在 turn 运行中收到优雅退出
- **THEN** 该 turn 以 `canceled` 终结并写入 durable 终态事件，会话回到 completed，随后 Daemon 才退出

### Requirement: 启动时收敛中断 turn

Daemon 启动时 MUST 收敛崩溃遗留的 `running`/`pending` 会话：非终态 turn 标记 `failed(daemon_restarted)` 并写 durable 事件；pending permission 解决为 canceled/denied；native context 账本标记 `stale`；会话回到 `completed`。收敛 MUST 幂等，MUST NOT 依赖新增表或 migration。

#### Scenario: [daemon/interrupted-turn-recovered] 重启后会话回到 completed

- **WHEN** Daemon 在 `running`/`pending` 会话遗留的状态上启动
- **THEN** 非终态 turn 变为 `failed(daemon_restarted)`、permission 被解决、native 账本为 stale、会话为 completed，并写入对应 durable 事件；再次启动不产生重复事件

### Requirement: 移动中继配对密钥重置

Daemon MUST 在授权客户端请求时重置电脑级配对密钥：轮换并持久化新密钥、清空设备绑定与订阅，并尽力撤销该电脑的全部配对；撤销失败 MUST NOT 回滚已轮换的密钥。重置 MUST 返回新密钥与撤销结果（成功设备数与是否全部成功）；旧密钥 MUST NOT 解密任何中继帧。

#### Scenario: [daemon/mobile-relay-reset-key] 重置并撤销配对

- **WHEN** 授权客户端请求重置配对密钥
- **THEN** Daemon 轮换并持久化密钥、清空设备绑定与订阅、撤销该电脑全部配对；旧密钥帧被丢弃，新密钥帧可正常处理

#### Scenario: [daemon/mobile-relay-reset-revoke-failure] 撤销失败仍轮换

- **WHEN** 重置时云会话不可用或部分撤销失败
- **THEN** Daemon 保留新密钥并如实返回未全部撤销的结果，旧密钥仍然无法解密

### Requirement: 会话保留策略

Daemon MUST 持久化会话最大保存时间，支持 1 / 3 / 6 / 12 个本地日历月与永久，未配置时 MUST 为永久。Daemon MUST 在启动时、设置变更后与运行期周期删除超过保留期、最后用户消息时间早于截止时间且状态为 completed 或 ended 的会话的数据库记录（会话、事件、turn、用量、权限与原生上下文），MUST NOT 删除磁盘工作目录、附件与 Agent 原生文件；永久 MUST 不清理。设置 MUST 跨 Daemon 重启保留；非法值 MUST 被拒绝。

#### Scenario: [daemon/session-retention-default] 默认永久保留

- **WHEN** 新 Daemon 启动且从未修改会话保留设置
- **THEN** 存储设置返回永久，启动清理不删除任何会话记录

#### Scenario: [daemon/session-retention-scope] 清理范围

- **WHEN** 存在超过保留期且最后用户消息时间早于截止时间的已完成或已结束会话，以及运行中或近期的会话
- **THEN** 仅过期已完成或已结束会话的数据库记录被删除；运行中或待处理（pending）的会话、保留期内会话保留；磁盘工作目录、附件与原生文件保留

#### Scenario: [daemon/session-retention-update] 修改后立即清理并跨重启

- **WHEN** 用户把会话最大保存时间改为 1 个月
- **THEN** Daemon 立即持久化并清理；同一数据库重启后仍返回 1 个月并继续按该值清理

#### Scenario: [daemon/session-retention-forever] 永久保留

- **WHEN** 用户选择永久
- **THEN** 设置变更、启动清理与周期清理都不删除任何会话记录

#### Scenario: [daemon/session-retention-invalid] 拒绝非法值

- **WHEN** 客户端提交 2、负数或未提供会话保留月数
- **THEN** 返回非法参数错误，已保存值与有效设置保持不变

### Requirement: Daemon 实体使用本地数字标识

Daemon 拥有的会话、轮次、用量、权限、项目和迁移记录 MUST 使用本机分配的 64 位整数标识。标识 MUST 在删除后不复用。Agent、供应商、原生会话和客户端幂等键等稳定标识 MUST 保持文本，不得因行标识变化而改变。数字标识只在所属 Daemon 内有效。

#### Scenario: [daemon/numeric-entity-id] 实体创建由数据库分配整数标识

- **WHEN** 客户端创建一条会话或轮次记录
- **THEN** Daemon 返回正整数标识，重复请求使用相同幂等键仍得到同一条记录，删除后不会把该整数分配给新记录

#### Scenario: [daemon/local-id-not-global] 两台电脑可以拥有相同标识

- **WHEN** 两台电脑各自创建第一条会话记录
- **THEN** 两台电脑都可以使用本机的标识 1，而云端操作仍分别指向发起操作的那台电脑

### Requirement: 启动拒绝旧版 SQLite schema

Daemon MUST 在启动时校验本地 SQLite schema 与当前 `schema/0001_init.sql` 一致：必需表、列、事件索引、`session(updated_at, id)` 索引、`session_tombstone` 表以及 `native_context`、`native_transfer`、`native_transcript_cursor` 的必需列与复合主键全部匹配，且 MUST NOT 接受包含已移除列的旧库。校验失败 MUST 拒绝启动，错误 MUST 包含数据库路径与删除重建指引，MUST NOT 自动迁移或继续使用旧库。

#### Scenario: [daemon/stale-schema-rejected] 旧版 native 账本 schema 被拒绝

- **WHEN** Daemon 打开含已移除 `environment_id`/`storage_scope`/`epoch`/`last_transfer_id` 列或旧复合主键的 `state.db`
- **THEN** 启动失败并提示删除本地 Daemon 数据库后重建，不执行迁移、不写入业务数据

#### Scenario: [daemon/session-catalog-schema-rejected] 缺少会话目录 schema 被拒绝

- **WHEN** Daemon 打开缺少 `session_tombstone` 表或 `session(updated_at, id)` 索引的旧库
- **THEN** 启动失败并提示删除本地 Daemon 数据库后重建，不自动补表或继续使用旧库

### Requirement: 会话目录变更游标与删除墓碑

Daemon MUST 为会话创建、更新、删除分配严格递增的目录变更时间，并提供按 `(changed_at, session_id)` 分页的 `list_session_changes`；每项 MUST 为会话快照或删除墓碑。显式删除与保留策略清理 MUST 在同一事务写入删除墓碑；墓碑 MUST 持久化并可通过同一游标读取。

#### Scenario: [daemon/catalog-change-monotonic] 目录变更时间严格递增

- **WHEN** 连续创建、更新或删除多个会话
- **THEN** 每次目录变更的 `changed_at` 严格大于此前所有目录变更，相同毫秒或时钟回拨不会产生重复游标

#### Scenario: [daemon/catalog-delete-tombstone] 显式删除写墓碑

- **WHEN** 用户显式删除一个会话
- **THEN** 会话记录与其事件被删除，同时持久化一条删除墓碑，`list_session_changes` 可按游标返回该删除项

#### Scenario: [daemon/catalog-retention-tombstone] 保留清理写墓碑

- **WHEN** 保留策略清理过期已完成或已结束会话
- **THEN** 每个被清理的会话都写入删除墓碑，客户端增量同步可移除对应缓存

#### Scenario: [daemon/catalog-pagination-ties] 同时间戳分页不丢项

- **WHEN** 多个会话或墓碑具有相同 `changed_at` 且跨分页边界
- **THEN** 以 `(changed_at, session_id)` 复合游标继续读取，所有项恰好返回一次

#### Scenario: [daemon/catalog-project-unlink] 解除项目归属可同步

- **WHEN** 项目被删除但会话资源保留，Daemon 清空会话的项目归属
- **THEN** 该会话的 `updated_at` 被推进，后续 `list_session_changes` 返回新的会话快照

### Requirement: 会话目录 store epoch

Daemon MUST 持久化一个 store epoch，并在本地数据库重建后 MUST 变化；`get_session` 与 `list_session_changes` MUST 返回该 epoch，供客户端判断本地缓存是否失效。

#### Scenario: [daemon/catalog-epoch-stable] 正常重启 epoch 不变

- **WHEN** Daemon 使用同一数据库文件重启
- **THEN** `get_session` 与 `list_session_changes` 返回相同的 store epoch

#### Scenario: [daemon/catalog-epoch-reset] 数据库重建 epoch 变化

- **WHEN** 用户删除 `state.db` 后 Daemon 重新创建数据库
- **THEN** 新的 store epoch 与旧值不同，客户端据此清空该电脑的会话与事件缓存

### Requirement: 移动中继 session 订阅租约

Daemon MUST 按中继连接维护 session 订阅租约；收到 `sync_subscriptions` MUST 以该列表全量替换该连接订阅并刷新租约；最后一次续期超过 60 秒后 MUST 删除该连接订阅并停止推送。Daemon 每次中继连接成功 MUST 广播 `ResubscribeRequired`。

#### Scenario: [daemon/session-lease-refresh] 续期刷新租约

- **WHEN** 手机在租约到期前发送 `sync_subscriptions`
- **THEN** Daemon 刷新该连接全部列出会话的租约，并继续推送变更通知与 live 事件

#### Scenario: [daemon/session-lease-expiry] 过期停止推送

- **WHEN** 手机停止续期超过 60 秒
- **THEN** Daemon 删除该连接的 session 订阅，不再向该连接推送变更通知或 live 事件

#### Scenario: [daemon/session-resubscribe-broadcast] 上线广播重订阅

- **WHEN** Daemon 中继连接成功
- **THEN** 它向所有在线手机广播 `ResubscribeRequired`，使手机立即重发 session 订阅

#### Scenario: [daemon/session-subscription-replace] 全量同步替换订阅

- **WHEN** `sync_subscriptions` 的列表不再包含某会话
- **THEN** Daemon 停止该会话对该连接的 durable 通知、live 事件与 workspace summary 推送

### Requirement: 旧版会话状态数据库拒绝启动

Daemon 启动时 MUST 拒绝仍包含旧会话状态 `idle` 或 `blocked` 的本地数据库，关闭连接并返回可诊断错误，提示删除本地 Daemon 数据库后重建；MUST NOT 自动迁移或把旧状态静默映射为新状态。

#### Scenario: [daemon/legacy-session-status-rejected] 旧状态数据库拒绝启动

- **WHEN** 本地数据库的 session 表存在 status 为 idle 或 blocked 的记录
- **THEN** Daemon 拒绝启动并提示删除本地 Daemon 数据库，数据不被修改

### Requirement: 主机电源状态查询

Daemon MUST 提供只读的主机电源状态查询，返回平台、当前电源来源下的空闲休眠策略（不会自动休眠 / 空闲后休眠及秒数 / 未知）、可检测的休眠阻止、是否使用电池与是否笔记本。macOS MUST 基于 `pmset` 检测；Windows MUST 基于当前电源方案的注册表设置检测；其他平台或检测失败 MUST 返回未知，MUST NOT 伪造结果。查询 MUST NOT 修改系统电源设置、MUST NOT 要求管理员权限，且在无法判断时 MUST 正常返回而不得使调用失败。

#### Scenario: [daemon/power-status-idle] 报告空闲休眠策略

- **WHEN** macOS 当前电源来源的 `sleep` 值大于 0，或 Windows 当前电源方案的交流电空闲休眠值大于 0
- **THEN** 查询返回空闲后休眠策略与对应的空闲秒数

#### Scenario: [daemon/power-status-never] 报告不会自动休眠

- **WHEN** macOS 的 `sleep` 为 0 或 `SleepDisabled` 为 1，或 Windows 的交流电空闲休眠值为 0
- **THEN** 查询返回不会自动休眠策略

#### Scenario: [daemon/power-status-inhibited] 区分系统显示断言与真实阻止

- **WHEN** macOS 仅有 `powerd` 的「显示器亮着」断言
- **THEN** 查询 MUST NOT 报告存在休眠阻止；存在其他进程的 `PreventUserIdleSystemSleep`/`PreventSystemSleep` 断言时 MUST 报告存在阻止

#### Scenario: [daemon/power-status-unknown] 无法检测时返回未知

- **WHEN** 检测命令失败、超时，或平台为 Linux
- **THEN** 查询返回未知，不抛错、不伪造具体策略

#### Scenario: [daemon/power-status-readonly] 检测只读

- **WHEN** Daemon 执行电源状态检测
- **THEN** 只执行只读查询命令，不修改系统电源设置、不请求提权

### Requirement: 会话活跃数量实时订阅

Daemon MUST 允许本机客户端订阅当前处于运行中和等待确认状态的会话数量。订阅建立后 MUST 立即给出当前数量；此后只有在运行中或等待确认数量发生变化时才推送新汇总，不得因改标题等无关会话更新重复推送。同一客户端可同时保持多个订阅，取消订阅或连接断开 MUST 释放对应监听，且不得影响其他订阅者。

#### Scenario: [daemon/session-summary-watch] 订阅即时快照与变化推送

- **WHEN** 客户端建立数量订阅，随后会话进入运行中、等待确认、两者并存或结束，并发生与数量无关的会话更新
- **THEN** 建立时收到当前数量，状态相关变化后立即收到新数量，无关更新不产生推送；多个订阅者各自收到相同汇总，取消后不再接收且其他订阅者不受影响
