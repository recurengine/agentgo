# mobile-workspace Specification

## Purpose

定义移动端的工作区：以纯文字底部导航提供会话、项目、模型、统计与设置入口，Agent 位于设置中；涵盖列表/详情层级、会话、项目/Worktree、Agent、供应商与统计页，以及通过移动中继读取 Daemon 数据的外部行为。

## Requirements

### Requirement: 移动端冷启动恢复

移动端冷启动时，若本地保存了登录凭证，MUST 在读取本地状态后立即按本地选择恢复界面，MUST NOT 先渲染登录页或扫码页等待远端刷新。本地存在当前电脑与当前会话时 MUST 直接进入该会话；本地有当前电脑但没有当前会话时 MUST 进入会话列表；本地没有当前电脑时 MUST 进入电脑选择页。远端电脑列表刷新 MUST 在后台继续，完成后按真实结果修正界面；若后台刷新确认当前电脑配对已失效或已不存在，MUST 清除本地登录态并进入登录页（含扫码登录入口）提示重新扫码连接；网络错误或服务端临时故障 MUST NOT 清除本地登录态。本地没有登录凭证时 MUST 显示登录页。

#### Scenario: [mobile-workspace/cold-start-session] 已登录且本地有当前会话

- **WHEN** 已登录用户冷启动且本地保存了当前电脑与当前会话
- **THEN** 应用读取本地状态后直接显示该会话详情，不显示登录页或扫码页，远端电脑刷新在后台完成

#### Scenario: [mobile-workspace/cold-start-computer] 已登录但本地未选会话

- **WHEN** 已登录用户冷启动且本地有当前电脑但没有当前会话
- **THEN** 应用直接显示会话列表，不显示登录页、扫码页或电脑选择页

#### Scenario: [mobile-workspace/cold-start-no-computer] 已登录但本地无电脑

- **WHEN** 已登录用户冷启动且本地没有当前电脑
- **THEN** 应用直接显示电脑选择页，不显示登录页或扫码页

#### Scenario: [mobile-workspace/cold-start-relink] 当前电脑配对已失效

- **WHEN** 已登录用户冷启动，后台刷新发现当前电脑已不再配对（例如电脑端重新登录后电脑标识变化，或服务端撤销了该手机配对）
- **THEN** 应用清除本地账号令牌、电脑列表与配对密钥，进入登录页（含扫码登录入口）并提示重新扫码连接；网络错误时保留本地登录态

#### Scenario: [mobile-workspace/cold-start-logged-out] 本地无登录凭证

- **WHEN** 本地没有登录凭证的用户冷启动
- **THEN** 应用显示登录页

### Requirement: 移动项目与 Worktree 会话

移动端 MUST 在当前电脑项目列表展示项目，选择项目 MUST 进入项目详情：固定头部 MUST 展示项目名称、路径与会话数量，Git 项目还 MUST 展示当前分支、分支数与 worktree 数量，固定头部 MUST 在项目名右侧提供「发起会话」按钮。Git 项目的标签 MUST 为 会话/分支与 Worktree，非 Git 项目 MUST 只展示 会话。MUST 能在项目分支上创建 worktree 并发起会话；创建成功后打开该会话。项目数据 MUST 来自当前电脑 Daemon。

#### Scenario: [mobile-workspace/projects-list-detail] 项目列表进入详情

- **WHEN** 用户点击项目列表中的某个项目
- **THEN** 打开该项目详情，不自动打开列表中的第一个项目

#### Scenario: [mobile-workspace/projects] 项目详情与标签

- **WHEN** 用户打开 Git 项目详情
- **THEN** 详情显示真实头部与 会话/分支与 Worktree 标签，会话标签只包含该项目会话

#### Scenario: [mobile-workspace/projects-non-git] 非 Git 项目详情

- **WHEN** 用户打开非 Git 项目
- **THEN** 头部不展示当前分支、分支数与 worktree 数量，标签只有 会话

#### Scenario: [mobile-workspace/project-session] 从项目发起会话

- **WHEN** 用户在对话框选择基础分支、新分支/Worktree 名称与 Agent 并确认
- **THEN** 当前电脑 Daemon 创建 worktree 会话，移动端进入会话页并可继续对话

### Requirement: 移动项目页加载与错误状态

移动端打开项目列表或项目详情（会话、分支与 worktree）时，MUST 先读取当前电脑的本地缓存：有缓存时 MUST 立即渲染缓存内容并在 AppBar 显示网络刷新指示，同时向 Daemon 刷新；无缓存时 MUST 在请求返回前显示「加载中…」，MUST NOT 将尚未返回的数据展示为「暂无项目」「暂无会话」「暂无分支」或「暂无 worktree」空态。网络请求成功后 MUST 用 Daemon 数据更新界面并刷新缓存；请求失败 MUST 在对应区域显示可诊断错误，MUST 保留已展示的缓存内容，MUST NOT 显示空态。切换项目 MUST 先清空上一项目的详情数据再加载，MUST NOT 在新项目头部下展示上一项目的会话、分支或 worktree。请求成功且数据为空时 MUST 继续显示对应空态。

#### Scenario: [mobile-workspace/projects-loading] 项目列表返回前显示加载中

- **WHEN** 用户打开项目列表、本地无缓存且列表请求尚未返回
- **THEN** 列表区显示「加载中…」，不显示「暂无项目」

#### Scenario: [mobile-workspace/project-detail-loading] 项目详情加载与切换

- **WHEN** 项目详情本地无缓存且请求尚未返回，或用户切换到另一个项目
- **THEN** 详情区显示「加载中…」，不显示会话/分支/worktree 空态，也不显示上一项目的详情

#### Scenario: [mobile-workspace/projects-cache-first] 项目列表缓存先行

- **WHEN** 用户打开已有本地缓存的项目列表
- **THEN** 立即展示缓存项目，网络刷新期间在 AppBar 显示进行中指示；刷新失败时保留缓存并显示错误

#### Scenario: [mobile-workspace/project-detail-cache-first] 项目详情缓存先行

- **WHEN** 用户打开已有本地缓存的项目详情
- **THEN** 立即展示缓存的项目头部、会话、分支与 worktree，网络刷新期间显示进行中指示；刷新失败时保留缓存并显示错误

#### Scenario: [mobile-workspace/project-load-error] 项目请求失败显示错误

- **WHEN** 项目列表或项目详情请求失败
- **THEN** 对应区域显示可诊断错误，保留已展示的缓存内容，不显示该请求对应的空态

#### Scenario: [mobile-workspace/project-cache-switch-clear] 切换项目不串数据

- **WHEN** 用户从一个项目详情切换到另一个项目
- **THEN** 先清空上一项目的数据再读取新项目缓存与网络数据，不展示上一项目的会话、分支或 worktree

### Requirement: 移动项目发起会话对话框

「发起会话」MUST 打开底部对话框展示发起会话表单，主内容区 MUST NOT 展示内联的发起会话表单。Git 项目对话框字段顺序 MUST 为 Agent、基于分支、同步创建新分支和 Worktree、新分支、Worktree 名称；开关默认打开，打开时新分支与 Worktree 名称 MUST 可见且新分支必填，关闭时二者 MUST 隐藏、基于分支 MUST 不可编辑并显示当前分支。非 Git 项目对话框 MUST 只展示 Agent，MUST NOT 展示分支或 worktree 字段。确认提交 MUST 创建项目会话，成功后 MUST 关闭对话框并打开新会话；取消或关闭对话框 MUST NOT 创建会话。Agent MUST 只展示名称。

#### Scenario: [mobile-workspace/project-session-dialog] 打开发起会话对话框

- **WHEN** 用户在 Git 项目详情点击项目名右侧的「发起会话」
- **THEN** 打开底部对话框，按 Agent、基于分支、同步创建新分支和 Worktree、新分支、Worktree 名称 展示字段，主内容区不出现内联表单

#### Scenario: [mobile-workspace/project-session-dialog-sync] 切换同步创建开关

- **WHEN** 用户关闭或重新打开「同步创建新分支和 Worktree」开关
- **THEN** 关闭时新分支与 Worktree 名称隐藏、基于分支不可编辑并显示当前分支；打开时二者重新显示、基于分支可选

#### Scenario: [mobile-workspace/project-session-dialog-non-git] 非 Git 项目对话框

- **WHEN** 用户在非 Git 项目详情点击「发起会话」
- **THEN** 对话框只展示 Agent，不展示基于分支、同步开关、新分支或 Worktree 名称

#### Scenario: [mobile-workspace/project-session-cancel] 取消发起会话

- **WHEN** 用户取消或关闭发起会话对话框
- **THEN** 移动端不创建会话，停留在当前项目页

### Requirement: 移动会话延续

从项目工作区打开的会话 MUST 复用既有事件游标、权限、中断与断线重连语义；切换电脑或项目 MUST NOT 混入其他电脑/项目的会话数据。

#### Scenario: [mobile-workspace/session-continuity] 项目会话继续

- **WHEN** 用户从项目会话返回或重连
- **THEN** durable transcript、游标与状态来自同一电脑 Daemon，不与其他电脑混合

### Requirement: 移动端主题

移动端 MUST 支持跟随系统、浅色、深色三种主题。用户选择 MUST 持久化并在重启后保留；跟随系统时 MUST 随系统深浅变化实时切换。主界面、登录/配对页与底部导航 MUST 使用同一套主题令牌，状态栏图标 MUST 与当前主题保持足够对比度。

#### Scenario: [mobile-workspace/theme-preference] 主题切换与持久化

- **WHEN** 用户在设置中选择深色主题并重启应用
- **THEN** 应用以深色主题启动，导航、会话与表单颜色一致

#### Scenario: [mobile-workspace/theme-system] 跟随系统主题

- **WHEN** 主题设置为跟随系统且系统在浅色与深色之间切换
- **THEN** 应用无需重启即时更新主题，状态栏图标随主题切换

### Requirement: 移动端双流 transcript

移动端 MUST 通过 `list_session_events` 加载 durable 行与 Daemon 行，并通过 session 订阅（`sync_subscriptions`）接收 durable 变更通知与实时 item/delta；收到 durable 变更通知后 MUST 按游标分页拉取到最新 lastSeq。打开会话时 MUST 先加载最新窗口（无缓存时只加载最新一页），更早历史 MUST 在用户上翻或点击顶部入口时按 `before_seq` 按需加载；历史消息 MUST 只来自 `row_kind='line'` 的解析结果。重连时 MUST 使用进行中 `turn.snapshot` 与 durable 游标补齐，MUST NOT 用会话快照重置或清空工具/thinking；会话快照 MUST NOT 包含消息历史。手机应用 `turn.snapshot` MUST 按 item id 合并进已有 live 项，MUST NOT 替换或清除快照中未出现的已有 live 工具/thinking 项。客户端 MUST NOT 再读取终态事件的 `transcript` 数组或 `text` 正文。

#### Scenario: [mobile-workspace/dual-stream-render] 实时与 durable 渲染

- **WHEN** 移动端打开包含工具/thinking 的会话并继续对话
- **THEN** 历史与实时内容按 transcript 顺序显示，工具/thinking 可展开

#### Scenario: [mobile-workspace/transcript-line-render] 行日志渲染与重连

- **WHEN** 移动端打开已有行日志的会话，或在 turn 中断线后重连
- **THEN** 历史按 `seq` 从 durable 行重建，重连后收到 live `turn.snapshot` 并沿游标补齐，不重复、不丢内容

#### Scenario: [mobile-workspace/transcript-reconnect] 重连不丢内容

- **WHEN** 移动端在 turn 进行中断线后重连
- **THEN** 收到 live `turn.snapshot` 并沿 durable 游标补齐，不丢失已产生的工具/thinking

#### Scenario: [mobile-workspace/transcript-snapshot-merge] 快照合并保留已有 live 项

- **WHEN** 移动端已有 live 工具或 thinking 项，随后收到只包含部分进行中项的重连 `turn.snapshot`
- **THEN** 已有 live 项保留，快照项按 id 合并更新，随后按 durable 游标补齐历史，不丢内容

#### Scenario: [mobile-workspace/change-notice-pull] 变更通知触发拉取

- **WHEN** 移动端收到当前会话的 durable 变更通知
- **THEN** 它按本地游标分页拉取到通知中的 lastSeq，并按序应用 durable 行

#### Scenario: [mobile-workspace/transcript-latest-window] 首屏最新窗口

- **WHEN** 移动端无缓存首次打开长会话
- **THEN** 只加载最新一页 durable 行即可显示最新对话，更早内容在用户上翻后才加载；首屏不从最早消息开始

### Requirement: 移动会话事件隔离

移动端 MUST 只把 `sessionId` 与当前打开会话一致的 durable 与 live 事件应用到 transcript、模式与游标；其他会话的事件 MUST 被忽略，MUST NOT 推进当前会话游标或改变当前模式。

#### Scenario: [mobile-workspace/session-event-isolation] 其他会话事件不串入当前会话

- **WHEN** 当前打开会话 A 时收到会话 B 的 durable 或 live 事件
- **THEN** A 的 transcript、模式与最后应用游标均不变化；随后收到 A 的事件仍正常应用

### Requirement: 会话消息滚动跟随

移动端会话页 MUST 将 transcript 视为可跟随底部的滚动区域：当用户位于距底部阈值内时，新增消息与流式增量 MUST 自动滚动到底部；当用户离开底部后，新内容 MUST NOT 改变当前滚动位置；用户发送消息时 MUST 无条件定位到底部。打开或切换会话时 MUST 定位到最新消息（底部）；内容高度不超过视口时（无论是否还有更早历史、是否正在加载或加载失败），内容 MUST 从顶部开始排布（保留顶部内边距），剩余空白 MUST 位于底部，MUST NOT 以贴底方式在顶部留空；首次呈现 MUST 已经是顶部排布，MUST NOT 先以贴底布局显示再切换为顶部；更早历史状态（如加载中/耗尽/失败，或缓存恢复时尚未确认）变化 MUST NOT 导致已可见内容先贴底再跳回顶部。内容高度增长或键盘/布局导致 viewport 变化本身 MUST NOT 被判定为用户离开底部；只有用户主动滚动改变滚动位置并离开阈值后才清除跟随意图。当消息区域 viewport 高度变化（例如键盘弹出/收起或其他输入区/布局变化）时，若用户处于底部跟随状态，列表 MUST 重新锚定底部，保持最新内容（包括回合“用时”行）可见；该补偿 MUST NOT 清除跟随意图。用户已离开底部时，viewport 变化 MUST NOT 改变滚动 offset。存在更早历史时，用户主动上翻到顶部或用户手势在顶部结束（即使 scroll offset 未变化）MUST 按需加载更早页；连续 scroll 事件 MUST 只在发生真实 offset 位移时触发，打开会话或布局/程序化滚动 MUST NOT 触发。最新窗口不足一屏（列表无法滚动）时 MUST 自动逐页补齐，直到内容可滚动或历史耗尽。前置页未增加可视内容高度（例如事件全部并入已有折叠过程组或移动端展示投影截断后可视内容更短）时 MUST NOT 自动连续请求下一页，避免页面在多次前置更新与顶部加载状态切换中不断跳动；用户再次上翻或在顶部结束手势时才 MAY 请求下一页。加载期间 MUST NOT 并发重复请求，失败后 MUST 停止自动请求。更早历史加载中 MUST 在列表顶部展示非交互的加载状态，加载失败 MUST 展示可诊断错误与重试并停止自动补齐；历史耗尽后 MUST 隐藏顶部状态。会话页 MUST NOT 展示「加载更早消息」按钮。前置更早内容时 MUST 保持当前可视内容与滚动锚点，MUST NOT 因前置跳到底部或跳到新内容；过程组/工具组在前置或追加合并扩展时其分组标识 MUST 保持稳定，展开状态 MUST NOT 因分页前置丢失，虚拟化与非虚拟化列表行为一致。

#### Scenario: [mobile-workspace/auto-scroll-follow] 底部跟随新消息

- **WHEN** 用户停留在 transcript 底部（阈值内）且新消息或流式增量到达
- **THEN** 列表自动滚动到底部，保持最新内容可见

#### Scenario: [mobile-workspace/auto-scroll-hold] 离开底部保持位置

- **WHEN** 用户向上滚动离开底部后新消息到达
- **THEN** 列表保持当前滚动位置，不自动跳到底部

#### Scenario: [mobile-workspace/auto-scroll-send] 发送消息定位底部

- **WHEN** 用户发送一条消息（即使此前已向上离开底部）
- **THEN** 列表自动滚动到底部显示新消息

#### Scenario: [mobile-workspace/auto-scroll-open] 打开会话定位底部

- **WHEN** 用户打开或切换到已有历史的会话
- **THEN** 列表定位到最新消息（底部）

#### Scenario: [mobile-workspace/short-transcript-top-aligned] 短会话顶部对齐

- **WHEN** transcript 内容高度不超过消息区域视口（无论是否还有更早历史，包含从本地缓存先恢复且更早历史尚未确认的情况）
- **THEN** 消息从内容区顶部开始排布，剩余空白留在底部，不在首条消息上方留空；首帧可见时即为顶部排布，更早历史加载中、耗尽、失败或 `hasOlder` 变化都不得先贴底再跳顶部；内容因前置历史增长到超过视口后按长内容规则继续滚动与锚定

#### Scenario: [mobile-workspace/auto-scroll-content-growth] 内容增长不清除跟随

- **WHEN** 用户位于底部，消息使内容高度增长，且布局滚动事件在内容尺寸回调之前到达
- **THEN** 列表仍自动滚动到底部，不因内容增长或布局事件清除跟随意图

#### Scenario: [mobile-workspace/auto-scroll-viewport-anchor] 视口高度变化保持底部

- **WHEN** 用户位于底部跟随状态，消息区域可见高度因键盘弹出/收起或其他输入区/布局变化而改变
- **THEN** 列表重新锚定底部，最新消息与“用时”行不被裁剪；视口变化本身不清除跟随意图；用户已滚离底部时保持原滚动位置

#### Scenario: [mobile-workspace/load-earlier-top-trigger] 上翻到顶触发加载

- **WHEN** 内容高于视口、用户主动滚动到顶部阈值内且存在更早历史
- **THEN** 手机只请求一页更早事件；打开会话或布局变化导致的滚动事件不触发

#### Scenario: [mobile-workspace/load-earlier-gesture-end] 顶部手势结束触发加载

- **WHEN** 内容高于视口、用户手势在顶部结束且存在更早历史
- **THEN** 即使 scroll offset 未变化，也按 `before_seq` 只请求一页更早事件；布局或程序化滚动不触发

#### Scenario: [mobile-workspace/load-earlier-no-auto-continuation] 前置无可视增量不自动续拉

- **WHEN** 内容高于视口，用户上翻加载的一页全部并入已有折叠过程组导致内容高度未增长且用户仍在顶部
- **THEN** 本次只加载这一页并停止自动请求，不连续前置下一页导致页面跳动；已加载游标与 `hasOlder` 保留，用户再次上翻或顶部手势结束时再请求下一页；失败时展示可诊断错误与重试，不并发重复请求

#### Scenario: [mobile-workspace/load-earlier-affordance] 顶部加载入口

- **WHEN** 存在更早历史且最新窗口不足一屏，列表无法通过滚动触发加载
- **THEN** 手机自动逐页请求更早事件直到内容可滚动或历史耗尽；顶部只显示加载状态，不显示「加载更早消息」按钮；加载期间不并发重复请求；失败后停止自动请求并展示错误与重试

#### Scenario: [mobile-workspace/auto-scroll-prepend-anchor] 前置历史保持可视位置

- **WHEN** 更早历史被前置到 transcript
- **THEN** 当前可见内容与滚动锚点保持稳定，不跳到底部、不跳到新内容；底部跟随意图不被清除

#### Scenario: [mobile-workspace/process-group-stable-key] 前置合并保持分组标识

- **WHEN** 前置或追加更早事件使已有过程组或工具组扩展
- **THEN** 该分组标识与列表 key 保持稳定，展开状态保留；无法匹配的新分组使用新且不重复的标识

### Requirement: 回到底部按钮

移动端会话页在用户上翻离开底部阈值后 MUST 在聊天区域底部、输入框上方居中展示悬浮的「回到底部」按钮；点击 MUST 立即定位到最新消息并隐藏按钮。用户滚回底部阈值内、发送消息、打开或切换会话时 MUST 隐藏按钮。按钮 MUST NOT 遮挡输入框，MUST NOT 阻止列表滚动或改变历史自动加载行为。

#### Scenario: [mobile-workspace/scroll-to-bottom-button] 上翻显示回到底部按钮

- **WHEN** 用户上翻离开底部阈值
- **THEN** 输入框上方居中显示悬浮的「回到底部」按钮；点击后立即回到最新消息并隐藏；滚回底部后按钮同样隐藏

### Requirement: 工作指示位于用户消息之后

移动端会话页在 turn 为 running 且当前 turn 的用户消息尚未出现时 MUST NOT 显示运行状态行；当前 turn 的用户消息出现后 MUST 显示运行状态行。运行状态行 MUST 固定在输入区上方且 MUST NOT 位于 transcript 滚动区内；进行中工具的活动块位于对话流中该用户消息之后。该规则 MUST 同时适用于 durable 用户行、accepted 用户行与本地乐观用户消息。

#### Scenario: [mobile-workspace/running-after-user] 先用户消息后工作指示

- **WHEN** 远端 turn 的 running 状态或 live 增量先到，当前 turn 还没有用户消息
- **THEN** 页面不显示运行状态行；durable 用户行到达后，运行状态行出现在输入区上方

### Requirement: 移动端工具/思考/Raw 展示

移动端 MUST 在助手回复内按 transcript 顺序显示用户右对齐气泡、以 `⏺` 起始的助手消息、工具调用/结果与 thinking；工具 MUST 以 `⏺ ToolName(summary)` 摘要行和下一行 `⎿` 结果预览显示；thinking MUST 以 `✻ 思考` 折叠块显示；TodoWrite MUST 以结构化待办清单块呈现，MUST NOT 显示为文件写入工具；签名、密文与完整原始数据 MUST 在可展开 Raw/签名/加密区展示；工具结果 MUST 显示输出、退出码、diff 与 MCP 结果，长内容默认折叠、展开后完整不截断，超大 diff 与用户长消息截断 MUST 按对应 Requirement 处理。

#### Scenario: [mobile-workspace/transcript-cli-render] CLI 结构与展开

- **WHEN** 移动端显示包含用户消息、助手文本、工具与 thinking 的会话
- **THEN** 用户消息右对齐，助手/工具显示 `⏺`/`⎿`，工具与 thinking 可展开并显示完整输入/输出/退出码/diff/MCP/Raw

#### Scenario: [mobile-workspace/transcript-raw] Raw 区可展开

- **WHEN** 用户点击工具/thinking 块
- **THEN** 展开原始输入/输出、签名/密文与 Raw 数据

### Requirement: 移动端工具结果预览

移动端 MUST 将工具结果默认显示为预览：通用文本 MUST 显示前 3 个视觉行（按估算列宽 40、CJK/全角/emoji 双列；字符上限约 3×40×4），Write MUST 显示写入内容前 10 个视觉行，本地 Grep/Glob MUST 只显示计数摘要，Read/Task MUST 显示一行摘要，文件变更 MUST 显示摘要与前 3 行 diff，错误结果 MUST 显示前 10 个视觉行；超出部分 MUST 显示 `… +N 行` 或展开入口。展开后 MUST 完整显示输入、输出、退出码、diff、MCP 结果与 Raw，MUST NOT 截断；估算折行超过 4000 行的 diff MUST 先只显示统计与隐藏提示，用户显式选择后才完整渲染。没有结果数据时 MUST NOT 伪造结果或计数。

#### Scenario: [mobile-workspace/tool-result-preview] 预览与完整展开

- **WHEN** 工具结果包含 5 行文本且用户未展开
- **THEN** 显示前 3 行与 `… +2 行`；展开后显示全部 5 行及输入/退出码/Raw

#### Scenario: [mobile-workspace/tool-diff] 真实 diff 与增删计数

- **WHEN** 文件变更工具返回真实 diff
- **THEN** 摘要行显示 `+N −M`，预览显示 diff 行；没有 diff 数据时不显示伪造计数

#### Scenario: [mobile-workspace/write-preview] Write 显示写入内容前 10 行

- **WHEN** Write 工具调用携带写入内容且用户未展开
- **THEN** 预览显示写入内容的前 10 个视觉行与 `… +N 行`；没有写入内容时不伪造预览

#### Scenario: [mobile-workspace/search-count-only] 本地搜索只显示计数

- **WHEN** 本地 Grep/Glob 工具返回匹配结果且用户未展开
- **THEN** 只显示匹配计数摘要，不显示匹配文本预览；展开后仍可查看完整结果

#### Scenario: [mobile-workspace/error-preview] 错误输出预览

- **WHEN** 工具结果标记为错误且文本超过 10 个视觉行
- **THEN** 预览显示前 10 个视觉行与隐藏行计数；展开后显示完整错误

#### Scenario: [mobile-workspace/large-diff-gate] 超大 diff 先显示统计

- **WHEN** 工具结果为 diff 且按 60 列估算折行后超过 4000 行
- **THEN** 折叠区只显示增删统计；展开区显示隐藏行提示与「仍要显示全部」，用户点击后才渲染完整 diff 行

### Requirement: 移动端助手 Markdown

移动端 MUST 将助手文本按 Markdown 渲染标题、段落、列表、粗斜体、行内代码、代码块与链接；表格可降级为等宽文本。MUST NOT 执行原始 HTML；链接 MUST 仅对 http、https、mailto 协议可点击。

#### Scenario: [mobile-workspace/assistant-markdown] Markdown 与安全边界

- **WHEN** 助手文本包含 Markdown、原始 HTML 标签或 `javascript:` 链接
- **THEN** Markdown 正常渲染，原始 HTML 作为文本显示，危险链接不可点击

### Requirement: 移动端本地服务链接

移动端聊天与 Markdown 预览中的 http(s) 链接若指向回环地址（`localhost`、`127.x`、`::1`、`0.0.0.0` 等），MUST NOT 直接交给手机内嵌浏览器；MUST 提供「在电脑上打开」「复制链接」与取消操作。「在电脑上打开」MUST 经 relay 请求电脑用默认浏览器打开该地址；relay 方法 MUST 仅接受 http(s) 且 host 为本机或私有网段的地址，MUST NOT 打开任意外部 URL。电脑不在线、请求失败或地址被拒绝时 MUST 显示可读提示，MUST NOT 影响聊天状态。

#### Scenario: [mobile-workspace/local-service-link-actions] 本地服务链接操作

- **WHEN** 用户点击聊天中的 `http://127.0.0.1:<port>` 等服务链接
- **THEN** 手机显示「在电脑上打开 / 复制链接 / 取消」，不打开手机 WebView

#### Scenario: [mobile-workspace/open-url-on-computer] 在电脑浏览器打开

- **WHEN** 用户选择「在电脑上打开」
- **THEN** 手机经 relay 请求电脑用默认浏览器打开该地址；请求参数为原始 URL

#### Scenario: [mobile-workspace/open-url-on-computer-failure] 打开失败提示

- **WHEN** 电脑不在线、地址不是本机/私有网段或打开失败
- **THEN** 手机显示可读失败提示，聊天与输入状态保持不变

### Requirement: 移动端会话内视图返回层级

移动端会话内处于「变更」或「文件」视图时，AppBar 返回、手势返回与 Android 系统返回 MUST 先回到聊天视图，MUST NOT 直接退出会话。返回 MUST 按「文件/变更预览 → 视图菜单 → 变更/文件视图 → 退出会话」逐级执行；仅聊天视图中的返回才退出会话。

#### Scenario: [mobile-workspace/session-tab-back] AppBar 返回回到聊天

- **WHEN** 用户在会话的「文件」或「变更」视图点击 AppBar 返回
- **THEN** 手机切回聊天视图，不退出会话

#### Scenario: [mobile-workspace/session-tab-gesture-back] 手势与系统返回逐级回退

- **WHEN** 用户在文件预览、视图菜单或非聊天视图中使用手势或 Android 系统返回
- **THEN** 依次关闭预览、关闭菜单、切回聊天，最后才退出会话

### Requirement: 移动端聊天目录链接定位

移动端聊天中的本地文件链接指向工作区内目录时 MUST 切换到「文件」视图并展开、聚焦该目录，MUST NOT 把目录当作文件预览。目录仍进入文件预览时 MUST 显示目录专用说明与「打开文件页」入口，MUST NOT 显示通用未知错误文案。

#### Scenario: [mobile-workspace/chat-directory-link-reveal] 目录链接定位到文件视图

- **WHEN** 用户点击聊天中指向工作区内目录的本地文件链接
- **THEN** 手机切换到「文件」视图，展开该目录及其祖先并高亮目录行，不打开文件预览

#### Scenario: [mobile-workspace/chat-directory-preview-fallback] 目录预览兜底

- **WHEN** 目录路径仍进入文件预览并返回目录错误
- **THEN** 预览区显示「这是目录」说明与「打开文件页」入口，不显示 Something went wrong 等通用错误

### Requirement: 移动端聊天工作区图片

移动端助手消息中的 Markdown 工作区图片 MUST 经现有加密文件存储中转与本地预览缓存自动加载并内嵌渲染，MUST NOT 把完整大图经 relay 回传。`file://` 与绝对路径 MUST 先使用当前会话 `projectPath` 转换为工作区相对路径；相对路径与以 `/` 开头的路径 MUST 以工作区根解析。仅支持 PNG/JPEG/GIF/WebP/BMP，单图上限 MUST 为 20 MiB。原图超过 1 MiB 且为 JPEG/PNG/WebP 时 MUST 在后台生成宽度不超过 1080 的缩略图并在消息内优先展示；原图与缩略图 MUST 在本地预览缓存中建立映射，缓存淘汰 MUST 同时清理缩略图。点击聊天内图片 MUST 打开覆盖应用的全屏查看器展示原图，查看器 MUST 支持缩放与关闭。远程 http(s)、协议相对、`data:`、工作区外路径、`.git`/`.agentgo` 路径、不支持格式（含 SVG）、超限或传输失败 MUST 回退为替代文本，MUST NOT 发起外部网络请求，MUST NOT 影响其余 Markdown 内容。已解析到工作区内但加载失败的图片，其替代文本 MUST 可点击并打开文件预览。

#### Scenario: [mobile-workspace/chat-markdown-image] 聊天图片自动加载与缩略图

- **WHEN** 助手消息包含工作区图片且本地没有缓存
- **THEN** 手机自动经 relay 读取元数据并下载原图到本地预览缓存；大图在后台压缩为缩略图并在消息内展示，原图与缩略图的映射写入本地缓存
- **WHEN** 用户点击已展示的聊天图片
- **THEN** 手机打开全屏查看器展示原图，支持缩放与关闭

#### Scenario: [mobile-workspace/chat-markdown-image-fallback] 不可渲染图片回退

- **WHEN** 助手消息中的图片为远程 http(s)、协议相对、`data:`、工作区外路径、`.git`/`.agentgo`、SVG、超过 20 MiB 或传输失败
- **THEN** 只显示替代文本，不请求外部 URL、不影响其余消息渲染
- **WHEN** 图片位于工作区内但加载失败，用户点击替代文本
- **THEN** 打开该文件的既有预览

### Requirement: 移动端内嵌浏览器

手机端 MUST 将助手 Markdown 与文件 Markdown 预览中可点击的 `http/https` 链接在应用内嵌浏览器页面打开，MUST NOT 默认跳转系统浏览器。内嵌页面 MUST 覆盖应用内容并显示独立 AppBar，包含返回入口、页面标题（无标题时回退为站点主机名）、站点主机名与加载指示。内嵌页面 MUST 提供「在系统浏览器中打开」操作，使用当前页面 URL 调起系统浏览器，且 MUST 保持内嵌页面打开。`mailto:` MUST 继续交给系统邮件应用，MUST NOT 在内嵌浏览器加载。WebView MUST 只加载 `http/https`；其他协议 MUST NOT 在 WebView 内加载，可由系统处理时交给系统，否则忽略。关闭内嵌页面 MUST 回到触发页面，触发页面 MUST 保持挂载，会话滚动位置、输入草稿与文件预览模式 MUST NOT 丢失。顶部返回入口与 Android 系统返回键 MUST 在网页有历史时先回退网页历史，无历史时关闭内嵌页面。

#### Scenario: [mobile-workspace/link-open-in-app] 点击链接打开内嵌浏览器

- **WHEN** 助手消息或文件 Markdown 预览包含 `http/https` 链接，用户点击该链接
- **THEN** 手机在应用内嵌浏览器打开该 URL，不离开应用

#### Scenario: [mobile-workspace/browser-history-back] 返回先回退网页历史

- **WHEN** 内嵌浏览器中的网页存在可回退历史，用户按顶部返回或 Android 返回键
- **THEN** 内嵌浏览器回退一个网页历史条目，页面保持打开
- **WHEN** 网页没有可回退历史
- **THEN** 内嵌浏览器关闭并回到触发页面，触发页面状态保持

#### Scenario: [mobile-workspace/browser-system-open] 用系统浏览器打开

- **WHEN** 用户在内嵌浏览器中点击「在系统浏览器中打开」
- **THEN** 手机以当前页面 URL 调起系统浏览器，内嵌页面保持打开

#### Scenario: [mobile-workspace/browser-close-restore] 关闭恢复来源页面

- **WHEN** 用户关闭内嵌浏览器
- **THEN** 回到触发页面的原状态，聊天滚动位置、输入草稿与文件预览模式不丢失

#### Scenario: [mobile-workspace/browser-scheme-boundary] 内嵌浏览器协议边界

- **WHEN** 用户点击 `mailto:` 链接，或网页请求加载非 `http/https` 协议
- **THEN** WebView 不加载该协议，`mailto:` 交给系统邮件应用，其他可交系统的协议交给系统，否则忽略
- **WHEN** 链接使用 `javascript:` 等危险 scheme
- **THEN** 该链接保持不可点击

### Requirement: 移动端回合统计

移动端 MUST 在完成的 turn 末尾显示 `✻` 统计行，包含可用的耗时与 input/output token 总数。任一数据缺失时 MUST 只显示可用部分；两者都缺失时 MUST NOT 显示统计行。

#### Scenario: [mobile-workspace/turn-summary] 完成回合统计

- **WHEN** durable `turn.completed` 带 usage，且该 turn 有 `turn.started` 时间
- **THEN** 会话在回合末尾显示 `✻ 用时 <duration> · <tokens> tokens`

### Requirement: 移动端工具身份保留

移动端在 live `turn.item.*` 更新中 MUST 按 item id 合并；工具结果更新 MUST 保留已存在的 name、kind、input 与 raw，MUST NOT 用占位 `tool`/`other` 覆盖真实工具身份。

#### Scenario: [mobile-workspace/tool-identity] 结果更新不覆盖工具名

- **WHEN** 先收到 `Read` 的 tool_use item，随后收到同 id 的 tool_result live item
- **THEN** 工具摘要行仍显示 `Read` 与原始输入，状态和结果更新

### Requirement: 移动会话标题

移动端 MUST 从 `MobileSession.title` 展示会话名称；`title` 为空时 MUST 回退为“会话 \<id 前 8 位\>”。标题 MUST NOT 依赖会话快照中的消息数组。当前打开的会话收到 durable `session.updated` 时，移动端 MUST 以事件快照中的 `title` 与 `updatedAt` 更新当前会话状态并立即刷新会话页 AppBar 标题，MUST NOT 要求重新打开会话或等待重新拉取会话快照；其他会话、缺少有效 `session.id`/`title` 或 `updatedAt` 更旧的 `session.updated` MUST 被忽略；`get_session` 返回的较旧会话快照 MUST NOT 覆盖已应用的较新标题。

#### Scenario: [mobile-workspace/session-title] 标题与回退

- **WHEN** 底部导航、会话列表或会话头部展示一个会话
- **THEN** 显示 `title`；`title` 为空时显示“会话 \<id 前 8 位\>”

#### Scenario: [mobile-workspace/session-title-live-update] 首条消息生成标题后会话页实时更新

- **WHEN** 当前打开的会话在发出首条消息后由 Daemon 持久化新标题并发出 durable `session.updated`
- **THEN** 会话页 AppBar 标题立即显示新标题，无需返回或重新打开会话

#### Scenario: [mobile-workspace/session-title-update-isolation] 无效或其他会话的更新不影响标题

- **WHEN** 移动端收到其他会话的 `session.updated`、缺少有效 `session.id`/`title` 的载荷或 `updatedAt` 更旧的快照
- **THEN** 当前会话页标题保持不变

### Requirement: 移动会话页 AppBar 布局稳定

移动端会话页打开时，AppBar MUST 固定采用紧凑标题与下方项目名两行布局；会话标题字号、行数与项目行位置 MUST NOT 因会话或项目元数据异步到达而变化或跳动。项目名尚未解析时 MUST 保留固定高度的项目行占位，项目名返回后 MUST 只填充文本。页面网络刷新进行中指示 MUST 水平居中显示在项目名所在行，MUST NOT 覆盖会话标题；指示出现或消失 MUST NOT 改变标题与项目行的位置或高度。`title` 为空时仍 MUST 回退为“会话 \<id 前 8 位\>”。

#### Scenario: [mobile-workspace/session-header-stable] 会话页头部首帧稳定

- **WHEN** 用户打开一个会话，项目名或会话数据晚于首帧返回
- **THEN** AppBar 首帧即为紧凑标题与项目名两行布局，项目行保留占位；元数据返回后标题字号与项目行位置不变，仅填充文本

#### Scenario: [mobile-workspace/session-header-seed] 从入口复用已知头部信息

- **WHEN** 用户从会话列表、项目详情、新建会话或导入会话打开一个已知标题与项目名的会话
- **THEN** 会话页首帧直接显示该标题与已知项目名（项目名未知时保留项目行占位），不先显示大号标题或未命名回退标题后再跳变

### Requirement: 移动端原生上下文不可见且重连一致

移动端 MUST 通过 `list_session_events` 与 session 订阅（`sync_subscriptions`）构建会话视图；收到 durable 变更通知后 MUST 按游标分页拉取。历史消息 MUST 只来自 `row_kind='line'` 的解析结果；MUST 忽略 `context.transfer.*` 与 `session.native.changed` Daemon 行的正文；MUST NOT 显示上下文播种文本或原生 session id。重连 MUST 使用 durable 游标与进行中 turn 快照补齐，MUST NOT 因原生上下文转移重置或清空消息。

#### Scenario: [mobile-workspace/native-context-invisible] 原生播种不可见

- **WHEN** 移动端打开一个刚切换过 Agent 的会话
- **THEN** 消息列表只显示用户与助手对话，不显示播种文本或 native id

#### Scenario: [mobile-workspace/transfer-rows-ignored] 转移 Daemon 行不渲染

- **WHEN** 移动端收到上下文转移 Daemon 行
- **THEN** 它不把该行内容加入消息列表，MUST 保持 durable line 行顺序

#### Scenario: [mobile-workspace/native-context-reconnect] 重连不丢历史

- **WHEN** 移动端在上下文转移期间断线并携带游标重连
- **THEN** 它补齐断线期间的事件，消息列表与 Daemon durable 状态一致，不重复也不丢失

### Requirement: 手机端斜杠命令面板

手机 SessionScreen MUST 在输入内容整体以 `/` 开头且 `/` 后无空白/换行时，在 composer 上方显示当前 Agent 的命令面板。面板 MUST 支持加载中、空列表、不支持、暂不可用与错误状态；点击命令 MUST 把输入替换为 `/name`，仅当参数提示非空时追加一个空格，MUST NOT 自动发送。出现空格、换行、会话/Agent 切换或插入完成时 MUST 关闭。手机中继 MUST 提供 `list_commands` 方法，返回与桌面一致的命令列表状态；命令拉取失败 MUST NOT 阻塞普通消息发送。

#### Scenario: [mobile-workspace/mobile-slash-commands] 手机选择命令

- **WHEN** 用户在手机输入框输入 `/` 并点击 `compact`
- **THEN** 输入框变为 `/compact`（若有参数提示则带一个空格），消息不自动发送

#### Scenario: [mobile-workspace/mobile-slash-states] 手机状态降级

- **WHEN** 命令拉取超时、Agent 不支持或返回空列表
- **THEN** 面板显示对应状态，普通消息仍可发送

### Requirement: 手机端斜杠命令发送限制

会话 running/pending 时手机端 MUST NOT 通过 `start_turn` 或 `steer_turn` 发送任何输入（包括以 `/` 开头的命令），MUST 保留输入。普通文本按「手机端运行中发送消息」显示发送入口；以 `/` 开头的命令 MAY 显示发送入口，但点击 MUST 只显示“本轮结束后才能发送命令”提示，MUST NOT 注入。`startTurn` 失败 MUST 恢复输入并显示可读错误；本轮执行失败（包括 `context_handoff_failed`）MUST 显示可读错误。

#### Scenario: [mobile-workspace/mobile-slash-running] 运行中阻止

- **WHEN** 会话 running 且输入为 `/compact`
- **THEN** 不调用 `start_turn` 或 `steer_turn`，消息不发送、输入保留，显示“本轮结束后才能发送命令”提示

### Requirement: 移动会话页模型与思考强度选择

手机 SessionScreen MUST 用一个模型选择器提供供应商、模型与思考强度：打开底部弹层后按「供应商 → 模型 → 思考强度」纵向三段展示，三段同时可见并预置当前选择路径；模型段只列所选供应商模型，强度段只列所选模型支持的等级（未知时回退低/中/高）。点供应商 MUST 立即选其首个可用模型并同步、保持弹层；点模型 MUST 立即同步并按能力就近钳制强度、保持弹层；点强度 MUST 同步并关闭。不可用模型 MUST 显示并禁用，但当前 Agent 官方供应商中因 Agent CLI 未登录（`agent_not_authenticated`）而不可用的模型 MUST NOT 出现在模型段，包括会话当前选中的该官方模型；某供应商因此没有任何可展示模型时 MUST NOT 出现在供应商段。无模型条目时入口 MUST 仍可打开并允许调整强度；若因未登录隐藏导致无条目，空态 MUST 提示官方模型未登录已隐藏。当前选中模型因未登录被隐藏且存在其他可用模型时，客户端 MUST 自动回退到首个可用模型并同步会话；没有任何可展示模型时发送 MUST 被禁用，发送操作 MUST NOT 调用 `start_turn`，并 MUST 提示未登录原因。ended MUST 禁用入口。运行中同步 MUST 按 Daemon reply 的 `effectiveAt`/`strategy` 立即应用：`live` / `restart` 成功后客户端 MUST NOT 显示“已应用到当前轮”或“已重启当前轮”等切换成功提示；无 active turn MUST NOT 显示切换提示；失败 MUST 回滚到实际 desired 并显示错误，MUST NOT 提示“本轮结束后生效”。

#### Scenario: [mobile-workspace/session-model-tree] 三段级联与点击生效

- **WHEN** 用户打开会话页的模型选择器并依次点击另一个供应商、另一个模型与某个思考强度
- **THEN** 三段同时显示且随点击刷新，供应商与模型点击立即同步并保持弹层，强度点击立即同步并关闭弹层

#### Scenario: [mobile-workspace/session-model-tree-empty] 无模型空态

- **WHEN** 当前 Agent 与已添加供应商都没有模型条目
- **THEN** 供应商段与模型段显示空态，模型选择器仍可打开，思考强度仍可调整

#### Scenario: [mobile-workspace/session-model-tree-unavailable] 无可用模型

- **WHEN** 当前供应商只有因未登录以外的原因不可用的模型
- **THEN** 模型段显示不可用标记且不可选择，模型保持未选择，供应商仍可切换

#### Scenario: [mobile-workspace/session-model-auth-hidden] 未登录官方模型隐藏

- **WHEN** 当前 Agent CLI 未登录，模型列表同时包含官方模型与已添加供应商模型
- **THEN** 供应商段与模型段不包含未登录官方模型（包括会话当前选中的官方模型），没有任何可展示模型的官方供应商不出现，已添加供应商模型仍可选择并同步会话

#### Scenario: [mobile-workspace/session-model-auth-empty] 未登录空态与发送禁用

- **WHEN** 当前 Agent CLI 未登录且没有任何可展示模型
- **THEN** 弹层显示官方模型未登录已隐藏的提示，思考强度仍可调整，发送按钮禁用且发送操作不调用 `start_turn`

#### Scenario: [mobile-workspace/session-model-auth-fallback] 隐藏当前模型后自动回退

- **WHEN** 当前会话模型为未登录官方模型，且存在其他可用模型
- **THEN** 客户端自动回退到首个可用模型、同步会话且只写入一次，触发按钮展示新模型

#### Scenario: [mobile-workspace/model-live-applied] live 模型已应用到当前轮

- **WHEN** 用户在运行中切换模型，Daemon 返回 live 成功
- **THEN** 弹层与触发按钮显示新模型，当前 turn 继续，且不显示切换成功提示

#### Scenario: [mobile-workspace/model-restarted] restart 模型已重启当前轮

- **WHEN** 用户在运行中切换模型，Daemon 返回 restart 成功
- **THEN** 弹层与触发按钮显示新模型，transcript 保留旧轮取消标记与新轮输出，且不显示切换成功提示

#### Scenario: [mobile-workspace/switch-failure] 切换失败回滚

- **WHEN** 模型或模式切换返回错误
- **THEN** 客户端回滚到实际 desired，保留当前事件流并显示可诊断错误

### Requirement: 移动端模型自动调整时间线提示

手机端在模型被自动调整时（切换 Agent 导致回退，或当前模型因未登录被隐藏而自动回退）MUST 在 transcript 中按 durable `session.model.changed` 事件的时间线位置显示「模型已调整为 X」分割线，并随会话历史持久保留，后续 turn 完成后 MUST 仍存在。自动回退请求 MUST 标记 `auto_fallback`；用户手动选择模型与仅调整思考强度 MUST NOT 显示该分割线。

#### Scenario: [mobile-workspace/model-adjusted-transcript-note] 自动调整显示为时间线分割线

- **WHEN** Daemon 发出 `reason = auto_fallback` 的 `session.model.changed`，随后一条回复完成（turn 终态事件）
- **THEN** transcript 在该事件位置显示「模型已调整为 X」分割线，且 turn 完成后仍然保留；自动回退请求携带 `auto_fallback` 标记

### Requirement: 移动端官方模型目录

移动会话页模型选择器 MUST 展示 Daemon 返回的当前 Agent 官方模型中未被未登录规则隐藏的部分；「模型与供应商」管理页 MUST 展示 Daemon 返回的完整官方模型与可用性。发现成功时 MUST NOT 显示 `default` 伪模型，MUST 保持既有单级只读列表与供应商→模型→思考强度三段选择行为。

#### Scenario: [mobile-workspace/session-model-cli-catalog] 展示 CLI 官方目录

- **WHEN** 当前 Agent 的 CLI 目录已就绪且用户打开移动端模型选择器
- **THEN** 会话页模型段展示具体模型、不包含 `default` 与未登录官方模型；「模型与供应商」管理页仍展示完整可用性，与 Daemon 返回一致

### Requirement: 手机命令面板不可用原因

手机命令面板 MUST 按 `state + code` 显示与桌面一致的可操作原因，至少覆盖 `probe_requires_turn`（发送一条普通消息后可用）、`commands_not_announced`、`probe_disabled`、`model_unavailable`、`model_retired`、`credential_missing`、`unauthenticated`（需要登录该 Agent）以及 timeout / worker 不可用；未知 code MUST 使用通用暂不可用文案。可恢复的不可用原因 MUST 提供重试入口，`probe_requires_turn`、`turn_running`、`session_ended`、`probe_disabled` MUST NOT 显示重试。命令拉取失败 MUST NOT 阻塞普通消息发送。

#### Scenario: [mobile-workspace/mobile-slash-reasons] 手机区分原因

- **WHEN** 手机端命令目录返回 `unavailable/probe_requires_turn` 或 `error/unauthenticated`
- **THEN** 面板分别显示“发送一条普通消息后可用”与“请先登录该 Agent”，普通文本发送仍可用

### Requirement: 手机本地命令气泡

手机 transcript MUST 与桌面一致地渲染本地命令用户消息：显示“本地命令”标签与等宽 `/name args`，MUST NOT 出现 XML 信封标签；存在输出时 MUST 提供最多 16 行的默认预览与展开/收起；普通用户消息保持既有右对齐气泡。

#### Scenario: [mobile-workspace/mobile-local-command] 手机命令气泡

- **WHEN** 手机重开会话，transcript 中有一条 `/clear` 本地命令
- **THEN** 气泡显示“本地命令”与 `/clear`，可展开查看非空输出，不出现 XML 标签

### Requirement: 手机端延后移交提示

手机 transcript MUST 与桌面一致，为带 `contextDeferred` 的用户消息（含本地命令气泡）显示弱提示：本轮未携带历史、下一条普通消息补齐。提示 MUST 来自 durable transcript，重开会话后仍可见；out-of-band 或 native 命令轮 MUST NOT 显示。

#### Scenario: [mobile-workspace/mobile-slash-deferred-hint] 手机延后提示

- **WHEN** 手机上切换 Agent 后第一条命令以延后移交执行，随后重开会话
- **THEN** 命令/用户气泡显示同一提示；普通消息不显示

### Requirement: 手机 composer 图片输入

手机 SessionScreen MUST 在 composer 提供 `+` 入口，操作表 MUST 包含相册与拍照。选择后 MUST 在输入框上方显示缩略图条，支持删除、上传进度与失败重试；仅有图片、没有文字时 MUST 允许发送。拍照前及 Android 直接访问相册前 MUST 请求对应权限。iOS 通过系统选择器选图时 MUST NOT 预先要求读取整个图库。选择前 MUST 明示图片确认后即传至配对电脑暂存；权限被拒 MUST 显示可操作提示，MUST NOT 静默失败。HEIC MUST 在上传前转换为 JPEG。单轮 MUST 最多 4 张。

#### Scenario: [mobile-workspace/composer-image-library] 从相册添加图片

- **WHEN** 用户点击 `+` 并选择「相册」，选中一张图片
- **THEN** 图片出现在缩略图条中，文本输入保持不变

#### Scenario: [mobile-workspace/composer-image-camera] 拍照添加图片

- **WHEN** 用户点击 `+` 并选择「拍照」，完成拍照
- **THEN** 照片出现在缩略图条中

#### Scenario: [mobile-workspace/composer-image-permission-denied] 权限被拒有提示

- **WHEN** 用户拒绝相机或相册权限
- **THEN** 客户端显示权限被拒提示与前往设置的引导，不添加图片

#### Scenario: [mobile-workspace/composer-image-heic] HEIC 转 JPEG

- **WHEN** 用户选择 HEIC 图片
- **THEN** 客户端在上传前转换为 JPEG，缩略图与发送内容均为可读图片

#### Scenario: [mobile-workspace/composer-image-remove] 删除待发送图片

- **WHEN** 用户点击缩略图的删除按钮
- **THEN** 该图片从待发送列表移除，其余图片与文本不变

#### Scenario: [mobile-workspace/composer-image-upload-failure] 上传失败可重试

- **WHEN** 图片上传失败
- **THEN** 缩略图显示失败态并提供重试/删除，发送保持禁用直到失败项被处理

#### Scenario: [mobile-workspace/composer-image-only-send] 纯图片发送

- **WHEN** 用户只添加图片、不输入文字并点击发送
- **THEN** turn 正常启动，用户气泡显示图片

#### Scenario: [mobile-workspace/ios-picker] iOS 系统选图
- **WHEN** 手机端打开附件面板，iOS 尚未获得相册读写权限
- **THEN** 用户可看到暂存提示且能直接选图，取消不会上传

### Requirement: 手机图片上传与读取中继方法

移动中继 MUST 提供 `stage_attachment_begin`、`stage_attachment_chunk`、`stage_attachment_commit`、`stage_attachment_abort` 与分块 `read_attachment`。帧 MUST 沿用现有端到端密封，服务端 MUST 只转发密文、MUST NOT 落盘或记录附件内容。方法 MUST 校验会话与附件归属、单件 ≤100 MiB、单轮 ≤4 件、PNG/JPEG/GIF/WebP 图片或会话支持的文档白名单，MUST NOT 接受手机直接传入任意文件路径。

#### Scenario: [mobile-workspace/relay-image-staging] 分块上传图片

- **WHEN** 手机按 `begin/chunk/commit` 上传一张图片
- **THEN** Daemon 生成会话级附件 ID，后续 `start_turn` 可引用该 ID

#### Scenario: [mobile-workspace/relay-image-read] 分块读取图片

- **WHEN** 手机请求读取已提交的附件
- **THEN** 中继按块返回图片字节，客户端可完整还原并展示

#### Scenario: [mobile-workspace/relay-image-rejects-foreign] 拒绝跨会话附件

- **WHEN** 手机读取或提交不属于当前会话的附件
- **THEN** Daemon 拒绝该请求并返回可诊断错误

#### Scenario: [mobile-workspace/relay-image-ciphertext] 服务端只看到密文

- **WHEN** 手机通过 relay 上传图片
- **THEN** 服务端日志与数据库不包含图片字节或明文内容

### Requirement: 手机用户消息图片展示

发送后手机用户气泡 MUST 按 1 张大图 / 2–4 张网格展示图片，点击 MUST 打开全屏查看器；重开会话 MUST 通过中继读取并显示图片，MUST NOT 把附件显示为文本路径。

#### Scenario: [mobile-workspace/mobile-image-grid] 手机图片网格

- **WHEN** 一条用户消息包含 1–4 张图片
- **THEN** 1 张显示为大图，2–4 张显示为网格，顺序与添加顺序一致

#### Scenario: [mobile-workspace/mobile-image-reopen] 重开会话仍显示图片

- **WHEN** 用户关闭并重新打开包含图片消息的会话
- **THEN** 图片从中继读取并恢复显示

#### Scenario: [mobile-workspace/mobile-image-viewer] 点击全屏查看

- **WHEN** 用户点击用户气泡中的图片
- **THEN** 打开全屏查看器，关闭后回到会话

### Requirement: 移动端存储设置

移动端「存储」分组 MUST 经当前电脑中继读取并修改该电脑 Daemon 的用量统计最大保存时间与会话最大保存时间（1 / 3 / 6 / 12 个月或永久，默认永久）。无活动电脑或中继不可用时 MUST 显示不可用提示且 MUST NOT 写入；切换电脑后 MUST 重新读取目标电脑的值。

#### Scenario: [mobile-workspace/settings-storage] 存储分组读写当前电脑保留设置

- **WHEN** 用户打开设置「存储」分组并选择用量统计或会话的最大保存时间
- **THEN** 经当前电脑中继读取并展示该电脑的两项当前值（未配置时为永久）；修改后经中继写入并以 Daemon 返回值更新；失败时保留旧值并提示

#### Scenario: [mobile-workspace/settings-storage-no-computer] 无活动电脑时不可用

- **WHEN** 未选择电脑、中继未连接或电脑不可用时打开设置「存储」分组
- **THEN** 显示不可用提示，不展示可编辑控件，不发起写入请求

#### Scenario: [mobile-workspace/settings-storage-computer-switch] 切换电脑后重新读取

- **WHEN** 活动电脑切换后重新打开设置「存储」分组
- **THEN** 重新向目标电脑读取并展示目标电脑的保留时间，不残留上一台电脑的值

### Requirement: 移动端电脑选择页顶部标题

移动端展示电脑选择页（电脑列表、切换电脑、添加电脑）时，顶部共享 AppBar 标题 MUST 显示「选择电脑」。标题 MUST NOT 沿用当前底部导航入口名、当前会话标题或上一个页面残留的项目标题；电脑选择页 MUST NOT 渲染项目后缀。共享 AppBar 中间 MUST 显示「未连接」，右侧 MUST 提供「设置」入口。

#### Scenario: [mobile-workspace/computers-title] 电脑页标题

- **WHEN** 移动端展示电脑选择页
- **THEN** AppBar 显示「选择电脑」，不显示「会话」「会话 \<id 前 8 位\>」或残留项目标题；中间显示「未连接」，右侧显示「设置」

### Requirement: 移动会话变更行数统计

移动端会话页「变更」面板的文件行 MUST 使用与桌面一致的真实 diff 行数语义：只统计统一 diff 的 hunk 内容行，MUST NOT 统计 `diff --git`、`---`、`+++`、`@@` 等头行。未跟踪文件 MUST 显示真实新增行数；为 0 的一侧 MUST 省略，MUST NOT 显示伪造的 `+0`/`-0`。行数 MUST 由 Daemon 随变更列表元数据返回，客户端 MUST NOT 为计算行数而预先拉取全部 diff。打开某个变更文件的预览页面时 MUST 按需读取该文件 diff，预览页面展示期间 MUST 显示加载状态；读取失败 MUST 在该预览页面内展示可重试错误，MUST NOT 影响列表计数与聊天。预览页面中的 diff MUST 只展示内容行，MUST NOT 展示 diff 头行。

大体积 diff MUST 通过文件存储中转完整内容；客户端 MUST 先查本地预览缓存，命中时 MUST NOT 再次请求 relay diff 或文件存储下载。中转或缓存失败 MUST 在预览页面内保留可重试错误，列表计数与聊天保持可用。

#### Scenario: [mobile-workspace/changes-line-counts] 未跟踪文件显示真实行数

- **WHEN** 手机打开包含未跟踪新文件或已修改文件的会话并查看「变更」
- **THEN** 文件行显示真实的新增/删除行数，未跟踪文件不显示 `+0`，预览页面中的 diff 不显示 `@@`/`diff --git` 头行

#### Scenario: [mobile-workspace/changes-diff-lazy] 展开文件才读取 diff

- **WHEN** 用户打开一个变更文件的预览页面
- **THEN** 客户端才请求该文件 diff 并在预览页面内展示；关闭后再次打开同一文件使用缓存，不重复请求

#### Scenario: [mobile-workspace/changes-diff-error] 变更 diff 失败可重试

- **WHEN** 某个变更文件的 diff 读取失败
- **THEN** 该文件预览页面内显示错误与重试入口，变更数量、行数合计与聊天保持可用

#### Scenario: [mobile-workspace/changes-diff-large-transfer] 大 diff 走文件存储

- **WHEN** 用户打开一个 diff 超过内联上限的变更文件
- **THEN** 客户端通过文件存储传输完整 diff（COS 直连下载，local 经服务端分块）并在预览页面显示传输状态与内容；行数仍来自变更列表元数据

#### Scenario: [mobile-workspace/changes-diff-cache-hit] 大 diff 缓存命中

- **WHEN** 用户再次打开同一变更文件且 revision 未变化
- **THEN** 客户端直接使用本地预览缓存，不请求 relay diff，也不调用文件存储下载

### Requirement: 移动端关于分组构建信息

移动端设置 → 关于 MUST 展示应用版本、构建时 Git 提交（分支与短提交号；存在未提交修改时 MUST 标记）与构建时间。发布构建 MUST 展示构建时注入的值；开发/测试运行且未注入时 MUST 显示「开发环境」，MUST NOT 伪造 Git 提交或构建时间。

#### Scenario: [mobile-workspace/settings-about-build-info] 关于页构建信息

- **WHEN** 用户打开设置 → 关于
- **THEN** 显示版本、Git 版本与构建时间；发布构建显示注入值，开发运行显示「开发环境」

### Requirement: 移动会话页视图下拉与数量

移动端会话页 MUST 在 AppBar 右侧提供「会话 / 变更 / 文件」下拉视图选择器，MUST NOT 为视图切换占用标题栏之外的常驻行。选择器 MUST 显示当前视图名称与下拉指示；展开后 MUST 列出三个视图，选中项 MUST 有明确标识。选择「变更」或「文件」后 MUST 更新选择器名称并显示对应内容；「变更」「文件」视图 MUST 能通过同一下拉返回「会话」。点击菜单外部 MUST 关闭菜单且不改变当前视图。聊天视图 MUST 默认展示，其输入区 MUST 可用。

移动端会话页在打开会话后 MUST 通过 Daemon 推送的工作区摘要展示「变更」的真实数量，MUST NOT 为此拉取变更列表。「变更」列表 MUST 在首次打开「变更」视图时读取；视图打开期间摘要 revision 变化时 MUST 刷新该列表。「文件」列表 MUST 在首次打开「文件」视图时只读取根目录，MUST NOT 在未打开过该视图时伪造或固定显示数量；子目录内容 MUST 仅在用户展开该目录时读取。「文件」数量 MUST 为当前已加载目录中的文件条目数；已加载后事件推进 MAY 保持上次数量，直到下次打开或刷新。事件推进 MUST 只更新工作区摘要，MUST NOT 触发变更或文件目录读取。切换会话 MUST 先清空上一会话的摘要、列表、数量、已加载目录与缓存，再按新会话重载。两份读取的错误 MUST 相互独立，并仅在对应视图的内容区展示，MUST NOT 阻塞聊天。

#### Scenario: [mobile-workspace/view-counts-eager] 未选中视图也显示真实数量

- **WHEN** 用户打开一个存在变更的会话并停留在「会话」视图
- **THEN** 下拉菜单的「变更」项立即显示真实变更数且未发起变更列表请求；「文件」项在首次打开文件视图前不显示伪造数量

#### Scenario: [mobile-workspace/files-count-lazy] 文件数量打开视图后显示

- **WHEN** 用户首次打开「文件」视图
- **THEN** 客户端读取根目录并显示已加载文件条目数；未打开过该视图前不显示伪造数量，未展开的子目录不被读取

#### Scenario: [mobile-workspace/changes-list-lazy] 打开变更视图才读取列表

- **WHEN** 用户打开会话后未切换视图
- **THEN** 客户端不请求变更列表；首次切换到「变更」时才请求元数据列表并展示

#### Scenario: [mobile-workspace/changes-list-refresh-on-revision] 摘要 revision 变化刷新当前视图

- **WHEN** 用户停留在「变更」视图且收到新的工作区摘要 revision
- **THEN** 客户端只刷新变更列表一次，计数可先更新；过期响应不覆盖新结果

#### Scenario: [mobile-workspace/session-view-selector] 标题栏下拉切换视图

- **WHEN** 用户打开会话（默认「会话」视图）并点击 AppBar 右侧视图选择器
- **THEN** 展开包含「会话」「变更」「文件」的菜单；选择「变更」后选择器显示「变更」、内容区显示变更列表；再次打开选择器选择「会话」返回聊天，输入区可继续发送

#### Scenario: [mobile-workspace/session-view-menu-dismiss] 点击外部关闭菜单

- **WHEN** 用户展开视图下拉菜单后点击菜单外部
- **THEN** 菜单关闭，当前视图与内容保持不变

### Requirement: 移动会话页变更与文件标题

移动端会话页「变更」视图标题 MUST 在同一行展示「变更」与变更总数，MUST NOT 显示「当前工作区的文件改动」副标题；「文件」视图标题 MUST 在同一行展示「文件」与已加载文件条目数，MUST NOT 显示「会话工作区中的文件」副标题。总数 MUST 来自已加载的真实列表或目录条目，MUST NOT 伪造；未加载的目录 MUST NOT 计入文件数量。

#### Scenario: [mobile-workspace/changes-files-title] 标题显示总数且无副标题

- **WHEN** 用户打开存在变更与文件的会话并切换到「变更」或「文件」视图
- **THEN** 「变更」标题后显示变更总数，「文件」标题后显示已加载文件条目数，标题下无描述性副标题

### Requirement: 移动会话变更合计行数

移动端会话页「变更」视图标题 MUST 在变更总数后展示所有变更文件的新增/删除行数合计；为 0 的一侧 MUST 省略，MUST NOT 显示 `+0`/`-0`。合计 MUST 使用与文件行一致的真实 unified diff 行数语义，MUST NOT 统计 `diff --git`、`---`、`+++`、`@@` 等头行。

#### Scenario: [mobile-workspace/changes-line-totals] 标题显示合计增删行数

- **WHEN** 用户打开包含多个变更文件的会话并切换到「变更」视图
- **THEN** 「变更」标题后显示变更总数与合计 `+X`/`-Y`；为 0 的一侧不显示 0；各文件行行数之和与合计一致

### Requirement: 移动中继工作区摘要

Daemon 移动中继 MUST 向已建立 session 订阅的手机推送工作区摘要；摘要 MUST 包含变更文件数与工作区 revision，MAY 包含不可用错误。摘要 MUST 在订阅建立后立即推送一次，并在该会话 durable 事件推进后、revision 变化时推送；revision 未变化 MUST NOT 重复推送。摘要 MUST 以本地 Daemon 为权威，MUST NOT 阻塞会话事件、聊天或列表读取。

#### Scenario: [mobile-workspace/workspace-summary-push] 摘要推送更新变更数

- **WHEN** 手机建立存在变更的会话的 session 订阅
- **THEN** 手机收到包含真实变更文件数与 revision 的摘要；此后 durable 事件推进导致 revision 变化时收到新摘要，revision 未变化时不重复收到

### Requirement: 移动端工作区预览页面

移动端会话页「变更」与「文件」视图 MUST 在点击文件行时打开占据会话内容区的预览页面，MUST NOT 在列表行内展开内容或使用居中对话框；目录展开/折叠仍内联。页面顶部 MUST 使用 AppBar：返回入口、完整相对路径、文件名下方的状态摘要（变更状态与增删行数，或文件大小）、缓存状态，以及可用时的系统打开图标按钮。缓存状态 MUST 只在 AppBar 显示，内容区 MUST NOT 重复显示缓存提示。AppBar 返回或 Android 返回键 MUST 关闭页面并保留列表、数量与目录展开状态；切换会话 MUST 关闭页面。传输、缓存、错误重试、媒体与系统预览语义 MUST 与既有预览一致，并按场景执行。

#### Scenario: [mobile-workspace/preview-page-open] 点击文件行打开预览页面

- **WHEN** 用户点击「变更」或「文件」视图中的一个文件行
- **THEN** 打开占据会话内容区的预览页面，显示完整相对路径、摘要与按需读取的内容；列表行内不展开 diff 或全文

#### Scenario: [mobile-workspace/preview-page-back] 返回关闭预览页面

- **WHEN** 用户点击页面返回入口或 Android 返回键
- **THEN** 预览页面关闭并回到原列表，列表、数量与目录展开状态保持不变

#### Scenario: [mobile-workspace/preview-page-session-reset] 切换会话关闭预览

- **WHEN** 预览页面打开时用户切换到另一个会话
- **THEN** 预览页面关闭，新会话不显示上一会话的预览内容

#### Scenario: [mobile-workspace/preview-page-transfer] 预览页面显示传输状态

- **WHEN** 用户打开一个需要文件存储中转的文件或变更
- **THEN** 预览页面显示传输中或进度状态；失败时显示可重试错误，关闭后列表与计数保持不变

#### Scenario: [mobile-workspace/preview-page-cached] 缓存状态显示在 AppBar

- **WHEN** 预览内容命中本地缓存，或完整中转已完成
- **THEN** AppBar 文件名下方显示「已缓存」，内容区不再重复显示缓存提示

#### Scenario: [mobile-workspace/preview-page-system-open] 系统预览入口

- **WHEN** 用户打开非媒体二进制文件或截断文本，点击 AppBar 上的系统打开图标；已缓存图片或视频也可使用同一入口
- **THEN** 调用系统预览；缓存未就绪时先完成缓存；系统不支持时显示可读错误，不伪造预览成功

#### Scenario: [mobile-workspace/changes-binary-preview] 二进制变更预览

- **WHEN** 用户点开一个图片或视频二进制变更
- **THEN** 客户端以当前工作区文件内容完成中转与本地缓存，并在预览页面内直接展示；非媒体二进制变更在 AppBar 提供系统打开图标，已删除文件显示删除占位且不发起下载

#### Scenario: [mobile-workspace/changes-binary-deleted] 已删除二进制变更占位

- **WHEN** 用户在「变更」视图点开一个状态为删除的二进制文件
- **THEN** 预览页面显示文件已删除的明确占位，MUST NOT 请求 relay 文件内容或发起文件存储下载

### Requirement: 移动端工作区文件预览页面

移动端「文件」视图 MUST 以目录树展示工作区文件：目录在前、文件在后，目录默认折叠且可展开/折叠；文件行 MUST 显示文件名与大小，完整路径由层级表达。点击文件行 MUST 打开该文件预览页面并按需读取、在页面内展示内容；预览页面 MUST 显示加载状态，读取失败 MUST 在页面内提供可重试错误且不影响列表与聊天。文件大小 MUST 以 1024 进制自适应 `B`/`KB`/`MB`/`GB`；小于 1 KB 为整数 `B`，非 `B` 单位小于 10 最多保留 1 位小数。超过内联上限且不超过服务端配置的单文件传输上限时 MUST 经文件存储中转完整内容，并在 AppBar 文件名下方显示已缓存状态；单文件传输上限 MUST 以服务端配置接口返回的值为准，客户端 MUST NOT 内置固定上限。非媒体二进制 MUST 在 AppBar 提供系统打开图标按钮，图片/视频 MUST 在缓存完成后页面内展示，视频 MUST 在缓存就绪后使用应用内播放器。超出服务端上限、解码失败、系统不支持或中转不可用 MUST 显示可读错误与明确截断/占位，MUST NOT 伪造完整内容；超出上限 MUST 显示包含该上限的大小限制错误并 MUST NOT 开始中转，无法取得服务端上限或中转不可用时 MUST 显示文件存储不可用。读取 MUST 仅限当前会话工作区内的普通文件。

#### Scenario: [mobile-workspace/files-tree-grouped] 文件按目录分组

- **WHEN** 用户打开「文件」视图
- **THEN** 只显示顶层目录与根级文件，目录位于文件之前，嵌套文件默认不可见

#### Scenario: [mobile-workspace/files-tree-toggle] 展开与折叠目录

- **WHEN** 用户点击目录行
- **THEN** 子项显示或隐藏，且不触发文件全文读取

#### Scenario: [mobile-workspace/files-tree-session-reset] 切换会话重置展开状态

- **WHEN** 用户在一个会话展开目录后切换到另一个会话
- **THEN** 新会话的目录恢复默认全部折叠，不沿用上一会话的展开状态

#### Scenario: [mobile-workspace/files-content-lazy] 点开文件才读取全文

- **WHEN** 用户打开「文件」视图并点击一个文本文件打开预览页面
- **THEN** 客户端才请求该文件全文并在预览页面内展示；关闭后再次打开同一文件使用缓存，不重复请求

#### Scenario: [mobile-workspace/files-content-error] 文件读取失败可重试

- **WHEN** 某个文件全文读取失败
- **THEN** 该文件预览页面内显示错误与重试入口，文件列表、数量与聊天保持可用

#### Scenario: [mobile-workspace/files-size-format] 文件大小按量级显示

- **WHEN** 「文件」视图展示 3 B、1536 B、123107516 B 与 0 B 的文件
- **THEN** 文件行与预览页面头部依次显示 `3 B`、`1.5 KB`、`117 MB` 与 `0 B`，不出现「1 KB」替代小于 1 KB 的文件

#### Scenario: [mobile-workspace/files-large-transfer] 大文件走文件存储

- **WHEN** 用户打开一个超过内联上限的文本文件
- **THEN** 客户端通过文件存储传输完整内容（COS 直连下载，local 经服务端分块），显示传输状态；完成后展示缓存内容，并在 AppBar 文件名下方显示已缓存状态

#### Scenario: [mobile-workspace/files-content-cache-hit] 文件内容缓存命中

- **WHEN** 用户再次打开同一文件且文件大小与修改时间未变化
- **THEN** 客户端直接使用本地预览缓存，不请求 relay 全文，也不调用文件存储下载

#### Scenario: [mobile-workspace/files-image-in-app-preview] 图片在预览页面内预览

- **WHEN** 用户点开一个 PNG/JPEG/GIF/WebP/BMP 图片文件
- **THEN** 客户端自动完成文件存储中转与本地缓存并直接在预览页面内展示图片；缓存未就绪时显示传输进度，失败时显示可重试错误；再次打开命中缓存时不请求 relay 或文件存储下载

#### Scenario: [mobile-workspace/files-video-in-app-preview] 视频在预览页面内预览

- **WHEN** 用户点开一个 MP4/M4V/MOV 视频文件
- **THEN** 客户端自动完成文件存储中转与本地缓存，在预览页面内使用原生播放器播放；缓存未就绪时显示传输进度，失败时显示可重试错误；再次打开命中缓存时不请求 relay 或文件存储下载

#### Scenario: [mobile-workspace/files-video-transfer-limit] 超限视频降级

- **WHEN** 用户点开一个超过服务端配置传输上限且未缓存的视频文件
- **THEN** 预览页面显示包含服务端上限的明确大小限制错误，MUST NOT 开始中转或伪装播放；不得以截断内容冒充完整视频

#### Scenario: [mobile-workspace/files-transfer-limit-unavailable] 未取得服务端上限时不可中转

- **WHEN** 用户点开一个未缓存的视频文件且中转不可用或 Daemon 未返回服务端上限
- **THEN** 预览页面显示文件存储不可用，MUST NOT 开始中转；不得显示固定的内置上限数值

#### Scenario: [mobile-workspace/files-binary-system-preview] 二进制文件系统预览

- **WHEN** 用户点开 PDF、压缩包等非媒体二进制文件并点击 AppBar 上的系统打开图标
- **THEN** 客户端先确保该文件已缓存，再调用系统预览；系统不支持时显示可读错误

### Requirement: 移动端文件 Markdown 预览

移动端「文件」预览页面 MUST 将 `.md`、`.markdown`（大小写不敏感）文件默认渲染为 Markdown，并在预览页面内提供「预览 / 源码」切换；源码模式 MUST 展示原始 Markdown 文本；关闭后重新打开或切换文件 MUST 默认回到预览。渲染 MUST 遵守移动端助手 Markdown 的安全边界：MUST NOT 执行原始 HTML，链接 MUST 仅对 http、https、mailto 协议可点击。

#### Scenario: [mobile-workspace/files-markdown-preview] Markdown 默认渲染

- **WHEN** 用户点开 `.md` 或 `.markdown` 文件
- **THEN** 预览页面默认按 Markdown 渲染标题、段落、列表、代码块与链接；非 Markdown 文本文件仍为等宽纯文本；重新打开或切换文件后恢复默认预览

#### Scenario: [mobile-workspace/files-markdown-source-toggle] 预览与源码切换

- **WHEN** 用户在 Markdown 预览中点击「源码」
- **THEN** 预览页面展示原始 Markdown 文本；点击「预览」返回渲染视图，且不重新读取文件

### Requirement: 移动端 Markdown 工作区图片

移动端 Markdown 预览中的工作区相对图片 MUST 在预览页面内内嵌渲染：相对路径 MUST 以 Markdown 文件所在目录解析，以 `/` 开头 MUST 视为工作区根；仅支持 PNG/JPEG/GIF/WebP/BMP，单图上限 MUST 为 20 MiB。图片 MUST 经现有加密文件存储中转与本地预览缓存后以本地文件展示，MUST NOT 把完整大图经 relay 回传。远程 http(s)、协议相对、`data:`、工作区外路径、`.git`/`.agentgo` 路径、不支持格式（含 SVG）、超限、传输不可用或失败 MUST 回退为替代文本，MUST NOT 影响其余 Markdown 内容、文件列表、数量或聊天。Markdown 内容超过内联上限时 MUST 渲染已加载部分并保留既有截断提示与 AppBar 已缓存状态。

#### Scenario: [mobile-workspace/files-markdown-image] 工作区图片内嵌

- **WHEN** Markdown 引用 `./img/a.png`、`img/a.png` 或 `/assets/a.png` 等工作区相对图片
- **THEN** 图片经本地缓存后在预览页面内嵌展示；远程、协议相对、`data:`、越界、不支持格式、超限、传输不可用或失败的图片只显示替代文本，且不发起 relay 大图请求、不影响其余内容

### Requirement: 移动端本地预览缓存

移动端 MUST 把访问过的文件内容与 diff 缓存到本地磁盘，并按内容 SHA-256 去重。缓存 MUST 维护作用域索引：文件使用会话、路径与内容标识（大小与修改时间，或内容 SHA-256），diff 使用会话、路径与 revision；作用域未变化且缓存命中时 MUST 直接使用本地内容，MUST NOT 请求 relay 内容或文件存储下载。

缓存默认上限 MUST 为 2 GiB。用户 MUST 可在设置「存储」分组选择 512 MiB、1 GiB、2 GiB 或 5 GiB；选择 MUST 持久化并在应用重启后保留。超过上限 MUST 按最近最少使用淘汰；设置下调 MUST 立即淘汰至新上限，且 MUST NOT 删除正在预览或下载的内容。缓存 MUST 在会话切换后保留；内存中的展开状态与预览状态仍 MUST 按现有会话切换语义清空。

#### Scenario: [mobile-workspace/preview-cache-default] 默认缓存上限

- **WHEN** 用户首次打开设置「存储」分组
- **THEN** 本地缓存上限显示 2 GiB，并提供 512 MiB、1 GiB、2 GiB、5 GiB 选项

#### Scenario: [mobile-workspace/preview-cache-setting] 修改上限并持久化

- **WHEN** 用户把本地缓存上限从 2 GiB 改为 512 MiB 并重启应用
- **THEN** 设置仍为 512 MiB；若当前占用超过 512 MiB，立即按最近最少使用淘汰至上限内

#### Scenario: [mobile-workspace/preview-cache-lru] 超限按 LRU 淘汰

- **WHEN** 写入新内容后缓存总大小超过上限
- **THEN** 客户端淘汰最久未访问且不在预览/下载中的内容，并同步清理其作用域索引

#### Scenario: [mobile-workspace/preview-cache-scope] 作用域变化使缓存失效

- **WHEN** 文件大小、修改时间或内容 SHA-256 变化，或 diff 的 revision 变化
- **THEN** 旧作用域不再命中，客户端重新读取或中转内容；未变化的作用域继续使用缓存

#### Scenario: [mobile-workspace/preview-cache-session-switch] 会话切换保留磁盘缓存

- **WHEN** 用户在会话 A 打开文件后切换到会话 B，再返回会话 A
- **THEN** 内存中的展开与预览状态按既有语义重置，但磁盘缓存保留；再次打开未变化的文件直接命中缓存且不下载

### Requirement: 手机端输入区中断按钮

手机会话页在 running/pending 且（输入框为空/纯空白或当前 Agent 未声明 steering）时 MUST 将 composer 的发送按钮原位替换为中断按钮：位置与尺寸 MUST 与发送按钮一致，MUST 复用发送按钮的强调色，图标 MUST 为停止方块；该按钮 MUST NOT 被空输入、模型不可用或附件上传等发送禁用条件禁用，点击 MUST 只中断当前 turn 且 MUST NOT 调用 `start_turn`。running/pending 且 Agent 声明 steering、输入框存在非空普通文本时 MUST 原位显示发送入口，其行为按「手机端运行中发送消息」。手机会话页 MUST NOT 在 transcript（消息列表）上方另设独立“中断”控件。已完成时 MUST 恢复发送按钮并继续遵循既有发送禁用规则；中断后输入草稿 MUST 保留。

#### Scenario: [mobile-workspace/composer-interrupt] 运行中按钮变为中断

- **WHEN** 会话 running 或 pending 且输入框为空/纯空白或 Agent 未声明 steering
- **THEN** 发送按钮原位变为中断按钮（相同位置与尺寸、强调色、停止方块），消息列表上方不再有独立中断行；点击调用中断且不发送，草稿保留；turn 结束后恢复发送按钮与既有发送门禁

### Requirement: 手机图片能力提示

当前 Agent 或模型未声明 `vision`、或 route 跨协议 gateway 无法保留图片时，只要存在待发送图片，手机端 MUST 显示降级提示但 MUST 允许发送。

#### Scenario: [mobile-workspace/mobile-image-non-vision-hint] 非 vision 模型提示

- **WHEN** 用户为不支持 vision 的 Agent/模型添加图片
- **THEN** 缩略图条下方显示降级提示，发送仍可用

### Requirement: 移动端底部导航

移动端 MUST 以纯文字底部导航提供固定顺序的五个一级入口：会话、项目、模型、统计、设置。每个一级入口 MUST 展示其列表页（统计入口直接展示统计页）；选择列表项 MUST 进入对应二级页面，Agent 列表再进入三级详情。底部导航 MUST 只在一级页面显示，MUST NOT 在二级或三级页面显示。必须登录后才能进入主界面；未选择电脑或未登录时 MUST 显示选择/登录引导，MUST NOT 伪造数据。

#### Scenario: [mobile-workspace/five-nav] 五个底部导航入口

- **WHEN** 已登录用户进入主界面
- **THEN** 底部导航按会话、项目、模型、统计、设置固定顺序显示纯文字入口，当前入口标记为选中

#### Scenario: [mobile-workspace/bottom-nav-tab-switch] 一级页面切换 tab

- **WHEN** 用户在一级页面点击另一个底部导航入口
- **THEN** 主内容区切换到该入口的一级页面；重复点击当前入口不改变页面

#### Scenario: [mobile-workspace/bottom-nav-hidden-detail] 二级页面隐藏底部导航

- **WHEN** 用户从一级页面进入会话详情、项目详情、供应商详情、设置分组、Agent 列表或 Agent 详情
- **THEN** 该页面不显示底部导航，AppBar 提供返回上一级的入口

#### Scenario: [mobile-workspace/bottom-nav-back] 返回层级

- **WHEN** 用户在二级或三级页面点击 AppBar 返回或按 Android 系统返回
- **THEN** 返回上一级页面；在一级根页面按系统返回不消费事件（交还系统退出）

#### Scenario: [mobile-workspace/session-list-root] 会话列表作为首屏

- **WHEN** 用户登录成功或选择电脑后没有当前会话
- **THEN** 主内容区显示会话列表，不显示「请选择会话」空态

#### Scenario: [mobile-workspace/bottom-nav-lists] 一级列表数据来源

- **WHEN** 用户查看会话、项目、模型或设置的一级页面
- **THEN** 列表来自当前电脑 Daemon 的真实数据；无数据时显示空态，不伪造条目

#### Scenario: [mobile-workspace/computer-required] 未选择电脑的提示

- **WHEN** 账号没有已配对电脑或未选择电脑
- **THEN** 显示电脑选择/配对引导，不请求或伪造数据

### Requirement: 移动端二级页面手势返回

移动端在 iOS 与 Android 上 MUST 支持从屏幕左缘向右滑动返回上一级页面。手势 MUST 只从左侧边缘窄条起始，一级根页面 MUST NOT 响应。手势进行时页面内容 MUST 跟随手指水平右移，其下方 MUST 展示返回目标的上一级页面内容；返回目标为会话内视图菜单或文件/变更预览时 MUST 不平移页面且 MUST NOT 露出空白背景。松手时水平位移超过屏幕宽度约三分之一或右滑速度达到阈值 MUST 返回上一级，未达到 MUST 回弹到原位置且不改变页面。手势返回 MUST 与 AppBar 返回、Android 系统返回返回同一层级。左缘的点击、纵向滚动与页面内既有手势 MUST NOT 因返回手势失效。会话内存在已打开的视图菜单或文件/变更预览时，手势 MUST 优先关闭该内层，MUST NOT 直接退出会话。Android 上自定义手势与系统返回 MUST 对同一层级只执行一次；系统手势 inset 内由系统消费的滑动允许由系统返回处理。

#### Scenario: [mobile-workspace/swipe-back-follow] 左缘右滑返回上一级

- **WHEN** 用户在二级或三级页面从屏幕左缘向右滑动，位移超过屏幕宽度约三分之一或快速甩动后松手
- **THEN** 页面内容随手指右移，下方显示返回目标的上一级页面；松手后返回上一级，与 AppBar 返回的目标一致

#### Scenario: [mobile-workspace/swipe-back-cancel] 未过阈值回弹

- **WHEN** 用户在二级或三级页面从屏幕左缘向右滑动，位移与速度均未达到阈值
- **THEN** 页面回弹到原位置，页面层级不变

#### Scenario: [mobile-workspace/swipe-back-edge-neutral] 一级页面与左缘既有交互不受影响

- **WHEN** 用户在一级根页面从左缘向右滑动，或在任意页面左缘点击、纵向滚动
- **THEN** 一级页面不返回、不产生位移；点击与纵向滚动按原行为处理

#### Scenario: [mobile-workspace/swipe-back-inner-layer] 会话内层优先返回

- **WHEN** 会话详情已打开视图菜单或文件/变更预览，用户执行手势返回
- **THEN** 先关闭该内层并保留会话页面；再次手势返回才退出会话

#### Scenario: [mobile-workspace/swipe-back-android-single-back] Android 只返回一级

- **WHEN** Android 上自定义手势返回与系统返回（含物理返回键）发生在同一层级
- **THEN** 只执行一级返回；手势进行中的系统返回被消费且不重复回退；根页面的系统返回仍交还系统退出

### Requirement: 移动端一级页面共享 AppBar

移动端五个一级页面（会话、项目、模型、统计、设置）与无当前电脑时的电脑选择页 MUST 在底部导航上方、内容区上方渲染共享 AppBar。左侧 MUST 显示当前底部导航入口名；电脑选择页 MUST 显示「选择电脑」。AppBar MUST NOT 显示当前电脑的桌面端在线状态；电脑离线等连接状态 MUST 由 App 级全局连接横幅承载。页面网络请求进行中 MUST 在 AppBar 水平与垂直居中显示进行中指示；指示 MUST NOT 可交互，无网络刷新时 MUST NOT 显示。右侧 MUST 只显示该页既有操作：会话一级页显示「处理文件」、「新建会话」加号和「导入」，电脑选择页显示「设置」，其余一级页无操作。页面内容 MUST NOT 重复 AppBar 已展示的标题或操作入口。二级/三级页面 MUST NOT 渲染该共享 AppBar。

#### Scenario: [mobile-workspace/tab-appbar-layout] 一级页面共享栏

- **WHEN** 用户在会话、项目、模型、统计、设置五个一级页面之间切换
- **THEN** AppBar 左侧显示对应入口名，不显示桌面端在线状态，底部导航保持可见；页面内容不重复标题

#### Scenario: [mobile-workspace/tab-appbar-actions] 一级页操作入口

- **WHEN** 用户查看会话一级页面、电脑选择页或其他一级页面且没有进行中的网络刷新
- **THEN** 会话一级页右侧依次显示「处理文件」、「新建会话」加号按钮和「导入」，电脑选择页右侧显示「设置」，项目、模型、统计、设置一级页右侧为空

#### Scenario: [mobile-workspace/tab-appbar-computers] 电脑选择页共享栏

- **WHEN** 没有当前电脑且用户打开会话入口
- **THEN** AppBar 左侧显示「选择电脑」，不显示桌面端在线状态，右侧显示「设置」；底部导航保持可见

#### Scenario: [mobile-workspace/tab-appbar-detail] 二级页面不使用共享栏

- **WHEN** 用户进入会话详情、项目详情、供应商详情、设置分组、Agent 列表或 Agent 详情
- **THEN** 该页面不渲染一级页共享 AppBar，仍使用带标题与返回的 AppBar（会话详情为自渲染视图栏）

### Requirement: 移动端错误展示

移动端在请求、操作或连接失败时 MUST 以用户可读摘要展示错误，MUST NOT 以内部错误码前缀或原始异常字符串作为主文案。当存在可诊断的原始信息时，MUST 通过可展开详情或复制入口保留原始错误与错误码。可重试且幂等的操作 MUST 提供重试入口，重试期间 MUST 显示进行中状态；MUST NOT 为不可重试错误伪造重试。连接类错误与电脑离线类页面加载错误 MUST 由 App 级全局横幅承载，页面内 MUST NOT 重复展示；即使全局横幅因连接状态短暂恢复而暂未激活，页面内也 MUST NOT 渲染同类错误，MUST NOT 让同一错误在顶部全局横幅与页面底部提示之间交替出现。连接恢复后 MUST 清除旧错误。

#### Scenario: [mobile-workspace/error-readable-summary] 技术错误显示可读摘要

- **WHEN** 页面收到带原始技术信息的错误（如 ConnectRPC 状态码前缀、Java/Node 网络异常）
- **THEN** 界面主文案为中文可读摘要，不包含 `[unknown]` 等技术前缀或原始异常文本

#### Scenario: [mobile-workspace/error-diagnostic-detail] 展开与复制诊断详情

- **WHEN** 用户展开错误详情的「查看详情」
- **THEN** 界面显示原始错误信息与错误码，并可通过「复制诊断」复制；收起后恢复摘要视图

#### Scenario: [mobile-workspace/error-retry] 可重试错误提供重试

- **WHEN** 错误可重试且用户点击「重试」
- **THEN** 客户端重新执行对应操作，期间显示进行中状态；成功后清除错误，失败则保留可重试错误

#### Scenario: [mobile-workspace/error-single-banner] 连接类错误固定由全局横幅承载

- **WHEN** 页面加载因服务器连接失败或电脑离线失败，且电脑在线状态在中继连接正常期间切换或恢复
- **THEN** 页面内不渲染该连接/电脑离线错误，错误只在 App 级全局横幅展示；横幅未激活或恢复后旧错误也不落到页面底部，非连接类页面错误仍按页面原有位置展示

### Requirement: 移动 Agent 与模型页面

移动端 MUST 从当前电脑 Daemon 展示已注册 Agent 的协议/切换模式，以及已添加供应商、端点与模型可用性。模型入口一级页面 MUST 将列表分为「Agent 官方订阅」与「已添加供应商」两组，官方订阅组 MUST 在前。官方订阅条目 MUST 只包含 Daemon 返回的、本机已安装且支持官方订阅额度查询的 Agent，MUST 展示 Agent 名称；已有官方订阅余量结果时 MUST 在名称下展示余量摘要（stale 时追加「上次」标记），无余量结果时 MUST 展示计划名或登录状态；未登录条目 MUST 仍可见并显示「未登录」标签；官方订阅条目 MUST NOT 创建供应商或模型，MUST NOT 打开供应商详情或提供编辑/删除操作。已添加供应商组 MUST 只展示用户已添加的供应商；已有余量结果时 MUST 在供应商名称下展示余量摘要，单条余量查询失败 MUST 只影响该条摘要，MUST NOT 使供应商列表失败。模型可用性 MUST 包含当前 Agent 的官方模型与已添加模型；MUST NOT 提供 Agent 安装/升级或供应商编辑，MUST NOT 伪造数据。页面读取任一请求失败时 MUST 显示可诊断错误；单个请求失败 MUST NOT 丢弃其他已成功请求的数据。

移动端 Agent MUST 位于设置：设置一级列表选择 Agent 后进入按已安装/未安装分组的 Agent 列表，选择列表项进入只读详情；打开 Agent 列表 MUST 自动检测一次，详情 MUST NOT 改变当前会话的 Agent。模型入口一级为供应商列表，选择已添加供应商 MUST 进入该供应商的端点、模型、模型可用性与「余额与额度」详情。供应商列表 MUST 支持下拉刷新并同时刷新余量；详情 MUST 提供余量手动刷新。

#### Scenario: [mobile-workspace/agents-providers] Agent 与供应商只读

- **WHEN** 用户查看 Agent 或供应商数据
- **THEN** 供应商列表分为 Agent 官方订阅与已添加供应商两组；模型可用性包含当前 Agent 对应的官方模型与已添加模型；不显示移动端安装/升级或编辑操作

#### Scenario: [mobile-workspace/settings-agent-list] Agent 列表分组与状态

- **WHEN** 用户从设置选择 Agent
- **THEN** 列表按已安装/未安装分组展示当前电脑的真实 Agent，已安装显示当前版本与已连接或可升级，未安装显示最新版本或未检查与未安装标签

#### Scenario: [mobile-workspace/settings-agent-select] 选择 Agent 打开详情

- **WHEN** 用户点击 Agent 列表中的某个条目
- **THEN** 打开该 Agent 的只读详情，当前会话的 Agent 不变

#### Scenario: [mobile-workspace/agent-detail] Agent 只读详情

- **WHEN** 用户打开某个 Agent 的详情
- **THEN** 展示名称与协议/切换模式、连接状态、当前版本、最新版本、可执行文件、登录状态、关联会话数、默认 Agent 标记；信息行与桌面端一致，不展示能力标签

#### Scenario: [mobile-workspace/agent-detail-readonly] 详情无写操作

- **WHEN** 用户查看任意已安装或未安装 Agent 的详情
- **THEN** 不显示安装、升级、重装、设为默认 Agent 或手动重新检测控件

#### Scenario: [mobile-workspace/agent-auto-detect] 打开列表自动检测

- **WHEN** 用户打开 Agent 列表
- **THEN** Daemon 自动检测一次并刷新版本/最新版本；检测失败时仍展示已有只读列表，不伪造最新版本或安装状态

#### Scenario: [mobile-workspace/agents-providers-error] 管理页局部请求失败

- **WHEN** Agent 或供应商页的 `list_agents` 失败而 `list_providers` 成功
- **THEN** 页面仍展示已成功获取的数据，并显示可诊断加载错误

#### Scenario: [mobile-workspace/models-provider-list] 供应商列表

- **WHEN** 用户打开「模型」一级页面
- **THEN** 展示 Agent 官方订阅组与已添加供应商组；官方订阅与已添加供应商已有余量结果时在名称下展示余量摘要，官方订阅无结果时显示计划名或登录状态；点击已添加供应商进入详情，点击官方订阅不进入详情

#### Scenario: [mobile-workspace/models-provider-groups] 官方订阅与已添加供应商分组

- **WHEN** 当前电脑已安装受支持的 Agent 且用户已添加供应商
- **THEN** 列表按「Agent 官方订阅」在前、「已添加供应商」在后分组展示

#### Scenario: [mobile-workspace/models-provider-official-status] 官方订阅状态与只读

- **WHEN** Daemon 返回已安装 Claude Code、Codex 或 Gemini CLI 的官方订阅元数据
- **THEN** 官方订阅组展示对应 Agent 名称、余量摘要或计划名/登录状态；未登录条目仍可见并显示「未登录」标签；点击官方条目不进入详情、不创建供应商或模型

#### Scenario: [mobile-workspace/models-provider-official-only] 只有官方订阅

- **WHEN** 用户尚未添加任何供应商但当前电脑存在官方订阅 Agent
- **THEN** 官方订阅组正常展示，已添加供应商组为空，页面不显示整体「暂无供应商」空态

#### Scenario: [mobile-workspace/models-provider-detail] 供应商详情

- **WHEN** 用户选择某个已添加供应商
- **THEN** 展示该供应商的端点、模型、模型可用性与「余额与额度」块，不混入其他供应商

### Requirement: 移动端设置列表与分组

移动端设置一级页面 MUST 展示「通用」「账户」「电脑」「Agent」「存储」「帮助与反馈」「关于」七个列表项；选择非 Agent 项 MUST 进入二级分组内容，选择 Agent MUST 进入二级 Agent 列表。进入设置 MUST 默认展示该列表。「电脑」分组 MUST 直接展示已配对电脑列表（名称与在线/离线状态），标记当前电脑，并提供「添加电脑」与刷新操作，MUST NOT 跳转到独立电脑选择页；未配对电脑时 MUST 展示添加电脑引导；点击非当前电脑 MUST 就地切换当前电脑并进入该电脑的会话列表；切换电脑入口 MUST 只出现在设置「电脑」分组；手机端 MUST NOT 展示无对应内容的「移动端访问」设置项。「帮助与反馈」分组 MUST 提供发送日志邮件到 `dev@agentgo.club` 的入口。

#### Scenario: [mobile-workspace/settings-list] 设置列表七项

- **WHEN** 用户进入设置
- **THEN** 一级页面显示通用、账户、电脑、Agent、存储、帮助与反馈、关于七项，默认不展开任何分组内容

#### Scenario: [mobile-workspace/settings-groups] 分组内容互斥

- **WHEN** 用户依次选择「通用」「账户」「电脑」「存储」「帮助与反馈」「关于」
- **THEN** 二级页面分别只显示外观与语言、登录账号与退出登录、已配对电脑列表与切换入口、用量统计保留设置、帮助与反馈邮件入口、版本信息，不显示其他分组内容

#### Scenario: [mobile-workspace/settings-computer-entry] 设置中的切换电脑入口

- **WHEN** 用户打开设置「电脑」分组
- **THEN** 直接展示已配对电脑名称与在线/离线状态、当前电脑标记以及「添加电脑」与刷新操作，不打开独立电脑选择页；未配对电脑时展示添加电脑引导

#### Scenario: [mobile-workspace/settings-computer-switch] 设置内切换电脑

- **WHEN** 用户在设置「电脑」分组点击非当前电脑
- **THEN** 当前电脑切换为该电脑并进入该电脑的会话列表，不混入原电脑的会话；点击当前电脑不重复切换

### Requirement: 移动会话列表顺序

移动端会话列表与项目详情的会话标签 MUST 按 `MobileSession.lastUserMessageAt` 倒序排列，相同值 MUST 按 `createdAt` 倒序、会话 ID 升序稳定排序；两者 MUST 按状态分组，组序为待处理、运行中、已完成，状态为 ended 的会话 MUST 归入已完成组，空组 MUST NOT 展示，组内顺序 MUST 与上述总序一致；列表项 MUST NOT 展示行内会话执行状态文字标签，会话执行状态 MUST 只通过分组标题表达；Git 工作区状态 MAY 以分支名背景色展示。项目详情的会话标签 MUST 用 `lastUserMessageAt` 显示行内相对时间，且 MUST NOT 提供状态筛选控件。

#### Scenario: [mobile-workspace/session-list-order] 会话列表顺序

- **WHEN** 同一状态分组内展示多个最后用户消息时间不同的会话
- **THEN** 按该时间倒序稳定排列，最近的排在最前

#### Scenario: [mobile-workspace/session-list-grouping] 分组与行内时间

- **WHEN** 会话列表同时存在待处理、运行中、已完成与已结束的会话
- **THEN** 按待处理、运行中、已完成顺序展示分组，ended 会话出现在已完成组，空组不展示，列表项不展示行内会话执行状态文字标签，Git 状态背景色不属于会话执行状态标签，行内相对时间来自 `lastUserMessageAt`；即使 `updatedAt` 不同也不改变分组或组内顺序

#### Scenario: [mobile-workspace/project-session-list-order] 项目会话顺序

- **WHEN** 用户打开项目详情的会话标签
- **THEN** 该项目会话按待处理、运行中、已完成顺序分组展示，ended 会话出现在已完成组，空组不展示，组内按最后用户消息时间倒序稳定排列，不提供状态筛选控件，行内相对时间来自该时间

### Requirement: 移动会话列表项副行

移动端会话列表项副行 MUST 依次展示会话所属项目名、会话工作区当前分支名（`MobileSession.gitBranch` 非空时）与 `MobileSession.lastUserMessageAt` 的相对时间；MUST NOT 回退展示 `agentId`。项目名 MUST 来自 `MobileSession.projectId` 对应的项目；分支名 MUST 来自会话工作区当前 HEAD，MUST NOT 使用项目根目录分支或创建基线替代。分支为空时 MUST NOT 展示分支文本、分隔符或占位。动作响应省略分支时，客户端 MUST 保留上一次已知分支；下拉刷新获取的全量 `list_sessions` 快照是权威。

#### Scenario: [mobile-workspace/session-list-project-subtitle-page] 会话列表副行

- **WHEN** 用户打开移动端会话列表，且会话工作区分支为 `feature/x`
- **THEN** 每个会话列表项副行依次展示项目名、`feature/x` 与相对时间，不展示 `agentId`

#### Scenario: [mobile-workspace/session-list-branch-absent] 无分支不占位

- **WHEN** 会话没有可解析的工作区分支（detached HEAD、非 Git、无项目绑定或探测失败）
- **THEN** 副行只展示项目名与相对时间，不展示分隔符、空分支文本或其他占位

#### Scenario: [mobile-workspace/session-list-branch-retained] 动作响应省略时保留分支

- **WHEN** 会话动作响应（如改名）缺少 `gitBranch`，随后下拉刷新返回全量 `list_sessions`
- **THEN** 缺少字段时保留上一次已知分支；全量快照按新值更新或清除分支

### Requirement: 移动端会话列表发起会话

移动端会话一级页面 MUST 在共享 AppBar 右侧（靠近屏幕右缘）提供「新建会话」加号图标按钮，MUST NOT 在页面内容中重复「会话」标题或新建入口，MUST NOT 提供「全部 / 运行中 / 阻塞」筛选行；当前电脑没有项目时该按钮 MUST 禁用。点击按钮 MUST 打开与桌面端「发起会话」逻辑一致的发起会话对话框：MUST 可选择项目（默认第一个项目）；Git 项目 MUST 展示项目、Agent、基于分支、同步创建新分支和 Worktree、新分支、Worktree 名称，同步开关默认打开且打开时新分支必填；非 Git 项目 MUST 只展示项目与 Agent。切换项目 MUST 重新加载该项目的分支并清空上一项目的分支字段。确认提交 MUST 调用 `create_project_session`，成功后 MUST 关闭对话框并打开新会话；取消或关闭对话框 MUST NOT 创建会话。分支加载中 MUST 禁用分支选择与提交；分支加载失败 MUST 在对话框内显示可诊断错误，MUST NOT 伪造分支列表（仅可保留项目已知的当前分支）。Agent MUST 只展示名称。

#### Scenario: [mobile-workspace/session-list-new-session] 会话列表「新建会话」入口

- **WHEN** 用户打开会话一级页面且当前电脑存在项目
- **THEN** AppBar 左侧显示「会话」，右侧显示「新建会话」加号图标按钮并靠近屏幕右缘；页面内容不重复标题或入口；没有项目时按钮禁用；页面不显示「全部 / 运行中 / 阻塞」筛选行

#### Scenario: [mobile-workspace/session-new-chat-dialog] 新聊天对话框默认值

- **WHEN** 用户点击「新建会话」
- **THEN** 打开「新聊天」对话框，默认选中第一个项目、该项目的默认分支，同步创建开关默认打开，Agent 默认选中上次选择或首个 Agent；Git 项目字段顺序为项目、Agent、基于分支、同步开关、新分支、Worktree 名称，非 Git 项目只显示项目与 Agent

#### Scenario: [mobile-workspace/session-new-chat-project-switch] 切换项目重新加载分支

- **WHEN** 用户在新聊天对话框中切换到另一个项目
- **THEN** 重新加载该项目分支，清空上一项目的分支选择与新分支/Worktree 输入，加载期间禁用分支选择与提交

#### Scenario: [mobile-workspace/session-new-chat-create] 创建成功打开新会话

- **WHEN** 用户确认提交有效的新聊天表单
- **THEN** 调用 `create_project_session` 创建会话，关闭对话框并打开新会话；取消或关闭对话框不调用创建

#### Scenario: [mobile-workspace/session-new-chat-branch-error] 分支加载失败

- **WHEN** 新聊天对话框加载所选项目的分支失败
- **THEN** 对话框内显示可诊断错误，分支选择禁用且不提供伪造的分支列表，仍可关闭或切换项目

### Requirement: 移动中继工作区目录方法

Daemon 移动中继 MUST 为已配对手机提供项目、项目会话、供应商与模型的读取方法；MUST 提供会话变更与工作区目录读取。方法 MUST 以本地 Daemon 为权威，MUST NOT 接受手机直接传入任意文件路径或绕过项目/作用域校验。项目读取方法 MUST 返回项目是否为 Git 仓库（`isGit`）。`list_models` MUST 返回每个模型所属供应商的显示名与官方/已添加标记；响应缺失这些元数据时客户端 MUST 回退为 `providerId` 且 MUST NOT 伪造官方/已添加标记。

工作区读取 MUST 以 revision 标识快照。`get_changes` MUST 接受客户端已知 revision；revision 未变化时 MUST 返回 `unchanged` 且不重建完整列表。变更列表 MUST 只返回路径、状态与真实增删行数等元数据，MUST NOT 返回 diff 文本。`list_dir` MUST 接受工作区相对目录参数（省略或空字符串表示根目录），只返回该目录的直接子项（子目录与文件），MUST NOT 返回后代条目；MUST 接受该目录的已知 revision，revision 未变化时 MUST 返回 `unchanged` 与该 revision；MUST 支持按名称排序的游标分页（`limit`/`after`）并返回 `has_more` 与 `next_after`。目录路径 MUST 属于当前会话工作区，MUST NOT 接受绝对路径、目录穿越、`.git`/`.agentgo` 内部路径、非目录目标或逃逸工作区的符号链接；`.git`、`.agentgo` 与依赖/缓存目录 MUST NOT 出现在目录列表中。

单文件 diff 与工作区文件全文 MUST 通过独立的按需方法读取；读取路径 MUST 属于当前会话工作区，MUST NOT 接受绝对路径、目录穿越、`.git`/`.agentgo` 内部路径或逃逸工作区的符号链接。

`read_workspace_file` 与 `get_change_diff` MUST 在内容超过内联上限或为二进制时返回完整内容的 SHA-256 与可中转标记，并 MAY 继续返回有界的内联截断预览作为降级。MUST 新增按需中转方法：Daemon 将当前工作区内的完整内容加密上传到文件存储（COS 直传，local 经服务端中转），并返回内容标识、SHA-256、大小与二进制标记。中转 MUST 仅在上传能力可用时声明；云会话未登录或离线时 MUST 返回不可中转标记并保持现有内联截断行为，MUST NOT 把大内容放回 relay。

#### Scenario: [mobile-workspace/relay-methods] 中继读取真实工作区

- **WHEN** 手机请求项目、供应商或工作区目录数据
- **THEN** 响应来自当前电脑 Daemon，非法项目标识返回可诊断错误

#### Scenario: [mobile-workspace/relay-project-is-git] 项目 Git 标记

- **WHEN** 手机请求项目列表或项目详情
- **THEN** Git 项目返回 `isGit=true` 与真实分支/worktree，非 Git 项目返回 `isGit=false`、空分支与空 worktree

#### Scenario: [mobile-workspace/relay-model-metadata] 模型供应商元数据

- **WHEN** 手机请求 `list_models`
- **THEN** 每个模型条目包含所属供应商的显示名与官方/已添加标记，数据来自当前电脑 Daemon

#### Scenario: [mobile-workspace/relay-workspace-files] 变更与目录读取

- **WHEN** 手机请求某个会话的变更或工作区目录
- **THEN** 响应来自该会话所属电脑 Daemon 的工作区，非法会话标识返回可诊断错误

#### Scenario: [mobile-workspace/relay-workspace-revision] 目录 revision 未变化返回 unchanged

- **WHEN** 手机携带某个目录上次结果的 revision 再次请求该目录，且该目录未变化
- **THEN** Daemon 返回 `unchanged` 与同一 revision，不返回重复条目；目录变化或未携带 revision 时返回完整目录条目与新 revision

#### Scenario: [mobile-workspace/relay-files-directory-listing] 目录只返回直接子项

- **WHEN** 手机请求根目录或某个子目录
- **THEN** 响应只包含该目录的直接子目录与文件，包含目录类型标记，不包含后代条目；目录条目按名称确定性排序

#### Scenario: [mobile-workspace/relay-files-directory-scope] 目录路径受限

- **WHEN** 手机请求绝对路径、目录穿越、`.git`/`.agentgo` 内部路径、非目录目标或逃逸工作区的符号链接
- **THEN** Daemon 返回可诊断错误，不读取工作区外内容

#### Scenario: [mobile-workspace/relay-files-directory-revision] 目录级 revision

- **WHEN** 手机首次请求某个目录或该目录内容变化后再次请求
- **THEN** Daemon 返回该目录直接子项的 revision；revision 只覆盖该目录，不同目录互不影响

#### Scenario: [mobile-workspace/relay-files-directory-pagination] 目录分页可完整翻完

- **WHEN** 某个目录的条目数超过单页上限，手机携带上一页返回的 `next_after` 继续请求
- **THEN** Daemon 返回后续条目与 `has_more`/`next_after`；连续翻页不重复、不遗漏，直到 `has_more=false`

#### Scenario: [mobile-workspace/relay-files-directory-ignored] 隐藏内部与依赖目录

- **WHEN** 工作区包含 `.git`、`.agentgo`、`node_modules`、`.venv` 等目录
- **THEN** 它们不出现在任何目录列表结果中，直接请求也返回可诊断错误

#### Scenario: [mobile-workspace/relay-change-diff-scope] 单文件 diff 路径受限

- **WHEN** 手机请求某个变更文件的 diff
- **THEN** Daemon 只接受当前变更列表中的路径；绝对路径、目录穿越、内部路径或非变更路径返回可诊断错误

#### Scenario: [mobile-workspace/relay-file-content-scope] 文件全文路径受限

- **WHEN** 手机请求某个工作区文件的全文
- **THEN** Daemon 只读取当前会话工作区内的普通文件；目录穿越、内部路径、逃逸工作区的符号链接与超限内容被拒绝或明确标记

#### Scenario: [mobile-workspace/relay-transfer-metadata] 大内容返回中转元数据

- **WHEN** 手机读取超过内联上限的文本文件或大 diff，且 Daemon 上传能力可用
- **THEN** 结果包含完整内容 SHA-256、大小、可中转标记，并保留有界的内联截断预览

#### Scenario: [mobile-workspace/relay-stage-content] 按需中转当前工作区内容

- **WHEN** 手机对当前工作区内的文件或变更调用按需中转
- **THEN** Daemon 加密上传完整内容并返回内容标识、SHA-256、大小与二进制标记；路径不在当前工作区作用域内返回可诊断错误

#### Scenario: [mobile-workspace/relay-transfer-fallback] 上传能力不可用降级

- **WHEN** 云会话未登录或离线时手机读取超限内容
- **THEN** 结果标记为不可中转，并按现有 256 KiB 上限返回截断内联内容；MUST NOT 把完整大内容放回 relay

### Requirement: 移动中继按服务端配置限制文件传输

Daemon MUST 从服务端配置接口取得当前生效的单文件传输上限，并在 `read_workspace_file` 与 `get_change_diff` 响应中返回该上限；无法取得上限或云会话不可用时 MUST 不声明可中转。超出上限的内容 MUST 标记为不可中转，`stage_workspace_content` MUST 拒绝超限文件与超限 diff 且 MUST NOT 上传。服务端配置 MUST 缓存并按有效期刷新；拉取失败 MAY 回退同一服务端的上次配置；服务端拒绝超限上传时 MUST 使缓存失效。客户端 MUST NOT 依赖 Daemon 或手机端的固定上限常量。

#### Scenario: [mobile-workspace/relay-transfer-limit-config] 中继按服务端上限判定与拒绝超限

- **WHEN** 服务端配置的单文件上限小于某个工作区文件或 diff 的大小
- **THEN** `read_workspace_file` / `get_change_diff` 返回不可中转标记与该服务端上限，`stage_workspace_content` 拒绝超限内容且不上传；未超限内容按现有流程中转

#### Scenario: [mobile-workspace/relay-transfer-limit-cache] 服务端配置缓存与失效

- **WHEN** Daemon 多次读取服务端配置、缓存过期、并发读取、拉取失败或服务端返回超限上传错误
- **THEN** 有效期内复用缓存，过期后重新拉取，并发请求合并，失败时回退同一服务端的上次配置，超限错误后下次读取重新拉取；配置按服务端地址隔离

### Requirement: 移动端文件目录按需读取

移动端「文件」视图 MUST 按目录懒加载：首次打开 MUST 只读取根目录；用户展开某个目录时才 MUST 读取该目录的直接子项；折叠 MUST NOT 触发读取。客户端 MUST 按会话与目录缓存已加载的条目与 revision；同一目录在 revision 未变化时再次展开 MUST 使用缓存，MUST NOT 重复请求。目录加载中 MUST 在该目录行下显示加载状态；读取失败 MUST 显示可诊断错误与重试入口，且 MUST NOT 阻塞其他目录、文件预览或聊天；空目录 MUST 显示明确空状态。单个目录超过一页时 MUST 显示「加载更多」，追加下一页后 MUST 保持目录在前、文件在后并按名称确定性排序。切换会话 MUST 清空已加载目录、展开状态与目录级错误。文件预览 MUST 使用已加载目录中的文件元数据，MUST NOT 依赖未加载目录的内容。

#### Scenario: [mobile-workspace/files-directory-lazy] 展开目录才读取

- **WHEN** 用户打开「文件」视图并展开一个尚未加载的目录
- **THEN** 客户端才请求该目录；未展开的目录不发起请求

#### Scenario: [mobile-workspace/files-directory-cache] 折叠后再次展开命中缓存

- **WHEN** 用户展开目录后折叠，再次展开同一目录且 revision 未变化
- **THEN** 客户端直接显示已缓存条目，不重复请求

#### Scenario: [mobile-workspace/files-directory-loading] 目录加载状态

- **WHEN** 目录请求进行中
- **THEN** 该目录行下显示加载占位，其他目录、文件预览与聊天保持可用

#### Scenario: [mobile-workspace/files-directory-error] 目录读取失败可重试

- **WHEN** 目录请求失败
- **THEN** 该目录显示可诊断错误与重试入口；重试成功后显示子项，其他目录不受影响

#### Scenario: [mobile-workspace/files-directory-empty] 空目录状态

- **WHEN** 展开的目录没有可展示的子项
- **THEN** 该目录显示空状态，不显示全局「没有可展示的文件」空态

#### Scenario: [mobile-workspace/files-directory-pagination] 加载更多

- **WHEN** 目录返回 `has_more=true` 且用户点击「加载更多」
- **THEN** 客户端携带 `next_after` 请求下一页并追加条目，顺序保持目录在前、文件在后、名称确定性排序

#### Scenario: [mobile-workspace/files-directory-session-reset] 切换会话清空目录缓存

- **WHEN** 用户切换会话
- **THEN** 已加载目录、展开状态、文件数量与目录级错误全部清空，新会话从根目录重新读取

### Requirement: 移动端 Todo 内联清单

移动端 MUST 将 TodoWrite 工具调用渲染为内联待办清单块，MUST NOT 将其归类或显示为文件写入工具。未展开时 MUST 显示完成数与总数摘要；展开后 MUST 按输入顺序显示条目与状态（待处理/进行中/已完成），条目超过 5 项时 MUST 先显示前 5 项与「显示全部」入口。TodoWrite 的清单历史 MUST 按 transcript 顺序保留。

#### Scenario: [mobile-workspace/todo-progress] 默认显示完成进度

- **WHEN** transcript 包含 TodoWrite 工具调用且用户未展开
- **THEN** 显示 `N/M 完成` 摘要与待办清单标识，不显示为已更新文件

#### Scenario: [mobile-workspace/todo-history] 多次 TodoWrite 按序展示

- **WHEN** 会话包含多次 TodoWrite 调用且用户展开其中一次
- **THEN** 每次调用按 transcript 顺序出现；展开的清单按输入顺序显示条目，超过 5 项时先显示前 5 项与「显示全部」

### Requirement: 移动端子代理摘要展示

移动端 MUST 在 Task 工具块展开后显示子代理摘要：MUST 显示可用的子代理 prompt、子代理文本/thinking 与最终结果；MUST NOT 把子代理内部工具调用渲染为结构化嵌套工具块。子代理过程 MUST NOT 混入主 transcript 顺序。

#### Scenario: [mobile-workspace/subagent-summary] Task 摘要包含可用统计

- **WHEN** Task 工具结果包含工具调用次数、tokens 或耗时
- **THEN** 折叠摘要显示可用的工具调用次数、tokens 与耗时；缺失的字段不伪造

#### Scenario: [mobile-workspace/subagent-detail] 展开显示子代理摘要内容

- **WHEN** 用户展开带子代理 transcript 的 Task 工具块
- **THEN** 显示子代理 prompt、子代理文本/thinking 与最终结果；子代理内部工具调用不以结构化工具块嵌套显示

### Requirement: 移动端连续工具分组

移动端 MUST 按「显示工具调用块」设置决定过程记录的分组。设置关闭（默认）时，MUST 将同一 turn 内含至少一个工具调用的连续 `toolCall`、`reasoning`、`raw` 记录合并为过程组，单个命令或编辑也 MUST 折叠进过程组摘要；仅由读/搜索工具组成的过程 MUST 合并为读/搜索摘要。设置开启时，MUST 将同一 turn 内连续 Read/Search 工具调用（含单个）合并为一行摘要，命令/编辑等非分组工具 MUST 作为单独工具块展示，同一 turn 内连续 2 个及以上同一 MCP server 的调用 MUST 合并为一行。两种模式均 MUST NOT 跨 turn、跨 `agentSwitch`、跨用户消息或助手文本；`TodoWrite` 与 `Task` MUST 保持独立块并中断过程组；turn 用量摘要 MUST 仍出现在分组之后。

#### Scenario: [mobile-workspace/tool-group-read-search] 连续读取/搜索合并

- **WHEN** 设置开启，同一 turn 内出现 1 个及以上连续 Read 或 Search 调用
- **THEN** 显示一行读/搜索摘要；展开后按原顺序显示各成员工具块

#### Scenario: [mobile-workspace/tool-group-mcp] 连续 MCP 调用合并

- **WHEN** 设置开启，同一 turn 内连续出现 2 个及以上同一 MCP server 的调用
- **THEN** 显示一行 `调用了 {server} {n} 次` 摘要；不同 server 的调用不合并

#### Scenario: [mobile-workspace/process-group-merge] 合并模式下工具/思考/Raw 合并

- **WHEN** 设置关闭，同一 turn 内连续出现至少 1 条工具调用（含命令或编辑）以及可选的 thinking/raw 记录
- **THEN** 这些记录显示为过程组摘要，而不是逐条工具块与 thinking 行；单个命令/编辑也折叠

#### Scenario: [mobile-workspace/tool-switch-display] 显示工具调用块开关

- **WHEN** 设置关闭或开启时同一 turn 内出现命令或编辑工具调用
- **THEN** 关闭时折叠在过程组摘要中；开启时作为单独工具块展示且默认折叠，展开后显示工具详情

#### Scenario: [mobile-workspace/process-group-boundaries] 过程组边界与排除项

- **WHEN** 过程记录之间出现用户消息、助手文本、`agentSwitch`、turn 变化，或出现 TodoWrite/Task
- **THEN** 过程组在该处断开；TodoWrite 与 Task 保持独立块，不并入过程组

#### Scenario: [mobile-workspace/tool-group-turn-summary] 分组不改变轮次摘要位置

- **WHEN** 分组是某个完成 turn 的最后一项
- **THEN** 该 turn 的用量摘要仍显示在分组之后；分组不跨 turn 或 `agentSwitch`

### Requirement: 移动端过程组摘要与展开

摘要分组 MUST 默认折叠，摘要行 MUST 显示摘要文案与位于右侧的 `▸`/`▾` 展开/收起三角形标记，移动端 MUST 支持点按摘要行展开/收起。存在进行中的工具成员时，摘要行 MUST 原地更新为当前活动的动作标题，并在标题左侧固定宽度的标记槽位中显示运行中标记 `✻`；右侧状态区 MUST 只保留失败计数与展开/收起三角形标记，MUST NOT 额外插入随后移除的独立活动子行；折叠态仅在存在进行中成员时显示预览行：进行中成员为命令时为 `└ $` 单行命令预览，否则在存在已结束成员时为 `⎿` 最近完成工具的结果预览；摘要标题与其下的预览行 MUST 与助手正文文本列对齐，运行/完成切换时 MUST NOT 左右跳动。过程组全部成员均已结束（成功、失败或取消）时，同一摘要行 MUST 原地更新为摘要文案，折叠态 MUST NOT 显示预览行（MUST NOT 保留结果或错误预览）。摘要展开后 MUST 按原顺序显示全部成员，成员 MUST 仍可单独展开（进行中成员以活动块展示）。摘要 MUST NOT 逐条展示已完成读/搜索工具。

#### Scenario: [mobile-workspace/process-group-summary] 摘要计数与失败/运行状态

- **WHEN** 过程组包含命令、搜索、读取、thinking、raw 及失败或运行中的工具
- **THEN** 运行中摘要行在左侧固定槽位显示进行中标记 `✻`，其后显示当前活动标题与预览，无额外活动子行，右侧保留 `▸` 展开三角；全部成员结束后同一摘要行保留左侧槽位但不显示 `✻`，在相同标题列显示总项数、非零分类计数、失败数且不显示预览行，右侧仍保留 `▸` 展开三角

#### Scenario: [mobile-workspace/process-group-expand] 展开过程组

- **WHEN** 用户点按摘要行
- **THEN** 按原顺序显示全部成员块（进行中成员显示为活动块），成员仍可单独展开；再次点按后回到折叠状态且摘要行保留运行/完成状态

### Requirement: 移动端用户长消息截断

移动端 MUST 将超过 10000 字符的用户消息截断为前 2500 字符与后 2500 字符，并在中间显示隐藏行数与约计大小；该截断 MUST NOT 提供展开入口。10000 字符及以下 MUST 完整显示。附件与本地命令 MUST 不受影响。

#### Scenario: [mobile-workspace/user-prompt-truncation] 超长用户消息截断

- **WHEN** 用户消息超过 10000 字符
- **THEN** 显示前 2500 与后 2500 字符，并在中间显示隐藏行数与约计大小；10000 字符及以下完整显示

#### Scenario: [mobile-workspace/user-prompt-no-expand] 截断不可展开

- **WHEN** 用户消息已被截断
- **THEN** 截断标记与首尾内容保持不变，不显示中间段，也不提供展开入口

### Requirement: 移动端权限详情裁剪

移动端权限请求卡 MUST 将详情默认裁剪到 8 个视觉行（按估算列宽 40），超出 MUST 显示隐藏行数与展开入口；允许/拒绝按钮 MUST 始终可见。展开后 MUST 显示完整详情。

#### Scenario: [mobile-workspace/permission-detail-crop] 权限详情默认裁剪

- **WHEN** 权限请求详情超过 8 个视觉行
- **THEN** 卡片默认只显示前 8 行与隐藏行数；允许/拒绝按钮可见；展开后显示完整详情

### Requirement: 移动端修改会话名称

移动端 MUST 允许长按会话卡片打开会话操作菜单，覆盖会话一级页与项目详情的会话标签；长按 MUST NOT 触发进入会话。菜单 MUST 提供「修改名称」「删除会话」与取消入口；卡片 MUST 提供可访问性提示说明长按可操作，MUST NOT 新增可见的「更多」按钮或标题点击入口。选择「修改名称」MUST 打开预填当前原始 `MobileSession.title` 的对话框，保存 MUST 通过 relay `set_session_title` 提交。成功后 MUST 立即更新对应卡片的名称与本地会话列表；失败 MUST 在对话框内显示可诊断错误并保留输入。输入规范化后为空时 MUST 禁用保存。running、pending 与 ended 会话 MUST 允许修改名称。

#### Scenario: [mobile-workspace/session-rename-long-press] 长按打开对话框

- **WHEN** 用户在会话一级页或项目详情的会话列表长按一张会话卡片
- **THEN** 打开包含「修改名称」「删除会话」与取消的操作菜单，且不进入该会话；读屏提示长按可操作

#### Scenario: [mobile-workspace/session-rename-updates] 保存后卡片立即更新

- **WHEN** 用户提交新的会话名称
- **THEN** 手机发送 `set_session_title`，成功后对应卡片与本地列表立即显示新名称

#### Scenario: [mobile-workspace/session-rename-empty] 空名称禁用保存

- **WHEN** 对话框中的名称输入为空或仅空白
- **THEN** 保存按钮禁用，不发送 `set_session_title`

### Requirement: 移动端删除会话

移动端 MUST 在会话操作菜单中提供「删除会话」，并在删除前展示含当前会话名称的确认对话框。确认 MUST 通过 relay `delete_session` 永久删除会话；成功后 MUST 立即从会话列表与项目会话列表移除该卡片，MUST NOT 自动进入其他会话。running 或 pending 会话 MUST 禁用删除并说明需先中断本轮对话。删除失败 MUST 在确认对话框内显示可诊断错误并保留会话。删除 MUST 视为资源清理，MUST NOT 进入 ended 状态。

#### Scenario: [mobile-workspace/session-delete-menu] 操作菜单删除入口

- **WHEN** 用户长按一个已完成会话并选择「删除会话」
- **THEN** 打开包含该会话名称与不可恢复提示的确认对话框

#### Scenario: [mobile-workspace/session-delete-confirm] 确认后移除卡片

- **WHEN** 用户在确认对话框点击删除
- **THEN** 手机发送 `delete_session`，成功后该会话卡片从会话列表与项目会话列表移除

#### Scenario: [mobile-workspace/session-delete-busy] 运行中禁止删除

- **WHEN** 会话处于 running 或 pending
- **THEN** 操作菜单中的删除项禁用并提示先中断本轮对话，不发送 `delete_session`

#### Scenario: [mobile-workspace/session-delete-error] 失败保留会话

- **WHEN** Daemon 拒绝删除或调用失败
- **THEN** 确认对话框保持打开并显示可诊断错误，会话卡片保留

### Requirement: 移动页面网络刷新指示

移动端会话列表、会话详情、项目列表、项目详情、供应商列表与供应商详情在页面发起网络刷新时 MUST 在 AppBar 显示不可交互的进行中指示（会话详情使用其自渲染 AppBar，其余页面使用共享 AppBar）。会话详情 MUST 将指示水平居中显示在项目名所在行，MUST NOT 覆盖会话标题；其余页面（含带底部导航的一级页面）MUST 将指示水平与垂直居中于 AppBar，MUST NOT 放入右侧操作区，且 MUST NOT 改变标题与右侧操作区的布局或拦截其交互。指示 MUST 在请求进行期间显示，并在成功或失败结束后清除；并发请求 MUST 保持指示直到最后一个请求结束。本地磁盘缓存读取 MUST NOT 触发该指示。事件推送触发的后台增量同步 MAY 不显示指示。

#### Scenario: [mobile-workspace/appbar-sync-indicator] 网络刷新期间显示指示

- **WHEN** 页面已展示磁盘缓存或加载态后向 Daemon 发起网络请求
- **THEN** AppBar 显示不可交互的进行中指示；请求成功后清除

#### Scenario: [mobile-workspace/appbar-sync-overlap] 并发请求保持指示

- **WHEN** 同一页面同时发起多个网络请求，其中一个先完成
- **THEN** 进行中指示保持显示，直到最后一个请求结束

#### Scenario: [mobile-workspace/session-list-cache-refresh] 会话列表缓存先行与刷新指示

- **WHEN** 用户打开已有本地缓存的会话列表
- **THEN** 立即展示缓存会话，并在初次目录同步期间于 AppBar 居中显示进行中指示；同步完成后清除

#### Scenario: [mobile-workspace/session-detail-cache-refresh] 会话详情缓存先行与刷新指示

- **WHEN** 用户打开已有本地缓存的会话详情
- **THEN** 立即展示缓存 transcript，并在 `get_session` 与游标补齐期间于会话页 AppBar 的项目名所在行水平居中显示进行中指示，不覆盖会话标题；完成后清除

#### Scenario: [mobile-workspace/session-loading-in-project-row] 会话页刷新指示不遮挡标题

- **WHEN** 会话页在项目名行存在时发起网络刷新
- **THEN** 进行中指示水平居中显示在项目名所在行，不覆盖会话标题；项目名未知时仍显示在项目行占位内

### Requirement: 移动项目与模型页本地缓存

移动端 MUST 在本地磁盘持久化项目列表、项目详情（项目、分支、worktree 与项目会话）、供应商列表（含 Agent 官方订阅元数据）与供应商详情（端点、模型与模型可用性）的最近成功快照。缓存 MUST 使用服务器地址与 `computer_id` 隔离；页面 MUST 先渲染缓存再向 Daemon 请求；仅当请求成功时 MUST 更新对应快照，请求失败 MUST 保留已有快照并继续展示。切换电脑 MUST NOT 混入另一台电脑的快照；切换项目或供应商 MUST NOT 展示上一实体的数据。缓存 MUST NOT 持久化账号令牌、配对密钥或官方订阅凭据。

#### Scenario: [mobile-workspace/catalog-cache-isolation] 缓存按电脑隔离

- **WHEN** 用户切换当前电脑后打开项目或模型页
- **THEN** 只读取目标电脑的缓存快照，不展示原电脑的项目、供应商或官方订阅

#### Scenario: [mobile-workspace/catalog-cache-success-only] 失败不覆盖缓存

- **WHEN** 页面已有缓存快照，但本次网络刷新失败
- **THEN** 页面继续展示缓存内容并显示可诊断错误，缓存不被空数据或失败结果覆盖

#### Scenario: [mobile-workspace/providers-cache-first] 供应商列表缓存先行

- **WHEN** 用户打开已有本地缓存的「模型」页
- **THEN** 立即展示缓存中的官方订阅与已添加供应商，并在网络刷新期间显示进行中指示

#### Scenario: [mobile-workspace/provider-detail-cache-first] 供应商详情缓存先行

- **WHEN** 用户打开已有本地缓存的供应商详情
- **THEN** 立即展示缓存的端点、模型与模型可用性，并在网络刷新期间显示进行中指示

### Requirement: 移动端媒体预览手势与播放

移动端预览页面在图片或视频缓存就绪后 MUST 在 AppBar 下方占满剩余内容区并以深色背景沉浸式展示，MUST NOT 局限在固定高度框或内容滚动区内。图片 MUST 支持双指缩放（1x–4x）、双击在 2x 与原始大小间切换、放大后单指拖动；缩放与拖动 MUST 收敛在边界内，切换文件或关闭页面 MUST 重置缩放。视频 MUST 使用原生播放控件，至少支持播放/暂停、进度拖动、静音与全屏，并在应用进入后台时暂停。媒体手势 MUST NOT 阻塞 AppBar 返回、缓存状态或「用系统打开」入口；加载、传输与错误状态 MUST 保持既有可读提示。

#### Scenario: [mobile-workspace/media-preview-immersive] 媒体沉浸式占满内容区

- **WHEN** 预览页面中的图片或视频已完成缓存并可以渲染
- **THEN** 媒体在 AppBar 下方占满剩余内容区并使用深色背景展示，不显示在固定高度框或页面滚动内容内；加载、传输与错误提示仍在原内容区显示

#### Scenario: [mobile-workspace/files-image-zoom] 图片缩放与拖动

- **WHEN** 用户对已展示的图片进行双指捏合、双击或放大后的单指拖动
- **THEN** 图片在 1x–4x 范围内缩放、双击在 2x 与原始大小间切换、放大后可拖动查看细节，拖动与缩放不越出边界；切换文件或关闭页面后恢复原始大小

#### Scenario: [mobile-workspace/files-video-controls] 视频原生控件与全屏

- **WHEN** 用户播放已缓存的视频或使用播放器控件
- **THEN** 视频填满媒体区域并提供原生播放/暂停、进度拖动、静音与全屏；应用进入后台时暂停播放，返回预览后控件与缓存状态保持可用

### Requirement: 聊天本地文件链接预览

手机端会话聊天 MUST 识别助手消息中的本地文件 Markdown 链接（绝对路径、`file://` 与工作区相对路径）以及普通段落中的绝对文件路径，并渲染为可点击的预览入口。`file://` 与绝对路径 MUST 使用当前会话的 `projectPath` 转换为工作区相对路径；相对路径 MUST 以工作区根解析并解码 URL 编码。仅当目标位于工作区内时，MUST 通过既有工作区读取 RPC 加载内容并打开文件预览。协议相对 URL、其它 URL scheme、反斜杠、`.git`/`.agentgo`、无法解码或越出工作区的路径 MUST NOT 调用文件 RPC，越界路径只展示「不在当前工作区」提示。危险 URL scheme MUST NOT 渲染为可点击入口；代码块与内联代码中的路径 MUST NOT 自动识别。

#### Scenario: [mobile-workspace/chat-local-file-link-preview] 手机点击本地链接打开预览

- **WHEN** 助手消息包含指向当前工作区文件的本地链接，用户点击该链接
- **THEN** 手机打开既有文件预览浮层并加载该文件内容（图片/视频使用既有媒体预览）

#### Scenario: [mobile-workspace/chat-local-file-relative-link-preview] 手机点击相对链接打开预览

- **WHEN** 助手消息包含 `[查看成片](videos/%E6%88%90%E7%89%87.mp4)` 工作区相对链接，且目标位于当前会话工作区内
- **THEN** 手机按工作区根解析并解码路径，打开既有文件预览浮层并加载该文件内容

#### Scenario: [mobile-workspace/chat-local-file-path-preview] 手机纯文本路径打开预览

- **WHEN** 助手消息普通段落包含工作区内绝对文件路径，用户点击预览入口
- **THEN** 行为与点击本地链接一致

#### Scenario: [mobile-workspace/chat-local-file-outside-workspace] 工作区外路径不可预览

- **WHEN** 本地链接或路径指向当前会话工作区之外
- **THEN** 手机只提示「不在当前工作区」，不发起文件读取

### Requirement: 预览返回保持聊天滚动位置

手机端打开文件预览浮层后关闭、返回聊天时，MUST 恢复进入预览前的滚动位置；若进入前位于底部则 MUST 继续贴底。

#### Scenario: [mobile-workspace/preview-scroll-restore] 关闭预览恢复滚动位置

- **WHEN** 用户在聊天中滚动到非底部位置并打开文件预览，随后关闭预览
- **THEN** 聊天恢复到进入预览前的滚动位置

### Requirement: 移动端会话上下文窗口进度

移动端 MUST 在会话页 AppBar 右侧（视图选择器左侧）显示当前模型的上下文窗口环形进度；仅当 `usedTokens` 与 `windowTokens` 均有效时显示，否则 MUST 隐藏。点击 MUST 打开详情弹层，展示已用 tokens、窗口 tokens、百分比、剩余 tokens 与当前模型；百分比 MUST 按 `usedTokens / windowTokens` 四舍五入并截断到 0–100。60–84% MUST 使用警告色，≥85% MUST 使用危险色并提示可 `/compact`。切换 Agent 或模型后 MUST 隐藏，直到新 turn 上报。

#### Scenario: [mobile-workspace/context-usage-ring] 显示环形进度

- **WHEN** 会话收到有效的 `contextUsage`
- **THEN** AppBar 在视图选择器左侧显示环形进度，弧长与百分比一致

#### Scenario: [mobile-workspace/context-usage-details] 点击查看详情

- **WHEN** 用户点击环形进度
- **THEN** 打开详情弹层，显示已用/窗口 tokens、百分比、剩余 tokens 与当前模型

#### Scenario: [mobile-workspace/context-usage-levels] 阈值颜色与超限

- **WHEN** 上下文用量为 60–84% 或 ≥85%
- **THEN** 分别使用警告色与危险色；≥85% 显示 `/compact` 提示；used 超过 window 时显示 100%

#### Scenario: [mobile-workspace/context-usage-unavailable] 无数据隐藏

- **WHEN** 没有 `contextUsage`、窗口无效或切换 Agent/模型后尚无新数据
- **THEN** 不显示环形进度，不显示伪造百分比

### Requirement: 移动端添加项目

移动端项目列表 MUST 在当前电脑可用时于 AppBar 右侧提供仅图标 `+` 添加入口；没有当前电脑时 MUST NOT 展示。点击 `+` MUST 打开底部「添加项目」面板，并以当前电脑的用户主目录作为浏览起点。面板 MUST 按层展示所选目录的直接子目录：MUST 只展示目录、MUST 过滤以 `.` 开头的隐藏项、MUST 按名称排序；进入某个子目录时 MUST 只加载该目录一层并 MUST 提供返回上一级。面板 MAY 预取即将进入的下一层以加快点击，但 MUST NOT 一次性递归展开整棵目录树。确认选择时 MUST 以当前展示目录的绝对路径调用 Daemon 登记项目；成功后 MUST 关闭面板并刷新项目列表；读取目录或登记失败 MUST 在面板内显示可诊断错误并保留当前目录。重复添加已登记目录 MUST 返回已有项目，MUST NOT 创建重复记录。

#### Scenario: [mobile-workspace/project-add-entry] 项目列表添加入口

- **WHEN** 当前电脑可用且用户位于项目列表
- **THEN** AppBar 右侧显示 `+` 入口；点击后打开「添加项目」目录浏览面板；没有当前电脑时不显示该入口

#### Scenario: [mobile-workspace/project-add-browse] 逐层浏览目录

- **WHEN** 用户打开「添加项目」面板或点击面板中的某个子目录
- **THEN** 面板只展示该目录的直接子目录（仅目录、过滤隐藏项、按名称排序），不一次性展开更深层级，并可返回上一级

#### Scenario: [mobile-workspace/project-add-confirm] 确认添加项目

- **WHEN** 用户在当前目录点击「选择此目录」
- **THEN** Daemon 以该绝对路径登记项目，面板关闭并刷新项目列表；直接选择已登记目录时复用已有项目

#### Scenario: [mobile-workspace/project-add-error] 目录读取或登记失败

- **WHEN** 目录不可读、路径不是目录或登记请求失败
- **THEN** 面板显示可诊断错误并保留当前浏览位置，不关闭面板

### Requirement: 移动端列表下拉刷新

移动端项目列表与会话列表 MUST 支持下拉刷新。下拉刷新 MUST 重新从当前电脑 Daemon 请求对应数据；会话列表还 MUST 刷新新建会话对话框所需的项目与 Agent 辅助数据。请求成功后 MUST 更新界面与本地缓存；请求失败 MUST 保留已展示内容并显示可诊断错误。刷新期间 MUST 显示与主题一致的进行中指示，结束后 MUST 清除；下拉刷新 MUST NOT 清空列表、MUST NOT 显示空态或骨架屏。两个列表 MUST 复用同一刷新组件，指示器颜色 MUST 与主题中性灰一致。下拉刷新 MUST NOT 与 AppBar 的后台刷新指示重复显示。

#### Scenario: [mobile-workspace/project-list-pull-refresh] 项目列表下拉刷新

- **WHEN** 用户在项目列表下拉
- **THEN** 重新请求当前电脑的项目列表并更新界面与缓存；失败时保留原项目并显示可诊断错误

#### Scenario: [mobile-workspace/session-list-pull-refresh] 会话列表下拉刷新

- **WHEN** 用户在会话列表下拉
- **THEN** 重新同步会话并刷新项目与 Agent 辅助数据；推送触发的同步仍可正常进行

#### Scenario: [mobile-workspace/list-pull-refresh-style] 下拉刷新样式统一

- **WHEN** 项目列表或会话列表显示下拉刷新指示
- **THEN** 两个列表使用同一刷新组件与主题中性灰指示器，且不触发 AppBar 的同步指示

### Requirement: 手机端运行中发送消息（Steering）

当会话 running/pending、当前 Agent 声明 steering、输入框存在非空普通文本时，手机端 MUST 在 composer 原位显示发送按钮，点击 MUST 通过 `steer_turn` 把消息注入当前 turn，MUST NOT 调用 `start_turn`；成功后 MUST 清空输入、把消息显示在 transcript 中、保持 turn 标识与会话状态，并在输入清空后使按钮回到中断。steering 失败 MUST 恢复输入、移除乐观消息并显示可读错误，MUST NOT 静默丢弃。输入以 `/` 开头时 MUST NOT 注入；存在待发图片时 MUST NOT 注入，按「运行中带附件发送排队」处理。running 但 active turn 尚处于 starting 窗口（active turn 未知）时 MUST NOT 提供 steering 发送入口。pending 时注入 MUST NOT 响应或取消未决权限请求。

#### Scenario: [mobile-workspace/composer-steer] 运行中输入切换为发送并注入

- **WHEN** 会话 running，Agent 声明 steering，用户输入普通文本并点击发送
- **THEN** 调用 `steer_turn` 且不调用 `start_turn`；输入清空，消息立即出现在 transcript，turn 继续运行，按钮因输入为空回到中断

#### Scenario: [mobile-workspace/composer-steer-unsupported] 不支持时保持中断

- **WHEN** 会话 running，Agent 未声明 steering，用户输入普通文本
- **THEN** composer 仍显示中断按钮且不提供发送入口；点击仍中断当前 turn；不调用 `steer_turn`，输入保留

#### Scenario: [mobile-workspace/composer-steer-failure] 注入失败恢复草稿

- **WHEN** steering 请求被拒绝或调用失败
- **THEN** 移除该条乐观消息、恢复输入草稿并显示可读错误，turn 状态不变

#### Scenario: [mobile-workspace/composer-steer-pending] 权限等待中注入

- **WHEN** 会话 pending，Agent 声明 steering，用户输入普通文本并发送
- **THEN** 调用 `steer_turn`，消息出现在 transcript，权限卡片保持待处理，会话仍为 pending

### Requirement: 移动端运行中追加失败的恢复

当 `steer_turn` 以 `steering_not_delivered` 失败时，移动端 MUST 移除对应乐观用户消息、恢复草稿，并显示本地化的“本轮已结束，消息未发送”提示；MUST NOT 保留重复的用户气泡，MUST NOT 改变 turn 状态。

#### Scenario: [mobile-workspace/composer-steer-turn-ended] 本轮结束时回滚追加

- **WHEN** 用户在运行中发送消息，但 Daemon 以 `steering_not_delivered` 拒绝
- **THEN** 乐观消息被移除，草稿恢复，界面提示本轮已结束且消息未发送

### Requirement: 运行中带附件发送排队

会话 running/pending 时，若 composer 存在待发图片，手机端 MUST 将用户发送的文本与已就绪图片作为一条排队项加入该会话的本地 FIFO 队列，MUST NOT 调用 `steer_turn` 或 `start_turn`，MUST NOT 提示图片不支持运行中发送；图片尚未就绪时 MUST NOT 入队且发送入口 MUST 禁用。入队后 MUST 清空输入与待发图片，并在输入区显示排队项（文本、附件缩略图、“本轮结束后发送”标记与移除入口）。纯文本 steering 行为不变；以 `/` 开头且带附件的输入 MUST 按斜杠命令限制处理，MUST NOT 入队。队列非空时其他手动发送 MUST 追加到队尾以保持顺序。

当前 turn 进入 completed、不存在 active turn、连接在线且模型可发送时，手机端 MUST 按 FIFO 自动以正常 `start_turn` 流程发送队首（携带文本与 `attachment_ids`），成功后移出队列并显示乐观用户消息；同一时刻 MUST 最多发送一条，后续项等待下一轮结束。自动发送失败时 MUST 恢复队首到队列、移除乐观消息、保留可重试入口并显示可读错误，MUST NOT 静默丢弃。会话 ended 时 MUST NOT 自动发送并 MUST 提示。队列 MUST 保存在设备本地草稿存储，会话切换或应用重启后恢复；排队 MUST NOT 跨设备同步。

#### Scenario: [mobile-workspace/queued-attachment-flush] 本轮结束后自动发送

- **WHEN** 会话 running，composer 存在已就绪图片与文本，用户点击发送；随后当前 turn 完成
- **THEN** 运行中不调用 `steer_turn`/`start_turn`，显示排队项并清空输入与待发图片；turn 完成后自动调用 `start_turn` 发送队首文本与 `attachment_ids`，成功后移除排队项

#### Scenario: [mobile-workspace/queued-attachment-failure] 自动发送失败保留并重试

- **WHEN** 排队项在当前 turn 完成后自动 `start_turn` 失败
- **THEN** 乐观用户消息被移除，排队项恢复并显示可读错误与重试入口；用户重试后再次调用 `start_turn`，成功后移除排队项

#### Scenario: [mobile-workspace/queued-attachment-persist] 加载已保存的排队消息

- **WHEN** 本地草稿存储已保存某会话的排队项，用户重新打开该会话且当前 turn 已完成
- **THEN** 读取并显示排队项，随后自动调用 `start_turn` 发送该排队项

### Requirement: 移动端预览传输进度

移动端工作区文件与变更预览在需要文件存储中转时 MUST 显示覆盖 Daemon 上传与手机下载两个阶段的传输进度。Daemon MUST 接受可选的 `transfer_id`，并在该标识存在时于上传阶段推送绑定该标识的瞬时进度事件；进度事件 MUST NOT 进入 durable 事件流、MUST NOT 推进会话游标。`stage_workspace_content` 响应 MUST 标记本次是否实际发生上传。

手机 MUST 只接受与当前预览中转标识匹配、且属于当前会话的进度事件，MUST 丢弃过期或未知标识的事件。发生上传时，上传阶段 MUST 映射到总进度的 0–50%，下载阶段 MUST 映射到 50–100%；未发生上传时，下载阶段 MUST 独占 0–100%。尚未收到任何真实字节进度时 MUST 显示不确定的传输中状态，MUST NOT 以固定的 0% 冒充进度。已显示的百分比 MUST NOT 因迟到或乱序的上传事件而回落。中转失败或超时后 MUST 清除该次进度并显示可重试错误；重试 MUST 使用新的中转标识。

#### Scenario: [mobile-workspace/preview-upload-progress] 上传阶段纳入传输进度

- **WHEN** 用户打开一个需要 Daemon 先上传到文件存储的大文件或变更
- **THEN** 预览页先显示不确定的传输中状态，随后显示持续上升的上传进度；上传完成后总进度约为 50%，下载完成后达到 100% 并显示已缓存

#### Scenario: [mobile-workspace/preview-upload-skipped] 对象已存在时下载独占进度

- **WHEN** 用户打开的文件内容已在文件存储中存在且无需重新上传
- **THEN** 预览页不显示上传阶段，下载进度从 0% 直接映射到 100%

#### Scenario: [mobile-workspace/preview-progress-isolation] 过期进度事件被忽略

- **WHEN** 手机收到不属于当前预览中转标识或不属于当前会话的传输进度事件，或在下载阶段收到迟到的上传进度
- **THEN** 预览页的百分比与阶段保持不变，事件不进入 transcript

### Requirement: 移动端语言设置

移动端设置「通用」MUST 提供「跟随系统」「简体中文」「English」三种语言选择。默认 MUST 为「跟随系统」：系统语言为中文时使用简体中文，其他系统语言使用 English；无法读取系统语言时使用简体中文。用户手动选择 MUST 持久化并在重启后保留，MUST 覆盖系统语言；退出登录 MUST NOT 清除语言偏好。语言切换 MUST 立即应用到全部移动端用户可见文案（导航、设置、页面、对话框、状态、错误与无障碍名称），MUST NOT 需要重启。

#### Scenario: [mobile-workspace/language-switch] 切换语言立即生效

- **WHEN** 用户在设置「通用」选择 English 或简体中文
- **THEN** 选中项更新，底栏、设置列表与当前页面文案立即切换为所选语言

#### Scenario: [mobile-workspace/language-persist] 语言偏好持久化

- **WHEN** 用户手动选择 English 后重启应用或退出登录再登录
- **THEN** 应用仍以 English 展示，语言偏好不被重置

#### Scenario: [mobile-workspace/language-follow-system] 跟随系统语言

- **WHEN** 语言偏好为「跟随系统」且系统语言为中文或非中文
- **THEN** 分别使用简体中文或 English；无法读取系统语言时使用简体中文

### Requirement: 移动端导入入口

移动端会话 Tab 的一级列表 AppBar 与项目详情 AppBar MUST 各提供导入入口，且只在存在当前电脑时展示。项目 Tab 的一级列表 AppBar MUST NOT 提供导入入口。两处入口 MUST 打开同一个导入面板。

#### Scenario: [mobile-workspace/import-entry-sessions] 会话页导入入口

- **WHEN** 用户在有当前电脑的会话列表点击导入图标
- **THEN** 打开导入面板并请求已安装 Agent 列表

#### Scenario: [mobile-workspace/import-entry-project-detail] 项目详情导入入口

- **WHEN** 用户在有当前电脑的项目详情点击导入图标
- **THEN** 打开同一个导入面板并请求已安装 Agent 列表

#### Scenario: [mobile-workspace/import-entry-project-list] 项目列表无导入入口

- **WHEN** 用户在有当前电脑的项目列表查看 AppBar
- **THEN** AppBar 不显示导入入口

### Requirement: 移动端项目内导入

从项目详情打开导入面板时，用户选择可导入的 Agent 后，面板 MUST 直接展示与该 AgentGo 项目对应的原生项目的会话，MUST NOT 展示原生项目选择步骤。对应原生项目 MUST 由 Daemon 按已登记项目匹配；客户端 MUST 校验返回项目的已登记项目 ID 与当前项目一致，MUST NOT 展示未匹配项目，未直接命中时 MAY 分页查找。项目内导入的步骤 MUST 为 Agent 与会话两步，返回 MUST 从会话回到 Agent 选择。当前项目在该 Agent 下没有原生项目时，面板 MUST 显示没有可导入会话的空状态，MUST NOT 回退到原生项目选择。加载失败 MUST 在面板内显示可诊断错误并允许重试。从会话列表打开导入面板 MUST 保持 Agent → 原生项目 → 会话三步流程。

#### Scenario: [mobile-workspace/import-project-scoped] 直接列当前项目会话

- **WHEN** 用户从项目详情打开导入面板并选择可导入 Agent
- **THEN** 面板直接显示当前项目对应原生项目的会话，不显示原生项目列表，步骤显示为两步

#### Scenario: [mobile-workspace/import-project-no-match] 当前项目无原生会话

- **WHEN** 用户选择的 Agent 下没有对应当前 AgentGo 项目的原生项目
- **THEN** 面板显示没有可导入会话的空状态，并可返回重新选择 Agent

### Requirement: 移动端分步分页拉取

导入面板 MUST 分步拉取：先 `list_import_agents`，选中 Agent 后分页拉取项目，选中项目后分页拉取会话。项目与会话 MUST NOT 一次全量下发；每次请求 MUST 只取一页。滚动接近列表底部时 MUST 自动加载下一页，列表 MUST NOT 提供可点击的「加载更多」入口。

#### Scenario: [mobile-workspace/import-stepwise-fetch] 分步请求

- **WHEN** 打开导入面板
- **THEN** 只请求 Agent 列表；在用户选择 Agent 前不请求项目，在选择项目前不请求会话

#### Scenario: [mobile-workspace/import-paging] 分页加载

- **WHEN** 用户加载更多项目或会话
- **THEN** 面板用上一页返回的游标请求下一页并追加结果，不重复已有项

#### Scenario: [mobile-workspace/import-auto-load] 滚动自动加载

- **WHEN** 用户滚动项目或会话列表接近底部
- **THEN** 面板自动用游标请求下一页并追加结果；列表不提供可点击的「加载更多」入口

### Requirement: 移动端导入成功与失败

已导入会话 MUST 显示标记且不可再次导入。面板 MUST 说明导入后继续对话会新建原生会话、不占用也不修改原 CLI 会话。导入成功 MUST 关闭面板并打开导入的会话，同时刷新会话与项目列表；失败 MUST 保留面板并展示错误。

#### Scenario: [mobile-workspace/import-new-session] 新建会话说明

- **WHEN** 用户打开导入面板
- **THEN** 面板展示「导入后继续对话会新建原生会话，不占用原 CLI 会话」的说明

#### Scenario: [mobile-workspace/import-success] 导入成功

- **WHEN** 用户在面板中选择一条未导入会话并确认导入
- **THEN** 面板关闭并打开该会话；会话列表与项目列表随后刷新

#### Scenario: [mobile-workspace/import-failure] 导入失败

- **WHEN** 导入请求失败
- **THEN** 面板保持打开并展示可诊断错误

### Requirement: 移动端导入面板呈现

会话列表 AppBar 的操作区 MUST 依次展示处理文件、新建会话与导入入口。导入面板的 Agent 步骤 MUST 只展示 Agent 名称；不可导入时 MUST 展示原因，且 MUST NOT 展示 CLI 版本。Agent 名称 MUST 在列表项内垂直居中。底部导入操作 MUST 只在会话步骤展示。

#### Scenario: [mobile-workspace/import-entry-order] AppBar 操作顺序

- **WHEN** 用户处于存在当前电脑的会话列表
- **THEN** AppBar 操作区依次为处理文件、新建会话、导入

#### Scenario: [mobile-workspace/import-agent-version] Agent 列表不显示版本

- **WHEN** 用户打开导入面板并处于 Agent 步骤
- **THEN** Agent 行只显示名称并在列表项内垂直居中；不可导入的 Agent 显示不可导入原因，不显示 CLI 版本

#### Scenario: [mobile-workspace/import-action-step] 导入操作仅在会话步骤展示

- **WHEN** 用户处于 Agent 或项目步骤并进入会话步骤
- **THEN** 只有会话步骤展示底部导入操作，前两步不展示

### Requirement: 运行中注入的用户消息带标记

移动端 MUST 在运行中注入（steering）的用户消息上显示可读的「运行中追加」标记，MUST 与普通新 turn 的用户消息区分；标记 MUST NOT 出现在普通用户消息或本地命令上，乐观项回滚后 MUST NOT 留下标记。标记为展示元数据，MUST NOT 改变消息内容、顺序或 turn 语义。

#### Scenario: [mobile-workspace/steered-user-marker] 注入消息显示标记

- **WHEN** 用户在 running 会话中注入一条普通文本消息，且该消息出现在 transcript 中（乐观项或 durable 行）
- **THEN** 该用户消息显示「运行中追加」标记，其他用户消息不显示

### Requirement: 移动端计划审批卡片

手机 SessionScreen 收到 `plan.approval.requested` 时 MUST 显示独立的计划审批卡，包含计划正文、适配器声明的选项、可得上下文用量与处理中/错误状态；MUST NOT 复用通用权限卡的允许/拒绝语义。选项 MUST 按声明顺序渲染；feedback 选项 MUST 提供文本输入并在非空时提交；已知 id 使用本地化文案，未知 id 回退 label 或 id。提交 MUST 通过中继 `respond_plan_approval`；resolved 后 MUST 禁用卡片并显示结果，失败 MUST 保留可重试状态。计划审批卡 MUST 作为 transcript 条目按事件顺序渲染，MUST NOT 固定追加在 transcript 末尾；resolved 后 MUST 保留在原位置并显示用户选择的选项文案。

#### Scenario: [mobile-workspace/plan-card] 展示计划与选项

- **WHEN** 手机端收到计划审批请求
- **THEN** 会话页显示计划正文、声明选项与可得的上下文用量，不显示普通权限允许/拒绝按钮

#### Scenario: [mobile-workspace/plan-card-order] 计划卡按事件顺序出现

- **WHEN** 计划请求事件之后同一 turn 还有执行输出，随后收到 resolved
- **THEN** 计划卡位于后续输出之前、turn 摘要之前，只有一张卡，resolved 后仍在原位置

#### Scenario: [mobile-workspace/plan-accept-edits-label] auto 不可用时的回退选项

- **WHEN** 计划审批的第一项 id 为 accept_edits
- **THEN** 手机端显示本地化“是，自动接受编辑”，选项按声明顺序渲染，feedback 仍是可选中的第三项

#### Scenario: [mobile-workspace/plan-feedback] 反馈输入与提交

- **WHEN** 用户选择 feedback 选项并输入文本
- **THEN** 手机端通过 `respond_plan_approval` 提交该文本，空文本不提交；resolved 后显示所选反馈选项与反馈文本

#### Scenario: [mobile-workspace/plan-card-resolved] 已处理后禁用

- **WHEN** 手机端收到该审批的 resolved 事件
- **THEN** 卡片在原位置显示用户选择的选项文案并禁用选项；superseded/canceled/error 显示对应状态，不显示成功

#### Scenario: [mobile-workspace/plan-card-reconnect] 重连恢复计划卡

- **WHEN** 审批 pending 时手机端断线并重连
- **THEN** 计划卡与选项恢复可响应，不重复显示多张卡片

### Requirement: 移动会话列表 Git 分支状态与刷新

移动端主会话列表与项目详情会话标签 MUST 在 `MobileSession` 携带 Git 状态且存在分支名时，用副行分支名的背景色表达状态：`uncommitted` 使用警示色背景，`unmerged` 使用强调色背景，标签文字 MUST 使用高对比前景色。MUST NOT 展示行尾 Git 状态圆点；MUST NOT 带常驻可见的 Git 状态文字；卡片可访问名称 MUST 包含「未提交」或「未合并」及对应数量。状态缺失（干净、无新增提交、已合并、非 Git、探测失败）时 MUST NOT 给分支名加状态背景，且不显示占位。项目详情会话行 MUST 展示会话分支名。下拉刷新 MUST 在增量目录同步后请求一次全量 `list_sessions`，更新可见列表的 Git 状态并写回本地会话缓存；写回 MUST NOT 推进目录同步游标。缓存恢复时 MAY 显示最近一次同步到的状态，直到下次同步更新。会话执行状态 MUST 只通过状态分组标题表达，MUST NOT 在会话行内重复展示。

#### Scenario: [mobile-workspace/session-git-dot] 以分支名背景色展示未提交与未合并

- **WHEN** `MobileSession` 携带 `uncommitted` 或 `unmerged`
- **THEN** 主列表与项目详情会话行的分支名显示对应颜色的状态背景与高对比文字，不显示行尾圆点，界面不出现「未提交」「未合并」文字，读屏可访问名称包含状态与数量

#### Scenario: [mobile-workspace/session-git-dot-absent] 无状态不加分支背景

- **WHEN** 会话干净、无新增提交、已合并、非 Git 或探测失败
- **THEN** 分支名保持普通文本，不显示状态背景，也不显示占位或行尾圆点

#### Scenario: [mobile-workspace/session-git-dot-project-detail] 项目详情同时展示分支状态与执行状态

- **WHEN** 用户打开项目详情的会话标签且会话同时有 Git 状态与不同的会话执行状态
- **THEN** 会话行展示带状态背景色的分支名，不显示行尾圆点，会话执行状态只由所属分组标题表达，读屏可访问名称包含 Git 状态与数量且不重复会话执行状态

#### Scenario: [mobile-workspace/session-git-refresh] 下拉刷新更新并写回缓存

- **WHEN** `session.updated` 事件或动作响应缺少 `git_branch`，随后列表轮询或窗口聚焦返回全量快照
- **THEN** 缺少字段时保留上一次已知分支；全量快照按新值更新或清除分支

### Requirement: 手机会话输入框随内容增高并限制为 10 行

手机会话页 composer 多行输入框 MUST 随输入内容自动增高：输入单行时保持单行最小高度（44px），多行时随内容增高；最大高度 MUST 为 10 行（行高 24px × 10 加上下内边距 12px，共 252px）。输入内容超过 10 行时输入框高度 MUST 保持 10 行上限并在输入框内滚动，MUST NOT 继续撑高 composer。自动增高 MUST NOT 改变发送/中断按钮、附件入口与斜杠命令面板的既有行为。

#### Scenario: [mobile-workspace/composer-input-grow-to-ten-lines] 输入框随内容增高至 10 行封顶

- **WHEN** 用户在手机会话页 composer 输入 1 行、多行直至超过 10 行文本
- **THEN** 输入框在 1 行时为单行最小高度（44px），多行时随内容增高；达到 10 行时高度为 252px，继续输入时高度不再增长，超出内容在输入框内滚动

### Requirement: 陈旧缓存打开会话优先最新窗口

移动端打开会话时，若本地事件缓存游标落后于会话最新 `lastSeq`，MUST 优先按 `before_seq = lastSeq + 1` 反向请求最新一页并立即以其替换当前 transcript 与本地缓存窗口；MUST NOT 从旧缓存游标按 `after_seq` 顺序分页补齐全部增量，MUST NOT 让首屏从旧缓存窗口逐步向下加载。缓存已覆盖会话最新 `lastSeq` 时 MAY 直接渲染缓存。更早历史 MUST 继续按 `before_seq` 按需加载；替换后的缓存 MUST NOT 保留旧窗口与最新页之间的不连续区间。

#### Scenario: [mobile-workspace/transcript-stale-cache-latest-window] 落后缓存直接加载最新窗口

- **WHEN** 本地缓存停留在会话旧历史窗口，而会话最新 `lastSeq` 已前进
- **THEN** 打开会话只反向请求最新一页并立即替换视图与缓存窗口，首屏显示最新消息；不发起从旧游标 `after_seq` 逐页补齐的请求

### Requirement: 移动端事件拉取有界自适应分页

移动端通过 `list_session_events` 补齐 durable 历史或新事件时，无论本地缓存是否可用，MUST 使用有界自适应小页：初始页不超过 20 条，单次请求不超过 50 条，并根据响应字节大小收缩或放大下一页；MUST NOT 在无缓存回退路径请求固定 500 条等大页，避免多 MB 事件合并成超大响应帧导致中继断线与加载失败。

#### Scenario: [mobile-workspace/transcript-event-page-budget] 无缓存路径同样使用有界自适应分页

- **WHEN** 本地会话缓存尚未就绪或不可用，移动端需要按游标拉取 durable 事件
- **THEN** 每页请求事件数不超过 50 条并按响应大小自适应调整，不发起固定 500 条的大页请求；返回事件仍按游标完整应用

### Requirement: 移动端会话列表项 Agent 品牌标记

移动端会话列表与项目详情会话行的 Agent 标记 MUST 使用品牌实底样式：以该 Agent 的官方品牌色作为圆角实底底色，品牌字形 MUST 使用白色前景，描边 MUST 为品牌色轻微加深。OpenCode 无官方彩色品牌色，MUST 使用青绿 `#0F9D8A` 作为实底色。未知 Agent 没有官方品牌标记时 MUST 保留中性色字母回退。图标尺寸、圆角、列表项行高与文字层级 MUST 保持不变；列表项 Agent 标记 MUST 随会话当前 Agent 变化。复用同一 Agent 标记的移动端入口 MUST 保持相同样式。

#### Scenario: [mobile-workspace/session-list-agent-mark] 品牌实底 Agent 标记

- **WHEN** 用户打开移动端会话列表或项目详情，且会话 Agent 为 Claude、Codex、DeepSeek、Gemini、Kimi、Qwen 或 OpenCode
- **THEN** 会话行的 Agent 标记显示对应品牌实底与白色字形（OpenCode 使用 `#0F9D8A` 实底），图标尺寸与卡片布局不变

#### Scenario: [mobile-workspace/session-list-agent-mark-fallback] 未知 Agent 中性回退

- **WHEN** 会话的 Agent 没有官方品牌标记
- **THEN** 会话行保留中性色字母回退，不显示空白图标或品牌实底

### Requirement: 会话草稿按会话保留

手机会话页 MUST 为每个可访问会话在本机保留尚未发送的输入文字和待发送图片，MUST NOT 把它们同步到服务端。用户离开会话页或退出应用后再次打开同一会话时，文字 MUST 原样恢复（包括首尾空白），图片 MUST 使用应用本机保存的副本恢复显示并可继续发送；应用重启后 MUST 同样恢复。不同会话、不同访问账号范围的草稿 MUST 互不混用，打开一个会话 MUST NOT 显示另一个会话的文字或图片。图片必须在本机副本保存成功后才成为草稿；本机图片损坏或缺失时 MUST 保留文字并忽略该图片，MUST NOT 因此丢失整份草稿。

#### Scenario: [mobile-workspace/draft-return-text] 返回会话恢复文字

- **WHEN** 用户在一个会话输入文字但不发送，离开会话页后再次打开该会话
- **THEN** 输入框恢复刚才的文字，包括原本的首尾空白；另一个会话的输入框不出现这段文字

#### Scenario: [mobile-workspace/draft-restart-text] 重启后恢复文字

- **WHEN** 用户输入文字但不发送，退出并重新启动应用后打开同一会话
- **THEN** 输入框恢复该文字

#### Scenario: [mobile-workspace/draft-images] 待发送图片随草稿保留

- **WHEN** 用户添加图片但不发送，离开后重新打开会话或重启应用
- **THEN** 图片从本机副本恢复显示并继续完成发送所需的上传；服务端上传尚未完成或原上传结果已不可用时 MUST 从本机副本重新上传，MUST NOT 要求用户重新选图

#### Scenario: [mobile-workspace/draft-image-missing] 本机图片缺失不影响文字

- **WHEN** 会话草稿的文字对应图片的本机副本已不存在或无法读取
- **THEN** 文字照常恢复，缺失的图片不显示且不导致草稿加载失败

### Requirement: 会话草稿随提交清除或恢复

手机会话页 MUST 在用户提交消息且通过本地发送校验后立即从输入区清空本次文字和图片。服务端确认接收后，本次提交的内容 MUST NOT 再作为草稿出现；发送失败时，本次提交中尚未被用户新输入内容取代的文字或图片 MUST 恢复到草稿并再次保存。用户提交后又输入的文字或新加的图片 MUST 保留，MUST NOT 被成功清理或失败恢复删除或覆盖。用户移除图片或本次图片随提交成功后，其本机副本 MUST 被清理。

#### Scenario: [mobile-workspace/draft-send-success] 发送成功后不残留草稿

- **WHEN** 用户带着文字和图片发送成功，随后离开并重新打开或重启应用后打开会话
- **THEN** 输入框为空且不出现刚才的图片，本机图片副本被清理

#### Scenario: [mobile-workspace/draft-send-failure] 发送失败恢复草稿

- **WHEN** 用户带着文字和图片提交，服务端未接受且用户没有重新输入或添加内容
- **THEN** 文字和图片恢复到输入区；离开后再次打开仍能看到

#### Scenario: [mobile-workspace/draft-newer-input] 失败恢复不覆盖新输入

- **WHEN** 用户提交后、结果返回前又输入了新文字或添加了新图片，随后原提交失败
- **THEN** 新内容保留且不被原提交的内容覆盖；未被取代的原内容按对应文字/图片分别恢复

#### Scenario: [mobile-workspace/draft-remove-image] 移除图片清理本机内容

- **WHEN** 用户从草稿中移除一张图片，且随后重新打开会话或重启应用
- **THEN** 该图片不再恢复，其本机副本已删除，其余草稿内容保留

### Requirement: 手机端发送失败的工作目录不可用提示

当 `start_turn` 因会话工作目录不可用被拒绝时，手机端 MUST 恢复本次提交的输入与草稿、移除乐观消息，并显示按当前语言本地化且包含绝对路径与恢复建议的工作目录不可用错误；MUST NOT 显示 `failed_precondition` 原始前缀或 provider 的启动失败文案。

#### Scenario: [mobile-workspace/start-turn-workspace-unavailable] 工作目录不可用提示

- **WHEN** 会话绑定的项目目录已被移动或删除，用户在手机端发送消息
- **THEN** 乐观消息被移除，输入与草稿恢复，提示显示当前语言的「工作目录不可用」标题、目录绝对路径与恢复建议，且不包含 `failed_precondition` 或 `codex app-server is not running`

### Requirement: 移动端运行状态行

移动端会话页的运行状态行 MUST 是固定在输入区上方、滚动区外的单行，展示逐帧星号、固定文案「思考中」与括号内元信息。逐帧星号 MUST 位于固定宽度槽位并在槽位内居中，槽位宽度 MUST 与移动端 transcript 标记列一致，星号帧切换 MUST NOT 改变「思考中」与元信息的水平位置。元信息顺序 MUST 为整秒耗时、`↓ {tokens} tokens`（缺失或为 0 时省略）与阶段标签（`思考了 Ns`，思考时长不可得或正文流式输出时省略）；MUST NOT 展示工具文案、命令预览、动词轮换或 esc 提示。耗时 MUST 从 `turn.started` 起算并至少每秒更新；数据 MUST 来自现有 live 事件与 turn 元数据。turn 完成、失败、取消、等待权限或计划审批时 MUST 隐藏状态行。移动端 MUST NOT 显示三点呼吸动画。

#### Scenario: [mobile-workspace/running-status-line] 固定单行状态行

- **WHEN** turn 运行中且当前 turn 已有用户消息
- **THEN** 输入区上方显示一行星号、「思考中」与 `(耗时 · ↓ tokens tokens · 阶段标签)`，顺序固定，词表不轮换

#### Scenario: [mobile-workspace/running-status-pinned] 固定在滚动区外

- **WHEN** 用户向上滚动对话，或 turn 完成、失败、取消、等待权限/计划审批
- **THEN** 滚动时状态行仍固定在输入区上方；满足隐藏条件时状态行隐藏

#### Scenario: [mobile-workspace/running-status-stable] 星号轮转时文字位置不变

- **WHEN** 运行状态行中的星号在相邻帧之间切换
- **THEN** 星号只在固定宽度槽位内改变字形，「思考中」与括号内元信息的水平位置保持不变

### Requirement: 移动端显示工具调用块偏好

移动设置「通用」分组 MUST 提供「显示工具调用块」开关，默认关闭。开关状态 MUST 作为设备本地偏好持久化，MUST NOT 写入 Daemon 或服务端。开关变化 MUST 立即作用于当前及后续会话：关闭时命令/编辑折叠在过程组摘要中，开启时命令/编辑作为单独工具块展示且默认折叠；读/搜索始终折叠为摘要。

#### Scenario: [mobile-workspace/settings-tool-blocks] 显示工具调用块偏好持久化

- **WHEN** 用户在设置「通用」分组关闭「显示工具调用块」并重启移动端
- **THEN** 开关保持关闭，会话使用过程组合并模式；重新开启后命令/编辑显示为单独折叠的工具块

#### Scenario: [mobile-workspace/settings-tool-blocks-live] 开关立即生效

- **WHEN** 用户在已打开会话时切换「显示工具调用块」
- **THEN** 当前会话 transcript 立即按新设置重新分组，无需重启或重新打开会话

### Requirement: 移动端工具活动块与摘要行状态

没有摘要父行或位于展开摘要内的进行中工具 MUST 以活动块展示：命令类标题 MUST 优先使用 `input.description`，缺失时回退本地化动作短语，下一行 MUST 以 `└ $` 展示单行命令预览；MUST NOT 显示工具名头部、转圈标记或独立运行行。折叠摘要 MUST NOT 渲染独立的运行中子活动行；存在进行中成员时摘要行 MUST 在原地显示位于动作标题左侧固定槽位中的进行中标记 `✻`、动作标题与命令预览；全部成员结束后保留槽位并在同一文本列原地切换为完成摘要，折叠态 MUST NOT 显示结果预览行（读/搜索摘要与过程组均不保留最近完成工具的结果预览）。

#### Scenario: [mobile-workspace/tool-activity-block] 动作标题与命令预览

- **WHEN** 独立或展开后的运行中工具为带 `description` 的命令，随后为不带描述的命令或其他工具
- **THEN** 活动块以描述为标题并显示 `└ $ command`；无描述时使用本地化动作短语，其他工具只显示标题

#### Scenario: [mobile-workspace/tool-summary-in-place] 摘要行原地更新

- **WHEN** 读/搜索或过程组出现运行中工具随后完成
- **THEN** 运行中在摘要行左侧固定槽位显示进行中标记 `✻`，其后显示活动标题与命令预览，右侧保留 `▸` 展开三角；完成后保留同一槽位并在相同标题列显示摘要计数/失败，右侧保留 `▸` 展开三角；读/搜索摘要与过程组完成后折叠态均不显示结果预览行；折叠态不出现运行中子行或逐条已完成工具

### Requirement: 手机文档附件

手机聊天加号 MUST 提供选择文件入口。文档 MUST 与图片共用每轮四个、单件 100 MiB 的限制和加密分块传输，遵守会话归属与重试规则。手机 MUST 分块读取和发送文件。消息和待发送区 MUST 将文档及超过 10 MiB 的图片展示为带文件名的附件，不自动读取整份文件生成预览。

#### Scenario: [mobile-workspace/document-compose] 混合附件
- **WHEN** 用户选择图片及文档并发送
- **THEN** 发送前可移除文档，成功后会话中展示文件名且图片仍可预览

### Requirement: 移动端文件预览路径操作

移动端 MUST 在工作区文件预览中提供复制路径和发送到当前会话，保留原有的系统分享和打开能力。路径 MUST 来自当前会话工作区，优先使用电脑端绝对路径，缺少工作区根目录时使用相对路径，MUST NOT 使用手机本地缓存地址。目录、变更差异和不可读取的文件不展示文件操作。路径操作 MUST NOT 触发文件下载、上传或发起会话轮次。

#### Scenario: [mobile-workspace/preview-copy-path] 复制原文件路径

- **WHEN** 用户在文件预览中选择复制路径
- **THEN** 剪贴板写入该文件在电脑上的路径，显示成功或失败反馈，保留预览和草稿

#### Scenario: [mobile-workspace/preview-send-path] 发送文件路径到当前会话

- **WHEN** 用户在文件预览中选择发送到当前会话
- **THEN** 返回来源会话的聊天页，在保留草稿文字和附件的基础上插入路径并聚焦输入框，由用户决定何时发送
