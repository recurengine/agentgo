# desktop-chat Specification

## Purpose

定义桌面会话页的外部行为：会话列表与创建、消息流、底部工具栏切换规则、权限确认、中断以及变更/文件标签。

## Requirements

### Requirement: 消息流式展示

桌面端 MUST 展示用户消息、助手增量与最终结果，并以事件作为最终状态；流式过程中 MUST 保持可读的增量更新。

#### Scenario: [desktop-chat/streaming] 增量与完成

- **WHEN** 会话运行一个 turn
- **THEN** 助手消息随 `turn.delta` 增量更新，`turn.completed` 后显示最终内容与 usage

### Requirement: 会话消息滚动跟随

桌面会话页 MUST 将 transcript 视为可跟随底部的滚动区域：当用户位于距底部阈值内时，新增消息与流式增量 MUST 自动滚动到底部；当用户离开底部后，新内容 MUST NOT 改变当前滚动位置；用户发送消息时 MUST 无条件定位到底部。打开或切换会话时 MUST 定位到最新消息（底部）。虚拟化列表测量导致的内容高度增长与其他布局引发的滚动事件 MUST NOT 被判定为用户离开底部；只有用户主动上翻（滚动位置相对上次观测下降）并离开底部阈值时才清除跟随意图。用户上翻离开底部阈值后，MUST 在底部输入框上方展示悬浮的「回到底部」按钮；点击 MUST 立即定位到最新消息并隐藏；回到阈值内 MUST 隐藏。该按钮 MUST NOT 遮挡输入框。

#### Scenario: [desktop-chat/auto-scroll-follow] 底部跟随新消息

- **WHEN** 用户停留在 transcript 底部（阈值内）且新消息或流式增量到达
- **THEN** 列表自动滚动到底部，保持最新内容可见

#### Scenario: [desktop-chat/auto-scroll-hold] 离开底部保持位置

- **WHEN** 用户向上滚动离开底部后新消息到达
- **THEN** 列表保持当前滚动位置，不自动跳到底部

#### Scenario: [desktop-chat/auto-scroll-send] 发送消息定位底部

- **WHEN** 用户发送一条消息（即使此前已向上离开底部）
- **THEN** transcript 自动滚动到底部显示新消息

#### Scenario: [desktop-chat/auto-scroll-open] 打开会话定位底部

- **WHEN** 用户打开或切换到已有历史的会话
- **THEN** transcript 定位到最新消息（底部）

#### Scenario: [desktop-chat/auto-scroll-measurement-growth] 测量增长保持底部跟随

- **WHEN** 超长会话打开后虚拟化列表测量行高使内容高度增长，浏览器在重新贴底前派发旧位置的滚动事件
- **THEN** 列表仍保持底部跟随并最终定位到最新消息，不因布局滚动事件清除跟随意图

#### Scenario: [desktop-chat/auto-scroll-bottom-button] 上翻显示回到底部按钮

- **WHEN** 用户上翻离开底部阈值
- **THEN** 底部输入框上方出现悬浮的「回到底部」按钮；点击后立即定位到最新消息并隐藏按钮；滚回底部后按钮同样隐藏

### Requirement: 工作指示位于用户消息之后

桌面会话页在 turn 为 running 且当前 turn 的用户消息尚未出现时 MUST NOT 显示运行状态行；当前 turn 的用户消息出现后 MUST 显示运行状态行。运行状态行 MUST 固定在输入区上方且 MUST NOT 位于 transcript 滚动区内；进行中工具的活动块位于对话流中该用户消息之后。该规则 MUST 同时适用于 durable 用户行、accepted 用户行与本地乐观用户消息。

#### Scenario: [desktop-chat/running-after-user] 先用户消息后工作指示

- **WHEN** turn 的 running 状态或 live 增量先到，当前 turn 还没有用户消息
- **THEN** 页面不显示运行状态行；durable 用户行到达后，运行状态行出现在输入区上方

### Requirement: 模型供应商、模型与思考强度级联选择

桌面会话页 MUST 用一个模型选择器提供供应商、模型与思考强度。触发展开三列级联（供应商｜模型｜思考强度），打开时三列同时可见并预置当前选择路径；供应商列列出当前 Agent 官方供应商与已添加供应商并标注官方/已添加，模型列只显示所选供应商模型，强度列只显示所选模型支持的等级（未知时回退低/中/高）。点供应商 MUST 立即选其首个可用模型并同步会话，点模型 MUST 立即同步并按能力就近钳制强度，二者 MUST 保持展开；点强度 MUST 同步并关闭。不可用模型 MUST 显示并禁用，但当前 Agent 官方供应商中因 Agent CLI 未登录（`agent_not_authenticated`）而不可用的模型 MUST NOT 出现在模型列，包括会话当前选中的该官方模型；某供应商因此没有任何可展示模型时 MUST NOT 出现在供应商列。无模型条目时选择器 MUST 仍可打开并允许调整强度；若因未登录隐藏导致无条目，空态 MUST 提示官方模型未登录已隐藏。当前选中模型因未登录被隐藏且存在其他可用模型时，客户端 MUST 自动回退到首个可用模型、同步会话并提示模型已调整。切换 Agent 后当前选择不在新范围时 MUST 回退到首个可用项、同步会话并提示。

#### Scenario: [desktop-chat/model-provider-selector] 先供应商后模型

- **WHEN** 用户打开 Claude Code 会话并展开工具栏
- **THEN** 工具栏按 Agent、模式、模型选择器排列；模型选择器包含 Anthropic（官方）与已添加供应商；模型列只显示所选供应商的模型

#### Scenario: [desktop-chat/model-tree-open] 打开即三级全展开

- **WHEN** 用户点击模型选择器
- **THEN** 供应商、模型、思考强度三列同时显示，并高亮当前供应商、当前模型与当前强度

#### Scenario: [desktop-chat/model-tree-apply] 点击即生效

- **WHEN** 用户依次点击另一个供应商、另一个模型与某个思考强度
- **THEN** 点供应商后模型列与强度列立即刷新并保持展开，点模型后强度列立即刷新并保持展开，点强度后会话更新且弹层关闭

#### Scenario: [desktop-chat/model-tree-keyboard] 键盘与关闭

- **WHEN** 弹层打开且用户使用方向键、Enter/Escape 或点击外部
- **THEN** 方向键在三列内移动并可用 Enter 选择，Escape 或外部点击关闭弹层，Escape 后焦点回到触发按钮

#### Scenario: [desktop-chat/model-provider-switch] 切换供应商

- **WHEN** 用户从 Anthropic 切换到一个已添加供应商
- **THEN** 模型列更新为该供应商的模型并自动选中第一个可用模型；运行中提示本轮结束后生效

#### Scenario: [desktop-chat/model-provider-agent-change] 切换 Agent 后回退

- **WHEN** 用户把 Agent 从 Claude Code 切到 Codex，且当前 Anthropic 模型不在新范围
- **THEN** 供应商回退到 OpenAI（官方）与已添加供应商，模型回退到首个可用项，并提示模型已调整

#### Scenario: [desktop-chat/model-provider-empty] 无模型空态

- **WHEN** 当前 Agent 与已添加供应商都没有模型条目
- **THEN** 供应商列与模型列显示空态，模型选择器仍可打开，思考强度仍可调整

#### Scenario: [desktop-chat/model-provider-unavailable] 无可用模型

- **WHEN** 当前供应商只有因未登录以外的原因不可用的模型
- **THEN** 模型列显示不可用标记且不可选择，模型保持未选择，供应商仍可切换

#### Scenario: [desktop-chat/model-provider-auth-hidden] 未登录官方模型隐藏

- **WHEN** 当前 Agent CLI 未登录，模型列表同时包含官方模型与已添加供应商模型
- **THEN** 供应商列与模型列不包含未登录官方模型（包括会话当前选中的官方模型），没有任何可展示模型的官方供应商不出现，已添加供应商模型仍可选择并同步会话

#### Scenario: [desktop-chat/model-provider-auth-empty] 未登录空态

- **WHEN** 当前 Agent CLI 未登录且没有任何可展示模型
- **THEN** 选择器仍可打开，供应商列与模型列显示官方模型未登录已隐藏的提示，思考强度仍可调整

### Requirement: 官方模型列表来自 Daemon 目录

桌面模型选择器 MUST 展示 Daemon `ListModels` 返回的当前 Agent 官方模型中未被未登录规则隐藏的部分，并按 Daemon 顺序与可用性渲染；因 `agent_not_authenticated` 不可用的官方模型 MUST NOT 渲染，Daemon 返回值本身不变。发现成功时 MUST NOT 显示 `default` 伪模型。默认模型 MUST 与 Daemon 解析并持久化的具体模型一致，既有供应商→模型→思考强度级联行为 MUST 保持不变。

#### Scenario: [desktop-chat/model-picker-cli-catalog] 展示 CLI 官方目录

- **WHEN** 当前 Agent 的 CLI 目录已就绪且用户打开模型选择器
- **THEN** 官方供应商模型列展示具体模型、不包含 `default` 与未登录官方模型，其余模型顺序与可用性与 Daemon 返回一致

### Requirement: 桌面默认模型来自 Daemon

桌面端 MUST 从 Daemon 读取已配置的默认模型，并仅在没有活动会话、用户尚未手动选择模型、且该模型对当前 Agent 可用时，用它初始化新会话的模型与 effort。桌面端 MUST NOT 为展示默认模型而修改活动会话的 desired 模型或 effort。桌面端 MUST NOT 把默认模型写入本地持久化设置；读取失败时 MUST NOT 用本地旧值代替。

#### Scenario: [desktop-chat/default-model-hydration] 默认模型初始化新会话

- **WHEN** 桌面端读取到 Daemon 的已配置默认模型，当前没有活动会话且用户未手动选择模型
- **THEN** 新会话初始选择使用该模型与 effort；若模型对当前 Agent 不可用则不初始化

#### Scenario: [desktop-chat/default-model-hydration-active-session] 活动会话不被默认模型改写

- **WHEN** 已打开会话时桌面端读取到 Daemon 默认模型
- **THEN** 会话的 desired 模型与 effort 保持不变，且桌面端不调用会话模型更新

### Requirement: 权限确认卡片

收到权限请求时桌面端 MUST 显示带工具/详情的确认卡片，并把允许/拒绝结果返回 Daemon；等待期间会话显示待处理状态。

#### Scenario: [desktop-chat/permission] 允许/拒绝

- **WHEN** Agent 请求工具权限
- **THEN** 会话显示待处理与确认卡片；允许后 turn 继续，拒绝后按 Daemon 结果结束或继续

### Requirement: 中断 turn

运行中或待处理时，若输入框为空/纯空白或当前 Agent 未声明 steering，桌面端 MUST 将 composer 的发送按钮原位替换为中断按钮；按钮的位置与尺寸 MUST 与发送按钮一致，MUST 复用发送按钮的强调色样式，图标 MUST 为停止方块。该按钮 MUST 始终可点击并 MUST 只中断当前 turn，MUST NOT 启动新 turn；运行中/待处理时 MUST NOT 在会话头部另设独立中断按钮，空输入、模型不可用、待上传图片等发送禁用条件 MUST NOT 禁用该中断按钮。运行中/待处理且输入框存在非空普通文本、且当前 Agent 声明 steering 时，composer MUST 原地显示发送按钮而非中断按钮，其行为按「运行中发送消息」。显示中断按钮时按 Enter MUST NOT 启动 turn 且 MUST 保留输入：Agent 不支持 steering 的普通文本 MUST 显示“当前 Agent 不支持运行中发送消息”，以 `/` 开头的命令 MUST 按「斜杠命令发送限制」提示。已完成时 composer 按钮 MUST 恢复为发送按钮并继续遵循既有禁用/待处理规则。中断后 MUST 显示 turn 已取消并回到已完成，已产生的 durable transcript 与输入草稿 MUST 保留。

#### Scenario: [desktop-chat/interrupt] 中断后已完成

- **WHEN** 会话 running 或 pending，输入框为空或 Agent 不支持 steering，用户点击 composer 中与发送按钮同位置的停止方块按钮
- **THEN** 当前 turn 结束为已取消，会话显示已完成，已产生的 durable transcript 与输入草稿保留；按钮恢复为发送按钮

#### Scenario: [desktop-chat/composer-busy-send-guard] 运行中发送入口变为中断

- **WHEN** 会话 running 或 pending，输入为空/纯空白或当前 Agent 未声明 steering
- **THEN** composer 发送按钮原位显示为中断按钮（相同位置与尺寸、强调色、停止方块），会话头部不显示独立中断按钮；按 Enter 不启动新 turn，输入保留并显示可读提示；turn 结束后恢复发送按钮与既有发送门禁

### Requirement: 变更与文件标签

桌面端 MUST 提供变更/文件标签；有可展示数据时显示文件/变更，无数据时显示明确空态，MUST NOT 伪造文件内容。

#### Scenario: [desktop-chat/changes-files-empty] 无数据空态

- **WHEN** 会话没有可展示的变更或文件
- **THEN** 变更/文件标签显示空态提示，而不是占位假数据

### Requirement: 变更标签真实数据

桌面会话“变更”标签 MUST 展示会话 workspace 的真实 Git 变更：已跟踪 diff、未跟踪文件与已删除文件，包含路径、状态与可读 diff。未跟踪的文本文件 MUST 以统一 diff 形式给出真实新增行；已删除的已跟踪文件 MUST 给出删除 diff。暂存未提交、仓库尚无提交、重命名文件与未跟踪目录 MUST 按真实文件逐条展示，MUST NOT 产生幻影条目。非 Git workspace MUST 显示明确不可用说明；无变更 MUST 显示空态。MUST NOT 伪造 diff。

「变更」标签内的文件行 MUST 显示该文件的新增与删除行数；行数 MUST 只统计 hunk 内容行，MUST NOT 统计 `diff --git`、`---`、`+++`、`@@` 等头行。为 0 的一侧 MUST 省略，MUST NOT 显示 `+0`/`-0`。展开的 diff 区域 MUST 只展示新增、删除与上下文内容行，MUST NOT 展示 `diff --git`、`---`、`+++`、`@@` 等头行。标题行 MUST 显示文件总数与所有文件合计的新增/删除行数，为 0 的一侧同上省略；MUST NOT 显示描述性副标题。

#### Scenario: [desktop-chat/changes-real] 展示真实 diff

- **WHEN** 本地项目会话修改并新增文件
- **THEN** 变更标签列出已修改/新增文件与 diff，刷新后反映最新状态

#### Scenario: [desktop-chat/changes-line-counts] 显示真实增删行数

- **WHEN** 会话 workspace 中存在未跟踪的新文件或已修改文件
- **THEN** 文件行显示真实的新增/删除行数，未跟踪文件不显示 `+0`，为 0 的一侧不显示；展开的 diff 只显示内容行，不显示 diff 头行

#### Scenario: [desktop-chat/changes-deleted-file] 删除文件显示删除 diff

- **WHEN** 已跟踪文件在工作区被删除
- **THEN** 变更标签显示该文件的删除 diff 与删除行数，不显示 `+0`

#### Scenario: [desktop-chat/changes-status-records] 状态记录逐文件

- **WHEN** 会话 workspace 暂存新增文件、重命名已跟踪文件，或仓库尚无提交
- **THEN** 每个真实文件只显示一条记录，重命名不产生来源路径的幻影条目，暂存与未出生 HEAD 的文件显示真实 diff

#### Scenario: [desktop-chat/changes-summary] 标题显示文件数与合计

- **WHEN** 用户打开「变更」标签
- **THEN** 标题显示「变更」、文件总数与合计增删行数，且不显示「当前工作区的文件改动」副标题

### Requirement: 变更与文件错误边界

读取失败、二进制文件或超限文件 MUST 显示可诊断错误/占位说明，MUST NOT 阻塞聊天；切换会话 MUST 清空并重载对应数据。

#### Scenario: [desktop-chat/changes-files-error] 读取失败不阻塞

- **WHEN** Git diff 读取失败
- **THEN** 标签显示失败原因，聊天与发送消息仍可用

### Requirement: 桌面端双流 transcript

桌面会话页 MUST 同时消费 durable 事件流与 live 实时流：历史消息 MUST 只来自 `row_kind='line'` 的 durable 行解析结果，进行中内容来自 live item/delta；durable 行 MUST 作为该 turn 的最终内容并按 item id 替换同 id 的进行中 item。客户端 MUST 按 `seq` 幂等应用 durable 事件与行；turn 终结后 MUST 忽略该 turn 的迟到 live 事件，但 MUST 继续应用迟到的 durable 行。客户端 MUST NOT 再读取 `turn.completed.payload.transcript` 或 `payload.text`。

#### Scenario: [desktop-chat/dual-stream-render] 实时流式与完成替换

- **WHEN** turn 进行中收到 live `turn.delta`/`turn.item.*`，随后收到 durable 行与 `turn.completed`
- **THEN** 助手回复先实时增长，完成后由 durable 行解析结果替换同 id 内容且不重复

#### Scenario: [desktop-chat/transcript-line-render] 行日志渲染

- **WHEN** 打开一个已有行日志的会话
- **THEN** 桌面端按 `seq` 解析行并渲染用户/助手/工具/thinking 内容，Daemon 生命周期行只用于状态与切换标记

#### Scenario: [desktop-chat/transcript-no-duplicate] 历史不重复

- **WHEN** 打开一个已有 durable transcript 的会话
- **THEN** 历史用户/助手消息只渲染一次，不因会话快照与事件重放而重复；transcript 只来自 durable 行

### Requirement: 工具/思考/Raw 展示

桌面 MUST 在助手回复内按 transcript 顺序渲染 `agentMessage`、`toolCall`、`reasoning`、`raw`：用户消息 MUST 保持右对齐气泡；助手消息 MUST 以 `⏺` 起始；工具块 MUST 以 `⏺ ToolName(summary)` 摘要行显示状态，并在下一行以 `⎿` 显示结果预览；thinking 以 `✻ 思考` 折叠块显示文本/summary；TodoWrite MUST 以结构化待办清单块呈现，MUST NOT 显示为文件写入工具；签名/密文与完整原始数据 MUST 在可展开 Raw/签名/加密区展示；长内容 MUST 默认折叠、展开后完整显示且不截断，超大 diff 与用户长消息截断 MUST 按对应 Requirement 处理。

#### Scenario: [desktop-chat/transcript-render] 工具与 thinking 块

- **WHEN** 助手回复包含工具调用/结果与 reasoning
- **THEN** 桌面按顺序显示用户右对齐气泡、`⏺` 助手/工具摘要行、`⎿` 结果预览，以及可展开的输入/输出/退出码/diff/MCP/Raw 与 thinking

#### Scenario: [desktop-chat/thinking-collapsed] 思考默认折叠

- **WHEN** 会话包含 reasoning 且用户未展开
- **THEN** 显示 `✻ 思考` 摘要行并隐藏正文；展开后显示文本/summary，签名/密文与 Raw 仍在可展开区

### Requirement: 工具结果预览与展开

桌面 MUST 将工具结果默认显示为预览：通用文本 MUST 显示前 3 个视觉行（按估算列宽 80、CJK/全角/emoji 双列；字符上限约 3×80×4），Write MUST 显示写入内容前 10 个视觉行，本地 Grep/Glob MUST 只显示计数摘要，Read/Task MUST 显示一行摘要，文件变更 MUST 显示摘要与前 3 行 diff，错误结果 MUST 显示前 10 个视觉行；超出部分 MUST 显示 `… +N 行` 或展开入口。展开后 MUST 完整显示输入、输出、退出码、diff、MCP 结果与 Raw，MUST NOT 截断；估算折行超过 4000 行的 diff MUST 先只显示统计与隐藏提示，用户显式选择后才完整渲染。没有结果数据时 MUST NOT 伪造结果或计数。

#### Scenario: [desktop-chat/tool-result-preview] 预览与完整展开

- **WHEN** 工具结果包含 5 行文本且用户未展开
- **THEN** 显示前 3 行与 `… +2 行`；展开后显示全部 5 行及输入/退出码/Raw

#### Scenario: [desktop-chat/tool-diff] 真实 diff 与增删计数

- **WHEN** 文件变更工具返回真实 diff
- **THEN** 摘要行显示 `+N −M`，预览显示 diff 行；没有 diff 数据时只显示已有文本/摘要，不显示伪造计数

#### Scenario: [desktop-chat/write-preview] Write 显示写入内容前 10 行

- **WHEN** Write 工具调用携带写入内容且用户未展开
- **THEN** 预览显示写入内容的前 10 个视觉行与 `… +N 行`；没有写入内容时不伪造预览

#### Scenario: [desktop-chat/search-count-only] 本地搜索只显示计数

- **WHEN** 本地 Grep/Glob 工具返回匹配结果且用户未展开
- **THEN** 只显示匹配计数摘要，不显示匹配文本预览；展开后仍可查看完整结果

#### Scenario: [desktop-chat/error-preview] 错误输出预览

- **WHEN** 工具结果标记为错误且文本超过 10 个视觉行
- **THEN** 预览显示前 10 个视觉行与隐藏行计数；展开后显示完整错误

#### Scenario: [desktop-chat/large-diff-gate] 超大 diff 先显示统计

- **WHEN** 工具结果为 diff 且按 60 列估算折行后超过 4000 行
- **THEN** 折叠区只显示增删统计；展开区显示隐藏行提示与「仍要显示全部」，用户点击后才渲染完整 diff 行

### Requirement: 助手 Markdown 渲染

桌面 MUST 将助手文本按 Markdown 渲染标题、段落、列表、粗斜体、行内代码、代码块、链接与表格。MUST NOT 执行原始 HTML；链接 MUST 仅对 http、https、mailto 协议可点击。

#### Scenario: [desktop-chat/assistant-markdown] Markdown 与安全边界

- **WHEN** 助手文本包含 Markdown、原始 HTML 标签或 `javascript:` 链接
- **THEN** Markdown 正常渲染，原始 HTML 作为文本显示，危险链接不可点击

### Requirement: 桌面聊天工作区图片

桌面端助手消息中的 Markdown 工作区图片 MUST 内嵌渲染。`file://` 与绝对路径 MUST 先使用当前会话 `projectPath` 转换为工作区相对路径；相对路径与以 `/` 开头的路径 MUST 以工作区根解析。仅支持 PNG/JPEG/GIF/WebP/BMP，单图上限 MUST 为 20 MiB。点击已渲染图片 MUST 切换到「文件」页并打开该文件的既有预览。远程 http(s)、协议相对、`data:`、工作区外路径、`.git`/`.agentgo` 路径、不支持格式（含 SVG）、超限或读取失败 MUST 回退为替代文本，MUST NOT 发起外部网络请求，MUST NOT 影响其余 Markdown 内容。已解析到工作区内但读取失败的图片，其替代文本 MUST 可点击并打开文件预览。

#### Scenario: [desktop-chat/chat-markdown-image] 聊天内嵌工作区图片

- **WHEN** 助手消息包含 `![alt](/Users/.../workspace/assets/a.png)`、`![alt](file:///...)` 或 `![alt](assets/a.png)` 等工作区图片
- **THEN** 图片在消息内内嵌展示；点击图片切换到「文件」页并打开该图片预览

#### Scenario: [desktop-chat/chat-markdown-image-fallback] 不可渲染图片回退

- **WHEN** 助手消息中的图片为远程 http(s)、协议相对、`data:`、工作区外路径、`.git`/`.agentgo`、SVG、超过 20 MiB 或读取失败
- **THEN** 只显示替代文本，不发起外部网络请求、不影响其余消息渲染
- **WHEN** 图片位于工作区内但读取失败，用户点击替代文本
- **THEN** 切换到「文件」页并打开该文件的既有预览

### Requirement: 回合统计

桌面 MUST 在完成的 turn 末尾显示 `✻` 统计行，包含可用的耗时与 input/output token 总数。任一数据缺失时 MUST 只显示可用部分；两者都缺失时 MUST NOT 显示统计行。

#### Scenario: [desktop-chat/turn-summary] 完成回合统计

- **WHEN** durable `turn.completed` 带 usage，且该 turn 有 `turn.started` 时间
- **THEN** transcript 在回合末尾显示 `✻ 用时 <duration> · <tokens> tokens`

### Requirement: 工具身份保留

桌面在 live `turn.item.*` 更新中 MUST 按 item id 合并；工具结果更新 MUST 保留已存在的 name、kind、input 与 raw，MUST NOT 用占位 `tool`/`other` 覆盖真实工具身份。

#### Scenario: [desktop-chat/tool-identity] 结果更新不覆盖工具名

- **WHEN** 先收到 `Read` 的 tool_use item，随后收到同 id 的 tool_result live item
- **THEN** 工具摘要行仍显示 `Read` 与原始输入，状态和结果更新

### Requirement: Agent 切换分隔

桌面 MUST 在 durable `session.agent.changed` 后显示“已切换至 X · 历史记录已保留”分隔。

#### Scenario: [desktop-chat/agent-switch-marker] 切换分隔可见

- **WHEN** 会话切换 Agent
- **THEN** 消息流中出现切换分隔提示

### Requirement: 会话标题展示

桌面端 MUST 从 `Session.title` 展示会话名称；`title` 为空时 MUST 回退为“会话 \<id 前 8 位\>”。标题 MUST NOT 依赖会话快照中的消息数组。

#### Scenario: [desktop-chat/session-title] 标题展示

- **WHEN** 会话列表或会话头部展示一个已有 `title` 的会话
- **THEN** 显示该 `title`（超长时按现有 34 字符规则截断）

#### Scenario: [desktop-chat/session-title-empty] 空标题回退

- **WHEN** 会话尚未发送消息且 `title` 为空
- **THEN** 列表与头部显示“会话 \<id 前 8 位\>”

### Requirement: 模式选择器按 Agent 能力渲染

桌面会话页 MUST 在 Agent 与模型选择器之间显示模式选择器。选项 MUST 来自当前所选 Agent 声明的模式列表，MUST NOT 显示该 Agent 未声明的模式或危险模式；Agent 未声明任何模式时控件 MUST 禁用并显示明确空态。选项文本 MUST 直接使用 Agent 声明的模式 id（英文，与对应 Agent CLI 的命名一致），MUST NOT 本地化、翻译或改写大小写。切换到声明模式的 Agent 后 MUST 立即更新选项；当前模式不在新列表中时 MUST 回退到该 Agent 的首个模式，MUST NOT 显示模式调整提示。

#### Scenario: [desktop-chat/mode-options] 选项随 Agent 变化

- **WHEN** 用户选择 Claude Code，随后切换到 Codex
- **THEN** 模式选择器先显示 default/plan/auto/acceptEdits，再更新为 default/plan

#### Scenario: [desktop-chat/mode-empty] 无模式 Agent 空态

- **WHEN** 当前 Agent 未声明任何模式
- **THEN** 模式选择器禁用并显示不支持/空态，不伪造可选项

#### Scenario: [desktop-chat/mode-agent-switch] 切换 Agent 后回退

- **WHEN** 当前模式不在新 Agent 的声明列表中
- **THEN** 选择器回退到新 Agent 的首个模式，且不显示模式调整提示

### Requirement: 桌面端不显示原生播种内容与原生 id

桌面会话页 MUST 只从 `row_kind='line'` 的 durable 行构建历史消息；MUST 忽略 `context.transfer.*` 与 `session.native.changed` 等 Daemon 行的正文；MUST NOT 显示上下文播种包装文本、nativesession id 或原始协议帧。桌面端 MAY 显示上下文转移状态（例如转移中、已回退），但该状态 MUST NOT 进入消息列表。

#### Scenario: [desktop-chat/native-context-invisible] 原生播种不可见

- **WHEN** 会话切换 Agent 并完成原生上下文播种
- **THEN** 桌面端消息列表只显示用户与助手对话，不显示播种包装文本或 native id

#### Scenario: [desktop-chat/transfer-rows-ignored] 转移 Daemon 行被忽略

- **WHEN** 桌面端收到 `context.transfer.*` 或 `session.native.changed` durable 行
- **THEN** 它只更新可选的转移状态，不把该行内容当作消息渲染

#### Scenario: [desktop-chat/transfer-status-optional] 可选转移状态

- **WHEN** 上下文转移失败并回退到文本
- **THEN** 桌面端可以显示可诊断的转移状态，但消息历史仍只来自 durable line 行

### Requirement: 输入框斜杠命令菜单

桌面 composer MUST 在用户输入的整个内容以 `/` 开头且 `/` 后没有空白或换行时显示当前会话 Agent 的命令菜单。菜单 MUST 展示命令名、描述与可选参数提示，并按输入过滤（名称前缀优先、其次别名前缀，大小写不敏感）。出现空格、不带 Shift 的 Tab、换行、Esc、会话/Agent 切换、插入完成或 textarea 失焦时 MUST 关闭。菜单打开且存在候选项时，↑/↓ MUST 循环移动选择，Enter 或不带 Shift 的 Tab MUST 插入选中命令且 MUST NOT 发送；Esc MUST 只关闭菜单；Shift+Enter MUST 保持换行；Shift+Tab MUST NOT 作为插入键；无候选项时 Enter MUST 走既有发送逻辑。插入 MUST 替换首个 token 为 `/name`，仅当参数提示非空时追加一个空格，MUST NOT 插入参数提示文本，MUST NOT 自动发送。

#### Scenario: [desktop-chat/slash-trigger] 打开与关闭

- **WHEN** 用户输入 `/co` 且命令列表含 `compact`
- **THEN** 菜单显示匹配项；输入空格后菜单关闭

#### Scenario: [desktop-chat/slash-keyboard-insert] 键盘插入

- **WHEN** 菜单打开且有候选项，用户按 ↓ 后按 Enter
- **THEN** 输入框插入选中命令文本，消息不被发送

#### Scenario: [desktop-chat/slash-ime] 输入法保护

- **WHEN** 用户处于 IME composition 并按 Enter
- **THEN** 不触发发送或命令插入

### Requirement: 命令菜单状态与竞态

菜单 MUST 显示加载中、空列表、不支持、暂不可用与错误状态；错误状态 MUST 提供重试入口。客户端 MUST 按 `sessionId + agentId` 缓存命令列表并使用请求序号丢弃过期响应，MUST NOT 让旧会话/旧 Agent 的响应覆盖当前菜单。命令拉取失败 MUST NOT 阻塞普通消息发送。

#### Scenario: [desktop-chat/slash-states] 状态降级

- **WHEN** 当前 Agent 不支持命令目录
- **THEN** 菜单显示不支持说明，普通文本输入与发送仍可用

#### Scenario: [desktop-chat/slash-race] 切换会话丢弃旧响应

- **WHEN** 用户打开 `/` 后立刻切换会话，旧会话的响应随后到达
- **THEN** 旧响应被丢弃，新会话菜单只显示其自己的命令

### Requirement: 斜杠命令发送限制

桌面端 MUST 在会话非 completed（running/pending）且输入以 `/` 开头时阻止 `StartTurn` 与 `SteerTurn`，保留输入并显示“本轮结束后才能发送命令”提示；MUST NOT 清空输入或静默丢弃。运行中 composer 的发送/中断视觉按「中断 turn」与「运行中发送消息」决定：Agent 声明 steering 且输入非空时显示发送入口，但点击/Enter MUST 只显示提示，MUST NOT 注入当前 turn。`startTurn` 失败时 MUST 恢复输入并显示可读错误；本轮执行失败（包括 `context_handoff_failed`）MUST 显示可读错误。

#### Scenario: [desktop-chat/slash-running] 运行中阻止发送

- **WHEN** 会话 running，用户在输入框按 Enter 发送 `/compact`
- **THEN** 不调用 `startTurn` 或 `steerTurn`，输入保留，显示“本轮结束后才能发送命令”提示

### Requirement: 命令菜单可访问性

textarea MUST 使用 `aria-autocomplete="list"`、`aria-expanded`、`aria-controls` 与 `aria-activedescendant`；菜单 MUST 使用 `role="listbox"`，选项 MUST 使用 `role="option"` 与 `aria-selected`；加载/空/错误状态 MUST 使用 `aria-live="polite"`。

#### Scenario: [desktop-chat/slash-a11y] 键盘与读屏

- **WHEN** 菜单打开并使用方向键移动选择
- **THEN** `aria-activedescendant` 指向当前选项，读屏可获取命令名与描述

### Requirement: 不可用项目的会话创建

「发起会话」对话框的项目选择 MUST 标明路径不可用的项目，并 MUST 禁止以不可用项目创建会话；用户切换到可用项目后 MUST 恢复可提交状态。

#### Scenario: [desktop-chat/new-chat-unavailable-project] 发起会话选择不可用项目

- **WHEN** 用户在「发起会话」对话框中选择一个路径不可用的项目
- **THEN** 对话框展示路径不可用提示且创建按钮不可用；切换到可用项目后创建按钮恢复可用

### Requirement: 不可用模型原因与发送门禁

桌面会话页 MUST 在模型下拉与提示中展示不可用原因：未登录官方模型 MUST NOT 出现在模型下拉（包括当前选中项），其未登录原因 MUST 通过选择器空态与发送提示展示；其他不可用原因（至少覆盖 `agent_no_model_switch`）MUST 在模型下拉中标注。当前选中模型不可用（含未登录官方模型）或模型列表尚未就绪时，发送按钮 MUST 禁用，Enter/发送 MUST NOT 启动 turn，并 MUST 提示用户原因。创建会话时 MUST 携带当前已选且可用的模型与 effort；创建失败 MUST 显示提示并保留用户输入。

#### Scenario: [desktop-chat/unavailable-model-reason] 展示未登录原因

- **WHEN** 当前 Agent 的内置官方模型因未登录而不可用
- **THEN** 模型下拉不展示这些模型；若当前模型为其中之一，页面提示可先登录 Agent 或添加模型供应商，已添加供应商模型仍可选

#### Scenario: [desktop-chat/unavailable-current-model-fallback] 隐藏当前模型后自动回退

- **WHEN** 当前会话模型为未登录官方模型，且存在其他可用模型
- **THEN** 客户端自动回退到首个可用模型并同步会话，提示「模型已调整为 X」，且不重复写入

#### Scenario: [desktop-chat/unavailable-model-send-blocked] 不可用模型禁止发送

- **WHEN** 当前选中模型为 unavailable
- **THEN** 发送按钮禁用，点击或按 Enter 均不会调用 StartTurn，并显示原因提示

#### Scenario: [desktop-chat/create-session-model] 创建会话携带模型

- **WHEN** 用户已选择可用模型并创建新会话
- **THEN** 创建请求携带该模型与 effort；若创建失败，页面显示错误提示且不进入运行状态

### Requirement: 输入框 Shift+Tab 循环切换模式

桌面会话页的 composer textarea 聚焦时，Shift+Tab MUST 按当前 Agent 声明的模式顺序循环切换执行模式（末项回到首项），起点 MUST 为模式选择器当前显示的有效模式。切换 MUST 复用模式选择器的持久化路径（`SetSessionMode`）并立即更新选择器；running/pending 时 MUST 提示“本轮结束后生效”且 MUST NOT 中断当前 turn。当前 Agent 未声明模式、仅声明一个模式、会话 ended、或按键带 Ctrl/Meta/Alt 修饰时 MUST NOT 拦截该按键，保留浏览器默认的反向焦点行为。IME composition 中 MUST NOT 触发。斜杠命令菜单打开且模式可切换时，Shift+Tab MUST 切换模式、MUST NOT 插入命令，并 MUST 保持菜单打开。该快捷键 MUST NOT 改变模式选择器或其它控件的可用性。

#### Scenario: [desktop-chat/mode-shortcut-cycle] 顺序循环并回绕

- **WHEN** 当前 Agent 声明 default/plan/auto/acceptEdits，会话 completed，用户聚焦输入框并连续按 Shift+Tab
- **THEN** 选择器依次显示 plan、auto、acceptEdits、default，每次切换都调用 SetSessionMode 并持久化

#### Scenario: [desktop-chat/mode-shortcut-running] 运行中下一轮生效

- **WHEN** 会话 running/pending，用户按 Shift+Tab
- **THEN** 选择器立即更新并提示“本轮结束后生效”，当前 turn 不中断

#### Scenario: [desktop-chat/mode-shortcut-disabled] 无模式、单模式或结束后不拦截

- **WHEN** 当前 Agent 未声明模式、仅声明一个模式，或会话 ended，用户按 Shift+Tab
- **THEN** 不切换模式、不调用 SetSessionMode、不阻止浏览器移动焦点

#### Scenario: [desktop-chat/mode-shortcut-menu] 菜单打开时优先切模式

- **WHEN** 斜杠菜单打开且有候选项，用户按 Shift+Tab
- **THEN** 模式循环切换，命令不插入，菜单保持打开

#### Scenario: [desktop-chat/mode-shortcut-ime] 输入法保护

- **WHEN** 用户处于 IME composition 并按 Shift+Tab
- **THEN** 不切换模式，不阻止输入法或焦点默认行为

### Requirement: 命令菜单不可用原因与重试

桌面 composer 的斜杠命令菜单 MUST 按 `state + code` 显示可操作文案：`probe_requires_turn` 显示“发送一条普通消息后可用”；`commands_not_announced`、`probe_disabled`、`model_unavailable`、`model_retired`、`credential_missing`、`agent_no_endpoint_override` 与 worker/remote 不可用分别显示对应原因；`error/unauthenticated` 显示需要登录该 Agent；未知 code 使用通用文案。

#### Scenario: [desktop-chat/slash-reason-codes] 区分不可用原因

- **WHEN** 命令目录返回 `unavailable/probe_requires_turn` 或 `error/unauthenticated`
- **THEN** 菜单分别显示“发送一条普通消息后可用”与“请先登录该 Agent”，而不是统一的泛化文案

### Requirement: 命令菜单重试入口

可恢复的不可用原因（未登录、凭据缺失、模型不可用/已移除、未上报命令、超时、worker 不可用）MUST 提供重试入口；`turn_running`、`session_ended`、`probe_disabled`、`probe_requires_turn` MUST NOT 显示重试。

#### Scenario: [desktop-chat/slash-retry] 可恢复状态可重试

- **WHEN** 命令目录返回 `unavailable/commands_not_announced`
- **THEN** 菜单显示重试入口并可重新拉取

### Requirement: turn 结束后的惰性失效

会话 turn 回到 completed 后，客户端 MUST 使当前会话曾加载过的命令目录失效。菜单在该 turn 期间保持打开时 MUST 立即重新拉取；菜单关闭时 MUST NOT 在后台主动探测，下一次打开时重新拉取。切换会话或 Agent MUST 清除对应缓存。

#### Scenario: [desktop-chat/slash-refresh-after-turn] turn 结束惰性失效

- **WHEN** 用户在某个会话打开过命令菜单，随后发送普通消息并等待 turn 回到 completed
- **THEN** 客户端使该会话目录失效且不在后台探测；用户再次输入 `/` 时重新拉取并反映 turn 期间新增的命令

### Requirement: 本地命令用户气泡

桌面 transcript MUST 把带 `localCommand` 元数据的用户消息渲染为右对齐命令气泡：显示“本地命令”标签与等宽 `/name args`，MUST NOT 显示 `<command-name>`、`<command-message>`、`<command-args>` 或 caveat 等原始标签；`<command-message>` 与命令名不同时 MAY 作为次要说明显示。存在命令输出时 MUST 默认展示预览（最多 16 行）并提供展开/收起；展开后 MUST 完整显示且不截断。普通用户消息 MUST 保持既有右对齐文本气泡。

#### Scenario: [desktop-chat/local-command-bubble] 命令气泡

- **WHEN** 重开会话，transcript 中有一条 `/clear` 本地命令
- **THEN** 气泡显示“本地命令”与 `/clear`，不出现任何 XML 信封标签

#### Scenario: [desktop-chat/local-command-output] 输出预览与展开

- **WHEN** `/compact` 命令带多行 stdout
- **THEN** 默认显示最多 16 行预览，展开后完整显示，按钮带 `aria-expanded`

### Requirement: 延后移交命令提示

桌面 transcript MUST 为带 `contextDeferred` 的用户消息（含本地命令气泡）显示弱提示，说明本轮未携带历史、下一条普通消息会自动补齐。提示 MUST 来自 durable transcript，重开会话后仍可见；out-of-band 或 native 续接的命令轮 MUST NOT 显示该提示。

#### Scenario: [desktop-chat/slash-deferred-hint] 延后提示可见且持久

- **WHEN** 切换 Agent 后第一条命令以延后移交执行，随后重开会话
- **THEN** 该命令/用户气泡显示“未携带历史上下文”提示；普通消息与 out-of-band 命令不显示该提示

### Requirement: 会话列表项副行展示项目名

桌面端会话列表项的副行 MUST 依次展示会话所属项目名、会话工作区当前分支名（`Session.git_branch` 非空时）与 `Session.lastUserMessageAt` 的相对时间；分支名 MAY 以背景色表达 Git 工作区状态。MUST NOT 回退展示 Agent 名，MUST NOT 展示可见的 Git 状态文字。项目名 MUST 来自会话绑定的项目（`Session.projectId`）；分支名 MUST 来自会话工作区当前 HEAD，MUST NOT 使用项目根目录分支或创建基线替代。分支为空时 MUST NOT 展示分支文本、分隔符或占位。`session.updated` 事件或动作响应省略分支时，客户端 MUST 保留上一次全量列表读取的分支，全量列表读取是权威。列表项 MUST NOT 展示行内会话执行状态标签；标题、Agent 标记与排序规则不变。

#### Scenario: [desktop-chat/session-list-project-subtitle] 副行只展示项目名

- **WHEN** 用户在桌面端查看侧边栏会话列表，且会话工作区分支为 `feature/x`
- **THEN** 该列表项副行依次展示项目名、`feature/x` 与相对时间（携带 Git 状态时分支名带状态背景色），不展示 Agent 显示名或 Git 状态文字

#### Scenario: [desktop-chat/session-list-branch-absent] 无分支不占位

- **WHEN** 会话没有可解析的工作区分支（detached HEAD、非 Git、无项目绑定或探测失败）
- **THEN** 副行只展示项目名与相对时间，不展示分隔符、空分支文本或其他占位

#### Scenario: [desktop-chat/session-list-branch-retained] 事件省略时保留分支

- **WHEN** `session.updated` 事件或动作响应缺少 `git_branch`，随后列表轮询或窗口聚焦返回全量快照
- **THEN** 缺少字段时保留上一次已知分支；全量快照按新值更新或清除分支

### Requirement: 桌面 composer 图片输入

桌面 composer MUST 支持粘贴、拖拽与文件选择图片，并在输入框上方显示缩略图条；每张图 MUST 可单独删除。上传中 MUST 显示进度并禁用发送；上传失败 MUST 显示可重试或删除的失败态。MUST NOT 在文本中插入行内图片标记。单轮 MUST 最多 4 张，超过 MUST 拒绝并提示。

#### Scenario: [desktop-chat/composer-image-paste] 粘贴图片

- **WHEN** 用户在 composer 聚焦时粘贴剪贴板图片
- **THEN** 图片出现在缩略图条中，文本输入保持不变

#### Scenario: [desktop-chat/composer-image-drag] 拖拽图片

- **WHEN** 用户把图片文件拖入 composer 区域
- **THEN** 拖入时输入区高亮，松开后图片出现在缩略图条中

#### Scenario: [desktop-chat/composer-image-picker] 文件选择图片

- **WHEN** 用户点击添加图片入口并选择一个或多个图片文件
- **THEN** 图片出现在缩略图条中

#### Scenario: [desktop-chat/composer-image-remove] 删除图片

- **WHEN** 用户点击缩略图的删除按钮
- **THEN** 该图片从待发送列表移除，其余图片与文本不变

#### Scenario: [desktop-chat/composer-image-upload-progress] 上传中禁用发送

- **WHEN** 图片仍在上传
- **THEN** 发送按钮禁用并显示上传进度，上传完成后恢复可用

#### Scenario: [desktop-chat/composer-image-upload-failure] 上传失败可重试

- **WHEN** 图片上传失败
- **THEN** 缩略图显示失败态并提供重试/删除，发送保持禁用直到失败项被处理

#### Scenario: [desktop-chat/composer-image-limit] 超过 4 张被拒绝

- **WHEN** 用户尝试添加第 5 张图片
- **THEN** 客户端拒绝添加并提示单轮最多 4 张，已有图片不受影响

### Requirement: 聊天本地文件链接打开目录

助手消息中的本地文件链接指向工作区内目录时，桌面端 MUST 切换到「文件」页并展开、聚焦该目录，MUST NOT 把目录当作文件预览并展示原始读取错误。目录没有可显示文件时 MUST 显示可读空态，MUST NOT 展示 Daemon 原始错误文本。

#### Scenario: [desktop-chat/local-directory-link-reveal] 目录链接定位到文件页

- **WHEN** 用户点击助手消息中指向工作区内目录的本地文件链接
- **THEN** 桌面切换到「文件」页，展开该目录及其祖先并聚焦目录行，不读取目录内容为文件

#### Scenario: [desktop-chat/local-directory-link-empty] 空目录显示空态

- **WHEN** 链接指向的目录没有可显示文件
- **THEN** 文件预览区显示可读空态，不显示 `path is not a regular file` 等原始错误

### Requirement: 桌面 HTML 产物在浏览器打开

桌面「文件」页中的 HTML 文件（`.html`/`.htm`，大小写不敏感）MUST 在预览头部与右键菜单提供「在浏览器中打开」；点击 MUST 使用系统默认浏览器打开该工作区文件，MUST NOT 在应用内执行 HTML 脚本。入口 MUST 仅对当前会话工作区内的 HTML 常规文件出现；非 HTML 文件与工作区外路径 MUST NOT 出现该入口。

#### Scenario: [desktop-chat/files-html-open-browser] 浏览器打开 HTML 产物

- **WHEN** 用户选中 HTML 文件预览，点击「在浏览器中打开」或在文件行右键选择该菜单
- **THEN** 桌面用系统默认浏览器打开该文件，相对资源与脚本由浏览器执行；非 HTML 文件不显示该入口

### Requirement: 桌面 composer 拖入文件路径

桌面 composer MUST 支持把非图片文件从系统文件管理器拖入并插入其本地绝对路径作为文本，供 Agent 读取上下文；MUST NOT 为此复制文件、调用附件上传 RPC 或把文件内容注入 prompt。路径 MUST 插入到当前光标位置；多文件 MUST 按拖入顺序逐行插入；含空白字符的路径 MUST 用反引号包裹，含反引号的路径 MUST 原样插入。拖入图片 MUST 保持既有附件行为；图片与非图片混合拖入 MUST 分别处理。无法获得非图片文件路径时 MUST 显示可读提示，MUST NOT 插入占位文本或破坏已有输入。拖入目录时若可获得路径 MUST 按文件路径插入，否则 MUST 按无法获得路径处理。

#### Scenario: [desktop-chat/composer-file-path-drop] 拖入非图片文件插入路径

- **WHEN** 用户把非图片文件拖入 composer 并松开
- **THEN** 该文件的本地绝对路径插入输入框当前光标处，且不调用附件上传 RPC

#### Scenario: [desktop-chat/composer-file-path-format] 多文件与含空白路径

- **WHEN** 用户一次拖入多个非图片文件，或路径包含空格
- **THEN** 路径按拖入顺序逐行插入；每个含空白字符的路径以反引号包裹，光标停在插入内容之后

#### Scenario: [desktop-chat/composer-file-path-mixed] 图片与文件混合拖入

- **WHEN** 用户同时拖入图片与非图片文件
- **THEN** 图片进入待发送附件条，非图片文件的路径插入文本，两者互不影响

#### Scenario: [desktop-chat/composer-file-path-unavailable] 无法获得路径

- **WHEN** 拖入的非图片文件无法取得本地路径
- **THEN** 显示可读提示，不插入占位文本，已有输入与附件保持不变

### Requirement: 桌面端仅图片发送与气泡展示

仅有图片、没有文本时发送 MUST 可用。发送后用户气泡 MUST 按 1 张大图 / 2–4 张网格展示图片，点击图片 MUST 打开大图查看器；重开会话 MUST 从 durable 数据恢复图片，MUST NOT 把附件展示为文本路径。

#### Scenario: [desktop-chat/image-only-send] 纯图片发送

- **WHEN** 用户只添加图片、不输入文字并点击发送
- **THEN** turn 正常启动，用户气泡显示图片

#### Scenario: [desktop-chat/image-grid-render] 图片网格展示

- **WHEN** 一条用户消息包含 1–4 张图片
- **THEN** 1 张显示为大图，2–4 张显示为网格，图片顺序与添加顺序一致

#### Scenario: [desktop-chat/image-reopen] 重开会话仍显示图片

- **WHEN** 用户关闭并重新打开包含图片消息的会话
- **THEN** 用户气泡中的图片仍从 durable 数据恢复显示

#### Scenario: [desktop-chat/image-viewer] 点击查看大图

- **WHEN** 用户点击用户气泡中的图片
- **THEN** 打开大图查看器，关闭后回到会话

### Requirement: 会话附件目录不进入文件与变更标签

会话 workspace 内的 `.agentgo/` 附件目录 MUST NOT 出现在「文件」或「变更」标签中，MUST NOT 出现在 `git status` 中。文件与变更读取 MUST 跳过该目录；该目录不存在时 MUST 不影响既有空态。

#### Scenario: [desktop-chat/attachments-hidden-from-files] 文件标签隐藏附件目录

- **WHEN** 会话已发送图片并在 workspace 生成 `.agentgo/uploads/`
- **THEN** 「文件」标签不显示 `.agentgo/` 下的文件，其他文件正常显示

#### Scenario: [desktop-chat/attachments-hidden-from-changes] 变更标签与 git status 保持干净

- **WHEN** 会话已发送图片且项目为 Git 仓库
- **THEN** 「变更」标签不显示附件文件，`git status` 不出现 `.agentgo/`

### Requirement: 桌面端双流断线续订与 seq 幂等

桌面端 MUST 丢弃 `seq` 不大于已应用游标的 durable 事件。durable 或 live 流结束/报错后 MUST 退避重连，并从最后应用游标重新订阅 durable、重新订阅 live；MUST NOT 从 0 重放或清空已渲染历史。首次历史加载失败 MUST 重试，MUST NOT 用会跳过历史的游标订阅。Daemon endpoint 变化时 MUST 重建 client 并重新水合。

#### Scenario: [desktop-chat/duplicate-seq-ignored] 重复游标被忽略

- **WHEN** 同一 durable 事件或行被应用两次
- **THEN** 第二次因 `seq` 不大于已应用游标而成为 no-op，transcript 不重复

#### Scenario: [desktop-chat/stream-reconnect] 断流后按游标续订

- **WHEN** durable 或 live 订阅流意外结束
- **THEN** 桌面端退避重连，并从最后应用游标重新订阅 durable、重新订阅 live，已渲染历史不被清空

#### Scenario: [desktop-chat/hydrate-failure-retry] 水合失败重试

- **WHEN** 首次加载 durable 历史失败
- **THEN** 桌面端保持游标并退避重试，不进入订阅或从不完整的历史游标开始

#### Scenario: [desktop-chat/daemon-restart-resubscribe] Daemon 重启后恢复

- **WHEN** Daemon 重启导致 endpoint 变化
- **THEN** 桌面端重新获取 endpoint、重建 client，并从本地最后游标恢复会话同步

### Requirement: 变更与文件标签数量

桌面端会话页在选中会话后 MUST 立即加载变更与文件列表，并在「变更」「文件」标签上展示各自真实数量，MUST NOT 仅在标签被选中时才加载或把未选中标签的数量固定显示为 0。切换标签 MUST 刷新两份列表；切换会话 MUST 先清空上一会话的数据与数量，再按新会话重载。两份读取的错误 MUST 相互独立，并仅在与该标签对应的内容区展示，MUST NOT 阻塞聊天。

#### Scenario: [desktop-chat/tab-counts-eager] 未选中标签也显示真实数量

- **WHEN** 用户选中一个存在变更与文件的会话并停留在「会话」标签
- **THEN** 「变更」与「文件」标签立即显示各自真实数量；切换到任一标签显示对应内容，切换会话后数量按新会话重载

### Requirement: 会话删除入口与确认

桌面会话侧边栏 MUST 在每个会话行提供选择按钮之外的操作入口（⋯），入口 MUST NOT 嵌套在选择按钮内。点击入口 MUST 在固定定位菜单中展示危险项「删除会话」，并 MUST 支持 Escape、点击外部、滚动与窗口尺寸变化关闭。会话运行中或待处理时该菜单项 MUST 禁用并说明需先中断本轮对话；其他状态 MUST 可进入确认对话框。确认对话框 MUST 明示删除不可恢复，且 MUST 仅在用户确认后执行删除。

#### Scenario: [desktop-chat/session-delete-menu] 行内操作菜单

- **WHEN** 用户点击会话行的 ⋯ 入口
- **THEN** 打开固定定位菜单并展示「删除会话」；Escape、点击外部、滚动或窗口尺寸变化关闭菜单，打开菜单不会选中该会话

#### Scenario: [desktop-chat/session-delete-busy] 运行或待处理会话禁用删除

- **WHEN** 会话状态为运行中或待处理
- **THEN** 「删除会话」为禁用项并说明需先中断本轮对话，点击不打开确认对话框且不执行删除

#### Scenario: [desktop-chat/session-delete-confirm] 确认后永久删除

- **WHEN** 用户对可删除会话选择「删除会话」并在确认对话框确认
- **THEN** 客户端执行删除，成功后从侧边栏移除该会话、若正选中则清除选择、关闭菜单与对话框并提示成功

#### Scenario: [desktop-chat/session-delete-error] 删除失败保留状态

- **WHEN** 删除返回错误（例如会话已开始运行或被其他客户端删除）
- **THEN** 对话框显示错误，会话与当前选择保持不变，用户可重试或取消

### Requirement: 会话列表与元数据

桌面端侧边栏与项目页 MUST 展示按状态分组的会话列表；列表项 MUST NOT 展示行内会话执行状态文字标签或执行状态芯片，会话执行状态 MUST 只通过分组标题表达（待处理/运行中/已完成，ended 归入已完成组）；Git 工作区状态 MAY 以彩色圆点展示，圆点 MUST 通过悬停文本或可访问名称说明，MUST NOT 增加常驻可见状态文字。列表标题 MUST 来自 `Session.title`，MUST NOT 依赖消息历史。侧边栏与项目页会话 MUST 按 `Session.lastUserMessageAt` 倒序排列，相同值按 `createdAt` 倒序、会话 ID 升序稳定排序；侧边栏与项目页 MUST 按状态分组，组序为待处理、运行中、已完成，状态为 ended 的会话 MUST 归入已完成组，空组 MUST NOT 展示，组内顺序 MUST 与上述总序一致；侧边栏与项目页 MUST NOT 提供状态筛选控件。桌面端 MUST 消费 `session.updated` durable 事件更新列表项与当前会话标题，MUST NOT 要求重新选中或重启应用。

#### Scenario: [desktop-chat/session-list] 列表与状态

- **WHEN** 用户打开会话页
- **THEN** 列表按待处理、运行中、已完成分组并展示会话标题，列表项不展示行内会话执行状态文字标签，且列表不展示「全部 / 运行中 / 阻塞」筛选控件；Git 工作区状态圆点不属于会话执行状态标签

#### Scenario: [desktop-chat/session-list-live-metadata] 标题与状态随事件更新

- **WHEN** 当前会话产生 `session.updated`（例如首条消息生成标题、turn 完成、权限请求或用户发送新消息）
- **THEN** 侧边栏对应会话项与顶部标题立即显示新标题与最后用户消息时间，会话头部状态与事件一致，侧边栏按新状态重新分组、按总序重排，无需重新选中会话或重启应用

#### Scenario: [desktop-chat/session-list-order] 侧边栏顺序

- **WHEN** 同一状态分组内展示多个最后用户消息时间不同的会话
- **THEN** 最近的排在最前；时间相同时按创建时间倒序、再按会话 ID 升序稳定排列

#### Scenario: [desktop-chat/session-list-grouping] 侧边栏分组与时间

- **WHEN** 侧边栏同时存在待处理、运行中、已完成与已结束的会话
- **THEN** 按待处理、运行中、已完成顺序展示分组，ended 会话出现在已完成组，空组不展示，行内相对时间仍来自 `lastUserMessageAt`；仅 `updatedAt` 变化不改变组内顺序

#### Scenario: [desktop-chat/project-session-list-order] 项目会话顺序

- **WHEN** 用户打开项目页的会话标签
- **THEN** 该项目会话按待处理、运行中、已完成顺序分组展示，ended 会话出现在已完成组，空组不展示，组内按最后用户消息时间倒序稳定排列，不提供状态筛选控件，行内相对时间来自该时间

### Requirement: 会话创建

桌面端 MUST 能创建会话；列表栏顶部「发起会话」与会话列表空态「发起会话」入口 MUST 打开对话框，对话框 MUST 提供必选项目选择，未选择项目 MUST NOT 创建。桌面会话页右侧详情空态 MUST NOT 展示创建会话入口，无论会话列表是否为空。没有项目时 MUST 禁用创建入口并提示先添加项目。两个创建入口 MUST 在悬停时显示提示：无项目时为「请先在项目页添加项目」，有项目时为「发起会话」，且禁用态下 MUST 仍可触发悬停提示。入口与对话框标题 MUST 统一称为「发起会话」。项目页对话框固定当前项目。创建后 MUST 打开新会话。对话框 MUST NOT 展示「选择项目并配置会话工作区」副标题。

#### Scenario: [desktop-chat/create-session] 创建会话

- **WHEN** 用户点击列表栏顶部或会话列表空态的「发起会话」入口，在对话框中选择项目与 Agent 并提交
- **THEN** 桌面端创建绑定该项目的会话并打开其会话视图

#### Scenario: [desktop-chat/empty-detail-no-create-entry] 详情空态不提供创建入口

- **WHEN** 桌面会话页未选中会话并展示右侧详情空态，无论会话列表为空还是非空
- **THEN** 右侧详情空态不显示「发起会话」或任何创建会话按钮；创建入口仅来自列表栏顶部「发起会话」与会话列表空态「发起会话」

#### Scenario: [desktop-chat/new-chat-requires-project] 发起会话项目必选

- **WHEN** 用户点击「发起会话」
- **THEN** 对话框展示项目下拉且没有空选项，未选择项目时创建按钮不可提交

#### Scenario: [desktop-chat/new-chat-no-projects] 无项目时入口不可用

- **WHEN** Daemon 中没有任何项目
- **THEN** 两个「发起会话」入口均禁用；悬停任一入口显示「请先在项目页添加项目」，列表空态说明提示先添加项目

#### Scenario: [desktop-chat/create-entry-tooltip] 创建入口悬停提示

- **WHEN** 用户将指针悬停在列表栏顶部或会话列表空态的「发起会话」入口上
- **THEN** 有项目时显示「发起会话」，无项目时显示「请先在项目页添加项目」；禁用态下提示仍可触发

#### Scenario: [desktop-chat/new-chat-project-default] 发起会话默认项目

- **WHEN** 用户打开「发起会话」对话框
- **THEN** 优先选中当前会话所属项目；否则选中项目页当前项目；否则选中第一个项目

#### Scenario: [desktop-chat/new-chat-no-subtitle] 发起会话不展示副标题

- **WHEN** 用户点击「发起会话」打开对话框
- **THEN** 对话框只展示标题与项目、Agent 等字段，不展示「选择项目并配置会话工作区」副标题

### Requirement: 底部工具栏切换

会话页 MUST 提供 Agent/模式/模型选择器切换；模型选择器合并模型供应商、模型与思考强度。Agent 选择器 MUST 只列出 `installed=true` 的 Agent；未安装 Agent MUST NOT 作为可选项出现。当前 Agent 未安装时，选择器 MUST 保留当前项为不可选，避免出现空白控件。running 或 pending 时 Agent 切换 MUST 禁用，模式与模型选择器 MUST 可用；ended 时所有切换控件 MUST 禁用。

#### Scenario: [desktop-chat/toolbar-disabled] 运行中禁用 Agent

- **WHEN** 会话处于 running 或 pending
- **THEN** Agent 控件禁用，模式与模型选择器可用

#### Scenario: [desktop-chat/toolbar-ended] 结束后禁用切换

- **WHEN** 会话处于 ended
- **THEN** Agent、模式与模型选择器全部禁用

#### Scenario: [desktop-chat/agent-selector-installed-only] 只列出已安装 Agent

- **WHEN** 存在未安装 Agent 且用户打开会话页 Agent 选择器
- **THEN** 下拉不包含未安装 Agent；若当前 Agent 未安装，仅以不可选方式显示当前项

### Requirement: 文件标签工作区数据

“文件”标签 MUST 以目录树列出会话 workspace 的可读文件：按 `/` 分组，目录在前、文件在后并按名称确定性排序；目录默认全部折叠，目录行 MUST 可展开/折叠；文件行 MUST 显示文件名与大小。文件列表 MUST 跳过 `.git`、`.agentgo` 与依赖/缓存目录（如 `node_modules`、`.venv`、`__pycache__`），这些目录 MUST NOT 计入文件数量。文件条目达到上限时 MUST 优先保留浅层路径，MUST NOT 因单个深层目录耗尽全部条目。文件大小 MUST 以 `B`/`KB`/`MB`/`GB` 自适应展示（1024 进制）：小于 1 KB 显示整数 `B`（0 字节显示 `0 B`），MUST NOT 固定使用 KB 或把小于 1 KB 的文件显示为 1 KB；非 `B` 单位数值小于 10 时最多保留 1 位小数（整数不补 `.0`），否则取整。点击文件 MUST 在右侧预览区按需读取；`.md`、`.markdown`（大小写不敏感）文件 MUST 按「桌面文件 Markdown 预览」与「桌面 Markdown 工作区图片」渲染，其余文本文件 MUST 展示文本全文。PNG/JPEG/GIF/WebP/BMP 图片二进制文件 MUST 经工作区图片读取接口在预览区展示图片，加载中 MUST 显示加载状态；超过 20 MiB、读取失败或解码失败 MUST 显示可诊断错误与重试入口，MUST NOT 伪造图片。其他二进制文件 MUST 显示「二进制文件」占位；超限文本、空文件与读取失败 MUST 显示明确状态，失败 MUST 可重试。切换会话 MUST 清空展开状态、选中文件与预览缓存，并恢复目录区展开。读取 MUST 仅限当前会话工作区内的普通文件。空列表 MUST 显示空态。

#### Scenario: [desktop-chat/files-real] 工作区文件树

- **WHEN** 用户打开会话「文件」标签
- **THEN** 文件标签以目录树显示当前会话工作区中的文件名称与大小，并可读取预览

#### Scenario: [desktop-chat/files-tree-collapsed] 目录树默认折叠

- **WHEN** 用户打开存在嵌套目录的会话「文件」标签
- **THEN** 只显示顶层目录与根级文件，目录位于文件之前；嵌套文件在目录展开前不可见

#### Scenario: [desktop-chat/files-tree-toggle] 展开与折叠目录

- **WHEN** 用户点击目录行
- **THEN** 该目录的子项显示或隐藏，其他目录与文件选择保持不变

#### Scenario: [desktop-chat/files-skip-dependency-dirs] 跳过依赖与缓存目录

- **WHEN** 会话工作区包含 `node_modules`、`.venv`、`__pycache__` 等依赖/缓存目录
- **THEN** 「文件」标签不显示这些目录中的文件，其他项目文件正常显示

#### Scenario: [desktop-chat/files-truncation-shallow-first] 上限内优先保留浅层文件

- **WHEN** 工作区文件数超过列表上限且深层目录包含大量文件
- **THEN** 文件列表优先保留根目录与浅层路径的文件，不因单个深层目录耗尽全部条目

#### Scenario: [desktop-chat/file-preview-content] 点击文件预览全文

- **WHEN** 用户点击一个非 Markdown 文本文件行
- **THEN** 客户端按需读取该文件全文并在右侧预览区展示路径、大小与内容

#### Scenario: [desktop-chat/file-preview-binary-image] 图片二进制内嵌预览

- **WHEN** 用户点击一个不超过 20 MiB 的 PNG/JPEG/GIF/WebP/BMP 图片文件
- **THEN** 预览区经工作区媒体读取展示图片并保持预览面板可滚动，不显示二进制占位或伪造文本

#### Scenario: [desktop-chat/file-preview-binary-video] 视频二进制内嵌预览

- **WHEN** 用户点击一个 MP4/M4V/MOV 视频文件
- **THEN** 预览区经本地媒体流展示带原生播放控件与范围请求支持的视频，不显示二进制占位或伪造文本

#### Scenario: [desktop-chat/file-preview-binary-image-error] 图片预览失败可重试

- **WHEN** 图片超过 20 MiB、视频流读取失败或媒体解码失败
- **THEN** 预览区显示可诊断错误与重试入口，文件树、数量与聊天保持可用，不伪造媒体内容

#### Scenario: [desktop-chat/file-preview-binary-truncated] 二进制与超限文件

- **WHEN** 用户点击非媒体二进制文件或超过文本读取上限的文件
- **THEN** 预览区分别显示二进制文件占位或内容已截断的明确提示，不伪造完整内容

#### Scenario: [desktop-chat/file-preview-error] 预览失败可重试

- **WHEN** 文件全文读取失败
- **THEN** 预览区显示可诊断错误与重试入口，文件树、数量与聊天保持可用

#### Scenario: [desktop-chat/file-preview-reset] 切换会话重置预览

- **WHEN** 用户切换会话，或刷新后已选文件不再存在
- **THEN** 展开状态、选中文件与预览缓存被清空，目录区恢复展开，不显示上一会话内容

#### Scenario: [desktop-chat/file-preview-scope] 预览路径受限

- **WHEN** 客户端请求工作区外的路径、目录穿越、`.git`/`.agentgo` 内部路径或逃逸工作区的符号链接
- **THEN** Daemon 拒绝读取并返回错误，预览区不展示工作区外内容

#### Scenario: [desktop-chat/files-size-format] 文件大小按量级显示

- **WHEN** 文件树与预览区展示 3 B、1536 B、123107516 B 与 0 B 的文件
- **THEN** 文件行与预览头部分别显示 `3 B`、`1.5 KB`、`117 MB` 与 `0 B`，不出现「1 KB」替代小于 1 KB 的文件

### Requirement: 桌面文件 Markdown 预览

桌面「文件」标签 MUST 将 `.md`、`.markdown`（大小写不敏感）文件默认渲染为 Markdown，并在预览头部提供「预览 / 源码」切换；源码模式 MUST 展示原始 Markdown 文本，切换文件 MUST 默认回到预览。Markdown 渲染 MUST 遵守助手 Markdown 的安全边界：MUST NOT 执行原始 HTML，链接 MUST 仅对 http、https、mailto 协议可点击。

#### Scenario: [desktop-chat/files-markdown-preview] Markdown 默认渲染

- **WHEN** 用户点击 `.md` 或 `.markdown` 文件
- **THEN** 预览区默认按 Markdown 渲染标题、段落、列表、代码块、表格与链接；非 Markdown 文本文件仍展示纯文本；切换到其他文件后恢复默认预览

#### Scenario: [desktop-chat/files-markdown-source-toggle] 预览与源码切换

- **WHEN** 用户在 Markdown 预览中点击「源码」
- **THEN** 预览区展示原始 Markdown 文本；点击「预览」返回渲染视图，且不重新读取文件

### Requirement: 桌面 Markdown 工作区图片

桌面 Markdown 预览中的工作区相对图片 MUST 内嵌渲染：相对路径 MUST 以 Markdown 文件所在目录解析，以 `/` 开头 MUST 视为工作区根；仅支持 PNG/JPEG/GIF/WebP/BMP，单图上限 MUST 为 20 MiB。远程 http(s)、协议相对、`data:`、工作区外路径、`.git`/`.agentgo` 路径、不支持格式（含 SVG）、超限、损坏或读取失败 MUST 回退为替代文本，MUST NOT 发起外部网络请求，MUST NOT 影响其余 Markdown 内容或把预览置为错误态。Markdown 内容被截断时 MUST 渲染已加载部分并保留既有截断提示。

#### Scenario: [desktop-chat/files-markdown-image] 工作区图片内嵌

- **WHEN** Markdown 引用 `./img/a.png`、`img/a.png` 或 `/assets/a.png` 等工作区相对图片
- **THEN** 图片在预览区内嵌展示；远程、协议相对、`data:`、越界、不支持格式、超限或读取失败的图片只显示替代文本，且不发起外部请求、不影响其余内容

#### Scenario: [desktop-chat/files-markdown-image-scope] 图片路径受限

- **WHEN** 客户端请求工作区外的图片、目录穿越、`.git`/`.agentgo` 内部路径或逃逸工作区的符号链接
- **THEN** Daemon 拒绝读取，预览显示替代文本，不展示工作区外内容

### Requirement: 桌面文件视图布局

「文件」标签标题 MUST 只显示「文件」，MUST NOT 显示「会话工作区中的文件」等描述性副标题。

左侧目录栏 MUST 在栏内顶部提供收起/展开入口；入口 MUST 固定在栏顶，目录行 MUST 在入口下方独立滚动。收起后目录栏 MUST 保留约 40px 的窄栏，窄栏顶部 MUST 只显示展开图标，且该入口 MUST 具有可访问名称；预览区 MUST 占满其余可用宽度。收起与展开 MUST 保持已选文件与目录展开状态；折叠状态 MUST 在「会话」「变更」「文件」标签之间保持；切换会话 MUST 恢复默认展开。

文件预览 MUST 在预览面板内部滚动，MUST NOT 被内容撑高或裁切：长 Markdown（渲染与源码模式）与纯文本 MUST 可在预览区内纵向滚动，内容超过可用宽度时 MUST 可横向滚动；预览头部、显示方式切换与截断提示 MUST 保持可见。

#### Scenario: [desktop-chat/files-no-subtitle] 文件标题无副标题

- **WHEN** 用户打开会话「文件」标签
- **THEN** 标题只显示「文件」，不显示「会话工作区中的文件」等描述性小字

#### Scenario: [desktop-chat/files-pane-collapse] 目录区收起与展开

- **WHEN** 用户点击目录栏顶部的收起入口，随后切换标签再返回
- **THEN** 目录栏收起为约 40px 窄栏且顶部保留展开入口，预览区占满其余宽度，已选文件与目录展开状态保持，收起状态在标签切换间保持；点击展开入口恢复完整目录栏

#### Scenario: [desktop-chat/files-preview-scroll] 长文档在预览区内滚动

- **WHEN** 用户预览超出预览区高度的 Markdown 文档、Markdown 源码或纯文本
- **THEN** 预览内容在预览面板内部垂直滚动，文件路径头部与既有截断提示保持可见，页面整体高度不随内容增长

### Requirement: 桌面端图片能力提示

当前 Agent 或模型未声明 `vision`、或 route 跨协议 gateway 无法保留图片时，只要存在待发送图片，桌面端 MUST 显示「当前模型可能无法看图，将作为文件提供给 Agent」提示，但 MUST 允许发送。

#### Scenario: [desktop-chat/image-non-vision-hint] 非 vision 模型提示

- **WHEN** 用户为不支持 vision 的 Agent/模型添加图片
- **THEN** 缩略图条下方显示降级提示，发送仍可用

### Requirement: Todo 内联清单

桌面 MUST 将 TodoWrite 工具调用渲染为内联待办清单块，MUST NOT 将其归类或显示为文件写入工具。未展开时 MUST 显示完成数与总数摘要；展开后 MUST 按输入顺序显示条目与状态（待处理/进行中/已完成），条目超过 5 项时 MUST 先显示前 5 项与「显示全部」入口。TodoWrite 的清单历史 MUST 按 transcript 顺序保留。

#### Scenario: [desktop-chat/todo-progress] 默认显示完成进度

- **WHEN** transcript 包含 TodoWrite 工具调用且用户未展开
- **THEN** 显示 `N/M 完成` 摘要与待办清单标识，不显示为已更新文件

#### Scenario: [desktop-chat/todo-history] 多次 TodoWrite 按序展示

- **WHEN** 会话包含多次 TodoWrite 调用且用户展开其中一次
- **THEN** 每次调用按 transcript 顺序出现；展开的清单按输入顺序显示条目，超过 5 项时先显示前 5 项与「显示全部」

### Requirement: 子代理摘要展示

桌面 MUST 在 Task 工具块展开后显示子代理摘要：MUST 显示可用的子代理 prompt、子代理文本/thinking 与最终结果；MUST NOT 把子代理内部工具调用渲染为结构化嵌套工具块。子代理过程 MUST NOT 混入主 transcript 顺序。

#### Scenario: [desktop-chat/subagent-summary] Task 摘要包含可用统计

- **WHEN** Task 工具结果包含工具调用次数、tokens 或耗时
- **THEN** 折叠摘要显示可用的工具调用次数、tokens 与耗时；缺失的字段不伪造

#### Scenario: [desktop-chat/subagent-detail] 展开显示子代理摘要内容

- **WHEN** 用户展开带子代理 transcript 的 Task 工具块
- **THEN** 显示子代理 prompt、子代理文本/thinking 与最终结果；子代理内部工具调用不以结构化工具块嵌套显示

### Requirement: 连续工具分组

桌面 MUST 按「显示工具调用块」设置决定过程记录的分组。设置关闭（默认）时，MUST 将同一 turn 内含至少一个工具调用的连续 `toolCall`、`reasoning`、`raw` 记录合并为过程组，单个命令或编辑也 MUST 折叠进过程组摘要；仅由读/搜索工具组成的过程 MUST 合并为读/搜索摘要。设置开启时，MUST 将同一 turn 内连续 Read/Search 工具调用（含单个）合并为一行摘要，命令/编辑等非分组工具 MUST 作为单独工具块展示，同一 turn 内连续 2 个及以上同一 MCP server 的调用 MUST 合并为一行。两种模式均 MUST NOT 跨 turn、跨 `agentSwitch`、跨用户消息或助手文本；`TodoWrite` 与 `Task` MUST 保持独立块并中断过程组；turn 用量摘要 MUST 仍出现在分组之后。

#### Scenario: [desktop-chat/tool-group-read-search] 连续读取/搜索合并

- **WHEN** 设置开启，同一 turn 内出现 1 个及以上连续 Read 或 Search 调用
- **THEN** 显示一行读/搜索摘要；展开后按原顺序显示各成员工具块

#### Scenario: [desktop-chat/tool-group-mcp] 连续 MCP 调用合并

- **WHEN** 设置开启，同一 turn 内连续出现 2 个及以上同一 MCP server 的调用
- **THEN** 显示一行 `调用了 {server} {n} 次` 摘要；不同 server 的调用不合并

#### Scenario: [desktop-chat/process-group-merge] 合并模式下工具/思考/Raw 合并

- **WHEN** 设置关闭，同一 turn 内连续出现至少 1 条工具调用（含命令或编辑）以及可选的 thinking/raw 记录
- **THEN** 这些记录显示为过程组摘要，而不是逐条工具块与 thinking 行；单个命令/编辑也折叠

#### Scenario: [desktop-chat/tool-switch-display] 显示工具调用块开关

- **WHEN** 设置关闭或开启时同一 turn 内出现命令或编辑工具调用
- **THEN** 关闭时折叠在过程组摘要中；开启时作为单独工具块展示且默认折叠，展开后显示工具详情

#### Scenario: [desktop-chat/process-group-boundaries] 过程组边界与排除项

- **WHEN** 过程记录之间出现用户消息、助手文本、`agentSwitch`、turn 变化，或出现 TodoWrite/Task
- **THEN** 过程组在该处断开；TodoWrite 与 Task 保持独立块，不并入过程组

#### Scenario: [desktop-chat/tool-group-turn-summary] 分组不改变轮次摘要位置

- **WHEN** 分组是某个完成 turn 的最后一项
- **THEN** 该 turn 的用量摘要仍显示在分组之后；分组不跨 turn 或 `agentSwitch`

### Requirement: 过程组摘要与展开

摘要分组 MUST 默认折叠，摘要行 MUST 显示摘要文案与位于右侧的 `▸`/`▾` 展开/收起三角形标记，MUST NOT 显示 `ctrl+o` 快捷键提示。存在进行中的工具成员时，摘要行 MUST 原地更新为当前活动的动作标题，并在标题左侧固定宽度的标记槽位中显示运行中标记 `✻`；右侧状态区 MUST 只保留失败计数与展开/收起三角形标记，MUST NOT 额外插入随后移除的独立活动子行；折叠态仅在存在进行中成员时显示预览行：进行中成员为命令时为 `└ $` 单行命令预览，否则在存在已结束成员时为 `⎿` 最近完成工具的结果预览；摘要标题与其下的预览行 MUST 与助手正文文本列对齐，运行/完成切换时 MUST NOT 左右跳动。过程组全部成员均已结束（成功、失败或取消）时，同一摘要行 MUST 原地更新为摘要文案，折叠态 MUST NOT 显示预览行（MUST NOT 保留结果或错误预览）。摘要展开后 MUST 按原顺序显示全部成员，成员 MUST 仍可单独展开（进行中成员以活动块展示）。桌面仅支持点击摘要行切换展开，MUST NOT 绑定 `Ctrl+O` 快捷键；摘要 MUST NOT 逐条展示已完成读/搜索工具。

#### Scenario: [desktop-chat/process-group-summary] 摘要计数与失败/运行状态

- **WHEN** 过程组包含命令、搜索、读取、thinking、raw 及失败或运行中的工具
- **THEN** 运行中摘要行在左侧固定槽位显示进行中标记 `✻`，其后显示当前活动标题与预览，无额外活动子行，右侧保留 `▸` 展开三角；全部成员结束后同一摘要行保留左侧槽位但不显示 `✻`，在相同标题列显示总项数、非零分类计数、失败数且不显示预览行，右侧仍保留 `▸` 展开三角

#### Scenario: [desktop-chat/process-group-expand] 展开过程组

- **WHEN** 用户点击摘要行
- **THEN** 按原顺序显示全部成员块（进行中成员显示为活动块），右侧三角从 `▸` 切为 `▾`，成员仍可单独展开；再次点击后回到折叠状态且摘要行保留运行/完成状态

### Requirement: 用户长消息截断

桌面 MUST 将超过 10000 字符的用户消息截断为前 2500 字符与后 2500 字符，并在中间显示隐藏行数与约计大小；该截断 MUST NOT 提供展开入口。10000 字符及以下 MUST 完整显示。附件与本地命令 MUST 不受影响。

#### Scenario: [desktop-chat/user-prompt-truncation] 超长用户消息截断

- **WHEN** 用户消息超过 10000 字符
- **THEN** 显示前 2500 与后 2500 字符，并在中间显示隐藏行数与约计大小；10000 字符及以下完整显示

#### Scenario: [desktop-chat/user-prompt-no-expand] 截断不可展开

- **WHEN** 用户消息已被截断
- **THEN** 截断标记与首尾内容保持不变，不显示中间段，也不提供展开入口

### Requirement: 权限详情裁剪

桌面权限请求卡 MUST 将详情默认裁剪到 8 个视觉行（按估算列宽 80），超出 MUST 显示隐藏行数与展开入口；允许/拒绝按钮 MUST 始终可见。展开后 MUST 显示完整详情。

#### Scenario: [desktop-chat/permission-detail-crop] 权限详情默认裁剪

- **WHEN** 权限请求详情超过 8 个视觉行
- **THEN** 卡片默认只显示前 8 行与隐藏行数；允许/拒绝按钮可见；展开后显示完整详情

### Requirement: 切换 Agent 的模型回退与切换原子提交

切换 Agent 时，桌面端 MUST 先获取目标 Agent 的模型列表；若当前模型不在目标 Agent 的可选范围，MUST 选出回退模型，并与目标 Agent 在同一次 `SetSessionAgent` 请求中提交。切换期间 MUST NOT 并发提交独立的模型切换请求。成功后若模型发生变化，客户端 MUST 提示模型已调整；目标 Agent 没有任何可用模型或切换被拒绝时，MUST 保持原 Agent 与原模型并提示原因。

#### Scenario: [desktop-chat/agent-switch-model-atomic] 一次请求携带回退模型

- **WHEN** 当前模型不在目标 Agent 的可选范围且有可用回退模型，用户切换 Agent
- **THEN** 客户端只提交一次携带目标 Agent 与回退模型/effort 的切换请求，成功后提示模型已调整，且不并发提交独立的模型切换请求

#### Scenario: [desktop-chat/agent-switch-model-atomic-none] 目标 Agent 无可用模型

- **WHEN** 目标 Agent 没有任何可用模型，用户切换 Agent
- **THEN** 客户端不提交切换，保持原 Agent 与原模型，并提示原因

#### Scenario: [desktop-chat/agent-switch-model-atomic-error] 切换失败保持原选择

- **WHEN** 携带回退模型的 Agent 切换被服务端拒绝
- **THEN** 客户端保持原 Agent 与原模型，并提示拒绝原因

### Requirement: 模型自动调整时间线提示

桌面端在模型被自动调整时（切换 Agent 后当前选择不在新范围而回退，或当前模型因未登录被隐藏而自动回退）MUST 在 transcript 中按 Daemon durable `session.model.changed` 事件的时间线位置显示「模型已调整为 X」分割线：由切换 Agent 触发的调整 MUST 紧接「已切换至 X · 历史记录已保留」分割线之后。该提示 MUST 随会话历史持久保留，重新水合、重开或重连会话以及后续 turn 完成（`turn.completed` / `turn.failed` / `turn.canceled`）后 MUST 仍存在。该提示 MUST NOT 通过临时 `chat-notice` 呈现，MUST NOT 渲染在消息列表末尾，MUST NOT 因后续 turn 结束或切换会话被清除。用户手动选择模型，以及仅调整思考强度而模型未变时，MUST NOT 显示该分割线或其它模型调整提示。

#### Scenario: [desktop-chat/model-adjusted-transcript-note] 自动调整作为时间线分割线持久展示

- **WHEN** 切换 Agent 导致桌面端回退模型，或未登录隐藏当前模型触发自动回退，Daemon 发出 `session.model.changed`
- **THEN** transcript 在该事件位置显示「模型已调整为 X」分割线（切换 Agent 时位于「已切换至 X」之后），不出现 `chat-notice`；重开会话以及随后一条回复完成（turn 终态事件）后分割线仍然保留

#### Scenario: [desktop-chat/model-adjusted-manual-silent] 手动切换模型不显示调整提示

- **WHEN** 用户在模型选择器中手动切换模型或仅调整思考强度
- **THEN** transcript 不显示模型调整分割线，也不显示临时通知

### Requirement: 修改会话名称

桌面端 MUST 在会话行操作菜单中提供「修改名称」入口；该入口 MUST 在 running 与 pending 会话上也可用。点击后 MUST 打开预填当前原始 `Session.title` 的对话框。保存 MUST 调用 Daemon `SetSessionTitle`；成功后 MUST 立即更新侧边栏、项目页与当前会话头部显示的会话名称，MUST NOT 要求重新选中会话或重启应用。输入规范化后为空时 MUST 禁用保存并 MUST NOT 提交。失败时 MUST 在对话框内显示可诊断错误并保留输入，MUST NOT 关闭对话框或改动列表名称。

#### Scenario: [desktop-chat/session-rename-menu] 行菜单入口

- **WHEN** 用户打开任一会话行的操作菜单
- **THEN** 菜单显示「修改名称」与「删除会话」；running 或 pending 时删除项禁用，但修改名称项仍可用

#### Scenario: [desktop-chat/session-rename-updates] 保存后立即更新

- **WHEN** 用户修改当前会话或未选中会话的名称并保存
- **THEN** 侧边栏与项目页对应行的名称立即更新；修改当前会话时头部标题同步更新，无需重新选中或重启应用

#### Scenario: [desktop-chat/session-rename-empty] 空名称禁用保存

- **WHEN** 对话框中的名称输入为空或仅空白
- **THEN** 保存按钮禁用，不调用 Daemon

#### Scenario: [desktop-chat/session-rename-error] 失败保留对话框

- **WHEN** Daemon 拒绝或调用失败
- **THEN** 对话框保持打开并显示可诊断错误，输入与会话名称保持不变

### Requirement: 打开会话工作目录

桌面端 MUST 在会话行操作菜单中依次提供「修改名称」「打开工作目录」「删除会话」；「打开工作目录」在 running 与 pending 会话上 MUST 同样可用。选择后 MUST 用系统文件管理器打开该会话的工作区目录（worktree 会话为对应 worktree 目录），MUST NOT 打开其他会话的目录。工作区路径为空时 MUST NOT 调用系统打开并 MUST 显示失败提示；系统文件管理器打开失败或调用异常时 MUST 同样显示失败提示，MUST NOT 崩溃或保留菜单打开状态。

#### Scenario: [desktop-chat/session-open-working-directory] 菜单打开工作目录

- **WHEN** 用户打开任一会话行的操作菜单并选择「打开工作目录」
- **THEN** 菜单依次显示「修改名称」「打开工作目录」「删除会话」；系统文件管理器打开该会话的工作区目录，running 或 pending 会话同样可用

#### Scenario: [desktop-chat/session-open-working-directory-error] 路径不可用提示失败

- **WHEN** 会话没有工作区路径，或系统文件管理器打开失败
- **THEN** 菜单关闭并显示「打开工作目录失败」提示，不崩溃

### Requirement: 桌面变更二进制预览对话框

桌面「变更」标签中的二进制变更 MUST 在点击文件行时打开对话框预览，MUST NOT 在列表行内展开；非二进制变更 MUST 保持行内 diff 展开/折叠。对话框 MUST 显示文件路径与二进制状态；非删除状态的 PNG/JPEG/GIF/WebP/BMP 图片与 MP4/M4V/MOV 视频 MUST 按需加载并展示，MUST NOT 在列表打开或对话框关闭时请求媒体。图片 MUST 复用工作区图片读取链路并受 20 MiB 上限约束；视频 MUST 经本地媒体流按需加载并支持范围请求。媒体读取失败 MUST 显示可重试错误。删除状态 MUST 显示「文件已删除」占位且 MUST NOT 请求图片数据；其他二进制 MUST 显示不可预览的明确占位。对话框 MUST 支持关闭按钮、点击遮罩与 Escape 关闭，关闭后 MUST 保留变更列表与计数。

#### Scenario: [desktop-chat/changes-binary-image] 点击图片变更打开对话框

- **WHEN** 用户点击一个非删除状态的图片二进制变更行
- **THEN** 打开预览对话框并读取当前工作区文件展示图片；对话框关闭或点击其他变更前不请求图片，列表行内不展开图片

#### Scenario: [desktop-chat/changes-binary-video] 点击视频变更打开对话框

- **WHEN** 用户点击一个非删除状态的 MP4/M4V/MOV 视频变更行
- **THEN** 打开预览对话框并经本地媒体流展示带原生播放控件与范围请求支持的视频；对话框关闭或点击其他变更前不请求媒体

#### Scenario: [desktop-chat/changes-binary-deleted] 删除的图片变更占位

- **WHEN** 用户点击一个状态为删除的图片二进制变更行
- **THEN** 对话框内显示「文件已删除」占位，MUST NOT 请求图片数据，其他变更与计数保持不变

#### Scenario: [desktop-chat/changes-binary-other] 其他二进制对话框占位

- **WHEN** 用户点击非图片二进制变更行
- **THEN** 对话框内显示二进制文件不可预览的明确占位，MUST NOT 伪造内容或发起图片读取

#### Scenario: [desktop-chat/changes-binary-close] 关闭二进制预览对话框

- **WHEN** 用户点击对话框关闭按钮、点击遮罩或按 Escape
- **THEN** 对话框关闭，变更列表、选中标签、计数与滚动位置保持可用

### Requirement: 聊天本地文件链接预览

桌面端会话聊天 MUST 识别助手消息中的本地文件 Markdown 链接（绝对路径、`file://` 与工作区相对路径）以及普通段落中的绝对文件路径，并渲染为可点击的预览入口。`file://` 与绝对路径 MUST 使用当前会话的 `projectPath` 转换为工作区相对路径；相对路径 MUST 以工作区根解析并解码 URL 编码。仅当目标位于工作区内时，MUST 切换到「文件」页并打开该文件的既有预览。协议相对 URL、其它 URL scheme、反斜杠、`.git`/`.agentgo`、无法解码或越出工作区的路径 MUST NOT 打开文件或调用文件 RPC，越界路径只展示「不在当前工作区」提示。危险 URL scheme MUST NOT 渲染为可点击入口；代码块与内联代码中的路径 MUST NOT 自动识别。

#### Scenario: [desktop-chat/local-file-link-preview] Markdown 本地链接打开预览

- **WHEN** 助手消息包含 `[打开成片](/Users/.../workspace/output/video.mp4)`，且路径位于当前会话工作区内
- **THEN** 该链接渲染为可点击入口；点击后切换到「文件」页并展示该视频的预览

#### Scenario: [desktop-chat/local-file-relative-link-preview] 相对 Markdown 链接打开预览

- **WHEN** 助手消息包含 `[查看成片](videos/%E6%88%90%E7%89%87.mp4)` 工作区相对链接，且目标位于当前会话工作区内
- **THEN** 该链接渲染为可点击入口；点击后按工作区根解析并解码路径，切换到「文件」页打开该文件预览

#### Scenario: [desktop-chat/local-file-path-preview] 纯文本路径打开预览

- **WHEN** 助手消息的普通段落包含工作区内的绝对文件路径
- **THEN** 路径旁渲染预览入口；点击后切换「文件」页并打开该文件的预览

#### Scenario: [desktop-chat/local-file-outside-workspace] 工作区外路径不可预览

- **WHEN** 本地链接或路径指向当前会话工作区之外
- **THEN** 桌面端展示「不在当前工作区」提示，不读取该文件

#### Scenario: [desktop-chat/local-file-link-unsafe] 危险链接不可点击

- **WHEN** 聊天消息包含 `javascript:` 等非 http(s)/mailto 且非本地文件的链接
- **THEN** 不渲染为可点击入口，也不调用任何预览逻辑

### Requirement: 返回聊天定位底部

桌面端从聊天切换到「文件」或「变更」页后，通过会话标签或会话列表返回聊天时 MUST 定位到最新消息（底部），MUST NOT 恢复进入前的滚动位置。切换会话或从其他导航进入聊天同样 MUST 定位到最新消息。切换文件/变更页 MUST NOT 卸载聊天区；返回聊天 MUST NOT 出现空白闪动或中间位置停留。

#### Scenario: [desktop-chat/return-to-chat-bottom] 从文件页返回聊天定位底部

- **WHEN** 用户从聊天进入文件预览后点击会话标签或会话列表中的当前会话
- **THEN** 聊天定位到最新消息（底部），不恢复进入预览前的滚动位置

#### Scenario: [desktop-chat/session-reselect-scroll-bottom] 点击会话回到最新消息

- **WHEN** 用户在文件预览页点击会话列表中的当前会话
- **THEN** 聊天回到会话标签并定位到最新消息（底部）

#### Scenario: [desktop-chat/return-to-chat-stable] 返回聊天无空白闪动

- **WHEN** 用户从文件/变更页返回聊天
- **THEN** 聊天区保持挂载并直接展示最新消息，不出现空白闪动、虚拟列表重建抖动或停留在顶部

### Requirement: 桌面会话上下文窗口进度

桌面 MUST 在会话头部显示当前模型的上下文窗口环形进度；仅当 `usedTokens` 与 `windowTokens` 均有效时显示，否则 MUST 隐藏。悬停 MUST 展示已用 tokens、窗口 tokens、百分比、剩余 tokens 与当前模型；百分比 MUST 按 `usedTokens / windowTokens` 四舍五入并截断到 0–100。60–84% MUST 使用警告色，≥85% MUST 使用危险色并提示可 `/compact`。切换 Agent 或模型后 MUST 隐藏，直到新 turn 上报。

#### Scenario: [desktop-chat/context-usage-ring] 显示环形进度

- **WHEN** 会话收到有效的 `contextUsage`
- **THEN** 会话头部在标签左侧显示环形进度，弧长与百分比一致

#### Scenario: [desktop-chat/context-usage-hover] 悬停查看详情

- **WHEN** 用户将鼠标悬停在环形进度上
- **THEN** 显示已用/窗口 tokens、百分比、剩余 tokens 与当前模型

#### Scenario: [desktop-chat/context-usage-levels] 阈值颜色与超限

- **WHEN** 上下文用量为 60–84% 或 ≥85%
- **THEN** 分别使用警告色与危险色；≥85% 显示 `/compact` 提示；used 超过 window 时显示 100%

#### Scenario: [desktop-chat/context-usage-unavailable] 无数据隐藏

- **WHEN** 没有 `contextUsage`、窗口无效或切换 Agent/模型后尚无新数据
- **THEN** 不显示环形进度，不显示伪造百分比

### Requirement: 运行中发送消息（Steering）

当会话 running/pending、当前 Agent 声明 steering、输入框存在非空普通文本时，桌面端 MUST 在 composer 原位显示发送按钮（与已完成发送按钮同位置、尺寸与强调色），点击或 Enter MUST 调用 `SteerTurn`，MUST NOT 调用 `StartTurn`；成功后 MUST 清空输入、把消息显示在 transcript 中、保持 turn 标识与会话状态，并在输入清空后使按钮回到中断。steering 失败 MUST 恢复输入、移除乐观消息并显示可读错误，MUST NOT 静默丢弃。输入以 `/` 开头时 MUST NOT 注入；存在待发图片时 MUST NOT 注入，按「运行中带附件发送排队」处理。running 但 active turn 尚处于 starting 窗口（active turn 未知）时 MUST NOT 提供 steering 发送入口。pending 时注入 MUST NOT 响应或取消未决权限请求。

#### Scenario: [desktop-chat/composer-steer] 运行中输入切换为发送并注入

- **WHEN** 会话 running，Agent 声明 steering，用户输入普通文本并点击发送或按 Enter
- **THEN** 调用 `SteerTurn` 且不调用 `StartTurn`；输入清空，消息立即出现在 transcript，turn 继续运行，按钮因输入为空回到中断

#### Scenario: [desktop-chat/composer-steer-unsupported] 不支持时保持中断

- **WHEN** 会话 running，Agent 未声明 steering，用户输入普通文本
- **THEN** composer 仍显示中断按钮；按 Enter 提示“当前 Agent 不支持运行中发送消息”，点击按钮仍中断当前 turn；不调用 `SteerTurn`，输入保留

#### Scenario: [desktop-chat/composer-steer-failure] 注入失败恢复草稿

- **WHEN** steering 请求被拒绝或调用失败
- **THEN** 移除该条乐观消息、恢复输入草稿并显示可读错误，turn 状态不变

#### Scenario: [desktop-chat/composer-steer-pending] 权限等待中注入

- **WHEN** 会话 pending，Agent 声明 steering，用户输入普通文本并发送
- **THEN** 调用 `SteerTurn`，消息出现在 transcript，权限卡片保持待处理，会话仍为 pending

### Requirement: 运行中追加失败的恢复

当 `steerTurn` 以 `steering_not_delivered` 失败时，桌面端 MUST 移除对应乐观用户消息、恢复草稿，并显示本地化的“本轮已结束，消息未发送”提示；MUST NOT 保留重复的用户气泡，MUST NOT 改变 turn 状态。

#### Scenario: [desktop-chat/composer-steer-turn-ended] 本轮结束时回滚追加

- **WHEN** 用户在运行中发送消息，但 Daemon 以 `steering_not_delivered` 拒绝
- **THEN** 乐观消息被移除，草稿恢复，界面提示本轮已结束且消息未发送

### Requirement: 运行中带附件发送排队

会话 running/pending 时，若 composer 存在待发图片，桌面端 MUST 将用户发送的文本与已就绪图片作为一条排队项加入该会话的本地 FIFO 队列，MUST NOT 调用 `SteerTurn` 或 `StartTurn`，MUST NOT 提示图片不支持运行中发送；图片尚未就绪时 MUST NOT 入队且发送入口 MUST 禁用。入队后 MUST 清空输入与待发图片，并在输入区显示排队项（文本、附件缩略图、“本轮结束后发送”标记与移除入口）。纯文本 steering 行为不变；以 `/` 开头且带附件的输入 MUST 按斜杠命令限制处理，MUST NOT 入队。队列非空时其他手动发送 MUST 追加到队尾以保持顺序。

当前 turn 进入 completed、不存在 active turn 且模型可发送时，桌面端 MUST 按 FIFO 自动以正常 `StartTurn` 流程发送队首（携带文本与 `attachment_ids`），成功后移出队列并显示乐观用户消息；同一时刻 MUST 最多发送一条，后续项等待下一轮结束。自动发送失败时 MUST 恢复队首到队列、移除乐观消息、保留可重试入口并显示可读错误，MUST NOT 静默丢弃。会话 ended 时 MUST NOT 自动发送并 MUST 提示。队列 MUST 保存在设备本地草稿存储，会话切换或应用重启后恢复；排队 MUST NOT 跨设备同步。

#### Scenario: [desktop-chat/queued-attachment-flush] 本轮结束后自动发送

- **WHEN** 会话 running，composer 存在已就绪图片与文本，用户点击发送；随后当前 turn 完成
- **THEN** 运行中不调用 `SteerTurn`/`StartTurn`，显示排队项并清空输入与待发图片；turn 完成后自动调用 `StartTurn` 发送队首文本与 `attachment_ids`，成功后移除排队项

#### Scenario: [desktop-chat/queued-attachment-failure] 自动发送失败保留并重试

- **WHEN** 排队项在当前 turn 完成后自动 `StartTurn` 失败
- **THEN** 乐观用户消息被移除，排队项恢复并显示可读错误与重试入口；用户重试后再次调用 `StartTurn`，成功后移除排队项

### Requirement: 桌面端导入入口

桌面端会话页列表栏 MUST 在「发起会话」同一行提供「导入 CLI 会话」入口；项目页 MUST 在内容头部「发起会话」右侧提供同样样式的导入入口。两处入口 MUST 打开同一个导入对话框。

#### Scenario: [desktop-chat/import-entry-sessions] 会话页导入入口

- **WHEN** 用户在会话页列表栏点击「导入 CLI 会话」
- **THEN** 打开导入对话框，展示已安装 Agent 列表

#### Scenario: [desktop-chat/import-entry-projects] 项目页导入入口

- **WHEN** 用户在项目页选择项目后点击内容头部的导入按钮
- **THEN** 打开同一个导入对话框

### Requirement: 桌面端导入对话框

导入对话框 MUST 使用与「发起会话」对话框一致的单一表单布局，MUST NOT 使用左右分栏选择。对话框 MUST 说明导入后继续对话会新建原生会话、不占用也不修改原 CLI 会话。打开对话框时 MUST 只加载已安装 Agent，未选择 Agent 前 MUST NOT 请求项目/会话列表；会话区域 MUST 常显并在未选择 Agent 时提示选择 Agent。从会话页打开时 MUST 依次选择 Agent、原生项目与原生会话；选择 Agent 后 MUST 等待用户主动选择项目，MUST NOT 自动选中项目或提前请求会话列表；从项目页打开时 MUST 固定使用当前项目，MUST NOT 要求再次选择项目。关闭对话框 MUST 清空 Agent、项目、会话的选择与错误状态，再次打开 MUST 从空状态开始。桌面端 MUST 自动拉取全部分页并一次展示全部原生项目与所选项目的全部原生会话，MUST NOT 展示「加载更多」。已导入会话 MUST 显示标记且不可再次导入。提交成功后 MUST 关闭对话框并打开导入的会话；失败 MUST 保留对话框并展示错误。

#### Scenario: [desktop-chat/import-dialog-manual-selection] 手动逐级选择与关闭重置

- **WHEN** 用户从会话页打开导入对话框并选择 Agent
- **THEN** 项目下拉保持空选择，不自动选中项目，也不请求会话列表；用户主动选择项目后才加载该项目下的会话
- **AND** 关闭对话框后再次打开时，Agent、项目与会话选择均为空

#### Scenario: [desktop-chat/import-dialog-paging] 一次加载全部

- **WHEN** 用户从会话页选择 Agent 与项目，且项目或会话超过一页
- **THEN** 对话框自动拉取后续页并一次展示全部项目/会话，不展示「加载更多」，且不重复已有项

#### Scenario: [desktop-chat/import-dialog-project-scoped] 项目页使用当前项目

- **WHEN** 用户从项目页打开导入对话框并选择 Agent
- **THEN** 对话框展示当前项目并跳过项目选择，直接列出该项目下的原生会话

#### Scenario: [desktop-chat/import-dialog-new-session] 新建会话说明

- **WHEN** 用户打开导入对话框
- **THEN** 对话框展示「导入后继续对话会新建原生会话，不占用原 CLI 会话」的说明

#### Scenario: [desktop-chat/import-dialog-success] 导入成功

- **WHEN** 用户选择一条未导入会话并确认导入
- **THEN** 对话框关闭，桌面端切到会话页并打开该会话；会话列表与项目列表刷新

#### Scenario: [desktop-chat/import-dialog-failure] 导入失败

- **WHEN** 导入请求失败
- **THEN** 对话框保持打开并展示可诊断错误，不改变当前选中会话

### Requirement: 运行中注入的用户消息带标记

桌面端 MUST 在运行中注入（steering）的用户消息上显示可读的「运行中追加」标记，MUST 与普通新 turn 的用户消息区分；标记 MUST NOT 出现在普通用户消息或本地命令上，乐观项回滚后 MUST NOT 留下标记。标记为展示元数据，MUST NOT 改变消息内容、顺序或 turn 语义。

#### Scenario: [desktop-chat/steered-user-marker] 注入消息显示标记

- **WHEN** 用户在 running 会话中注入一条普通文本消息，且该消息出现在 transcript 中（乐观项或 durable 行）
- **THEN** 该用户消息显示「运行中追加」标记，其他用户消息不显示

### Requirement: 模型切换即时生效提示

运行中切换模型或 effort 时，桌面端 MUST 立即更新选择；无 active turn 时 MUST NOT 显示切换提示。当前 turn MUST NOT 显示“本轮结束后生效”。客户端 MUST NOT 因切换成功显示“已应用到当前轮”或“已重启当前轮以应用新设置”等切换成功提示。失败时 MUST 显示错误并把选择器回滚到实际 desired；live 失败 MUST NOT 假装已应用，restart 中断后启动失败 MUST 显示可诊断错误。

#### Scenario: [desktop-chat/model-live-applied] live 即时生效

- **WHEN** 用户在运行中切换模型，Daemon 返回 live 成功
- **THEN** 控件显示新模型，当前 turn 继续且后续请求使用新模型，且不显示切换成功提示

#### Scenario: [desktop-chat/model-restarted] restart 已重启当前轮

- **WHEN** 用户在运行中切换模型，Daemon 返回 restart 成功
- **THEN** 控件显示新模型，transcript 保留旧轮取消标记与新轮输出，且不显示切换成功提示

#### Scenario: [desktop-chat/model-switch-failure] 失败回滚

- **WHEN** 模型切换返回错误
- **THEN** 控件回滚到实际 desired，显示可诊断错误，不显示成功提示

### Requirement: 模式切换即时生效提示

运行中或待处理时切换模式，桌面端 MUST 立即更新选择；live 切换 MUST NOT 中断当前 turn；restart 切换 MUST 显示旧轮取消与新轮开始。客户端 MUST NOT 因切换成功显示“已应用到当前轮”或“已重启当前轮以应用新设置”等切换成功提示；无 active turn 时 MUST NOT 显示切换提示。失败时 MUST 显示错误并回滚选择。会话 ended 时 MUST 禁用模式选择器。

#### Scenario: [desktop-chat/mode-live-applied] live 模式已应用

- **WHEN** 用户在运行中把模式从 default 切换到 plan，Daemon 返回 live 成功
- **THEN** 控件显示 plan，当前 turn 不中断，且不显示切换成功提示

#### Scenario: [desktop-chat/mode-restarted] restart 模式已重启当前轮

- **WHEN** 用户在运行中切换模式，Daemon 返回 restart 成功
- **THEN** 控件显示新模式，新 turn 以新模式运行，且不显示切换成功提示

#### Scenario: [desktop-chat/mode-switch-failure] 模式切换失败回滚

- **WHEN** 模式切换返回错误
- **THEN** 控件回滚到实际 desired，显示错误，不显示成功提示

### Requirement: 计划审批卡片

桌面端收到 `plan.approval.requested` 时 MUST 显示独立的计划审批卡，包含计划正文（Markdown）、适配器声明的选项、可选上下文用量与处理中/错误状态；MUST NOT 复用通用权限卡的 allow/deny 语义。选项 MUST 按声明顺序渲染；feedback 选项 MUST 提供文本输入并在非空时提交；已知 id 使用本地化文案，未知 id 回退 label 或 id。提交 MUST 调用 `RespondPlanApproval`，成功后按 resolved 事件禁用卡片；失败 MUST 保留可重试状态并显示错误。计划审批卡 MUST 作为 transcript 条目按事件顺序渲染，MUST NOT 固定追加在 transcript 末尾；resolved 后 MUST 保留在原位置并显示用户选择的选项文案。

#### Scenario: [desktop-chat/plan-card] 展示计划与选项

- **WHEN** 桌面端收到计划审批请求
- **THEN** transcript 显示计划正文、声明选项与可得的上下文用量，不显示普通权限允许/拒绝按钮

#### Scenario: [desktop-chat/plan-card-order] 计划卡按事件顺序出现

- **WHEN** 计划请求事件之后同一 turn 还有执行输出，随后收到 resolved
- **THEN** 计划卡位于后续输出之前、turn 摘要之前，只有一张卡，resolved 后仍在原位置

#### Scenario: [desktop-chat/plan-accept-edits-label] auto 不可用时的回退选项

- **WHEN** 计划审批的第一项 id 为 accept_edits
- **THEN** 桌面端显示本地化“是，自动接受编辑”，选项按声明顺序渲染，feedback 仍是可选中的第三项

#### Scenario: [desktop-chat/plan-option-feedback] 反馈输入与提交

- **WHEN** 用户选择 feedback 选项并输入文本
- **THEN** 桌面端以该文本调用 `RespondPlanApproval`，空文本不提交；resolved 后显示所选反馈选项与反馈文本

#### Scenario: [desktop-chat/plan-card-resolved] 已处理后禁用

- **WHEN** 桌面端收到该审批的 resolved 事件
- **THEN** 卡片在原位置显示用户选择的选项文案并禁用所有选项；superseded/canceled/error 显示对应状态，不显示成功

#### Scenario: [desktop-chat/plan-card-error] 响应失败可重试

- **WHEN** `RespondPlanApproval` 返回错误
- **THEN** 卡片保留选项与反馈输入，显示可诊断错误，允许重试或取消

### Requirement: 会话列表 Git 分支状态

桌面端侧边栏与项目页会话行 MUST 在会话快照携带 Git 状态时，用副行分支名的背景色表达状态：`uncommitted` 使用警示色背景，`unmerged` 使用强调色背景，标签文字 MUST 使用高对比前景色。MUST NOT 展示独立的 Git 状态圆点；MUST NOT 带常驻可见的 Git 状态文字。MUST 提供悬停说明与可访问名称，说明 MUST 包含「未提交」或「未合并」及对应数量。状态缺失（干净、无新增提交、已合并、非 Git、探测失败）时 MUST NOT 给分支名加状态背景。列表刷新（轮询、窗口聚焦、项目页数据刷新）MUST 更新分支名背景色；`session.updated` 事件快照省略状态时客户端 MUST 保留已有状态，直至下一次列表全量读取。会话执行状态 MUST 只通过状态分组标题表达，MUST NOT 在会话行内单独展示。

#### Scenario: [desktop-chat/session-git-dot] 以分支名背景色展示未提交与未合并

- **WHEN** 会话快照携带 `uncommitted` 或 `unmerged`
- **THEN** 侧边栏与项目页会话行的分支名显示对应颜色的状态背景与高对比文字，不显示独立圆点与常驻可见状态文字，悬停与可访问名称说明「未提交 · n 项变更」或「未合并 · 分支 x 有 n 个提交未合入其他分支」

#### Scenario: [desktop-chat/session-git-dot-absent] 无状态不加分支背景

- **WHEN** 会话干净、无新增提交、已合并、非 Git 或探测失败
- **THEN** 分支名保持普通文本，不显示状态背景，也不显示占位或独立圆点

#### Scenario: [desktop-chat/session-git-dot-refresh] 刷新更新且事件不丢失

- **WHEN** 列表轮询或窗口聚焦返回新的 Git 状态，或 `session.updated` 事件快照省略该状态
- **THEN** 新状态更新分支名背景色；事件省略状态时保留既有状态，直到下一次列表全量读取按新快照更新或清除

#### Scenario: [desktop-chat/session-git-dot-project-page] 项目页会话行展示分支状态

- **WHEN** 用户打开项目页的会话标签
- **THEN** 项目页会话行的分支名同样按 Git 状态显示背景色，会话执行状态只由所属分组标题表达，不在行内重复展示

### Requirement: Composer 输入框随内容增高并限制为 10 行

桌面会话页 composer 文本输入框 MUST 随输入内容自动增高：输入单行时保持单行最小高度（44px），多行时随内容增高；最大高度 MUST 为 10 行（字号 15px、行高 1.6，含上下内边距共 254px）。输入内容超过 10 行时输入框高度 MUST 保持 10 行上限并在输入框内滚动，MUST NOT 继续撑高 composer。自动增高 MUST NOT 改变发送/中断按钮、附件入口与斜杠命令菜单的既有行为。

#### Scenario: [desktop-chat/composer-input-grow-to-ten-lines] 输入框随内容增高至 10 行封顶

- **WHEN** 用户在桌面会话页 composer 输入 1 行、多行直至超过 10 行文本
- **THEN** 输入框在 1 行时为单行最小高度（44px），多行时随内容增高；达到 10 行时高度为 254px，继续输入时高度不再增长，超出内容在输入框内滚动

### Requirement: 桌面会话切换复用已加载视图

桌面端切回本次运行中已打开并加载过的会话时，MUST 立即复用该会话已加载的 transcript 与状态，MUST NOT 先清空为空白再从事件游标 0 全量读取历史。恢复缓存后 MUST 从已应用游标继续同步 durable 与 live 增量，补齐离开期间的新事件。Daemon 报告会话不存在或事件游标回退时，MUST 丢弃该会话缓存并重新加载。缓存 MUST 有界并采用最近最少使用淘汰。切换会话仍 MUST 定位到最新消息（底部）。

#### Scenario: [desktop-chat/session-switch-cache-restore] 切回已打开会话复用缓存并增量同步

- **WHEN** 用户先打开会话 A 完成加载，切换到会话 B，再切回会话 A
- **THEN** 会话 A 的历史内容立即从内存缓存恢复显示，不重新全量读取历史事件；离开期间产生的新事件按游标增量补齐

#### Scenario: [desktop-chat/session-switch-cache-invalidate] 会话不存在或游标回退时丢弃缓存

- **WHEN** 切回已缓存会话时 Daemon 报告会话不存在或服务端事件游标小于缓存游标
- **THEN** 丢弃该会话缓存并重新加载最新会话数据

#### Scenario: [desktop-chat/session-switch-cache-evict] 有界缓存按最近最少使用淘汰

- **WHEN** 打开并加载过的会话数量超过内存缓存上限
- **THEN** 淘汰最久未使用的会话缓存；再次打开被淘汰的会话时重新加载历史

### Requirement: 桌面会话首次加载状态

桌面端首次打开本次运行中尚未加载（无内存缓存）的会话且历史数据仍在加载时，MUST 在会话区域显示可见的加载状态（包含加载文本与状态语义），MUST NOT 显示「发送消息开始对话」空态。加载完成后 MUST 移除加载状态：有历史时显示 transcript，会话确实没有消息时才显示空态。切回已有内存缓存的会话 MUST 直接显示缓存内容，MUST NOT 显示首次加载状态。会话不存在时 MUST 结束加载状态。

#### Scenario: [desktop-chat/session-initial-loading] 首次打开会话加载中显示 loading

- **WHEN** 用户首次打开一个尚未缓存且历史数据尚未加载完成的会话
- **THEN** 会话区域显示加载中状态，不显示「发送消息开始对话」空态；加载完成后移除加载状态并显示会话内容

#### Scenario: [desktop-chat/session-initial-loading-empty] 空会话加载完成后显示空态

- **WHEN** 用户首次打开一个没有任何消息的会话，历史加载完成
- **THEN** 加载状态移除并显示「发送消息开始对话」空态

#### Scenario: [desktop-chat/session-initial-loading-cached] 切回缓存会话不显示 loading

- **WHEN** 用户切回本次运行中已经加载并缓存过的会话
- **THEN** 立即显示缓存内容，不显示首次加载状态

### Requirement: 会话列表项 Agent 品牌标记

桌面端会话列表项（侧边栏与项目页会话行）的 Agent 标记 MUST 使用品牌实底样式：以该 Agent 的官方品牌色作为圆角实底底色，品牌字形 MUST 使用白色前景，描边 MUST 为品牌色轻微加深。OpenCode 无官方彩色品牌色，MUST 使用青绿 `#0F9D8A` 作为实底色。未知 Agent 没有官方品牌标记时 MUST 保留中性色字母回退。图标尺寸、圆角、列表行高与文字层级 MUST 保持不变；列表项 Agent 标记 MUST 随会话当前 Agent 变化。复用同一 Agent 标记的桌面端入口 MUST 保持相同样式。

#### Scenario: [desktop-chat/session-list-agent-mark] 品牌实底 Agent 标记

- **WHEN** 用户在桌面端查看会话列表，且会话 Agent 为 Claude、Codex、DeepSeek、Gemini、Kimi、Qwen 或 OpenCode
- **THEN** 列表项 Agent 标记显示对应品牌实底与白色字形（OpenCode 使用 `#0F9D8A` 实底），图标尺寸与列表布局不变

#### Scenario: [desktop-chat/session-list-agent-mark-fallback] 未知 Agent 中性回退

- **WHEN** 会话的 Agent 没有官方品牌标记
- **THEN** 列表项保留中性色字母回退，不显示空白图标或品牌实底

#### Scenario: [desktop-chat/session-list-agent-mark-switch] 切换 Agent 后标记更新

- **WHEN** 用户在会话中把当前 Agent 从无品牌 Agent 切换为有品牌 Agent
- **THEN** 会话列表项的 Agent 标记更新为新 Agent 的品牌实底、白色字形与对应品牌色

### Requirement: 会话草稿按会话保留

桌面会话页 MUST 为每个可访问会话在本机保留尚未发送的输入文字和待发送图片，MUST NOT 把它们同步到服务端。用户离开会话页或退出应用后再次打开同一会话时，文字 MUST 原样恢复（包括首尾空白），图片 MUST 使用应用本机保存的副本恢复显示并可继续发送；应用重启后 MUST 同样恢复。不同会话、不同访问账号范围的草稿 MUST 互不混用，打开一个会话 MUST NOT 显示另一个会话的文字或图片。图片必须在本机副本保存成功后才成为草稿；本机图片损坏或缺失时 MUST 保留文字并忽略该图片，MUST NOT 因此丢失整份草稿。

#### Scenario: [desktop-chat/draft-return-text] 返回会话恢复文字

- **WHEN** 用户在一个会话输入文字但不发送，离开会话页后再次打开该会话
- **THEN** 输入框恢复刚才的文字，包括原本的首尾空白；另一个会话的输入框不出现这段文字

#### Scenario: [desktop-chat/draft-restart-text] 重启后恢复文字

- **WHEN** 用户输入文字但不发送，退出并重新启动应用后打开同一会话
- **THEN** 输入框恢复该文字

#### Scenario: [desktop-chat/draft-images] 待发送图片随草稿保留

- **WHEN** 用户添加图片但不发送，离开后重新打开会话或重启应用
- **THEN** 图片从本机副本恢复显示并继续完成发送所需的上传；服务端上传尚未完成或原上传结果已不可用时 MUST 从本机副本重新上传，MUST NOT 要求用户重新选图

#### Scenario: [desktop-chat/draft-image-missing] 本机图片缺失不影响文字

- **WHEN** 会话草稿的文字对应图片的本机副本已不存在或无法读取
- **THEN** 文字照常恢复，缺失的图片不显示且不导致草稿加载失败

### Requirement: 会话草稿随提交清除或恢复

桌面会话页 MUST 在用户提交消息且通过本地发送校验后立即从输入区清空本次文字和图片。服务端确认接收后，本次提交的内容 MUST NOT 再作为草稿出现；发送失败时，本次提交中尚未被用户新输入内容取代的文字或图片 MUST 恢复到草稿并再次保存。用户提交后又输入的文字或新加的图片 MUST 保留，MUST NOT 被成功清理或失败恢复删除或覆盖。用户移除图片或本次图片随提交成功后，其本机副本 MUST 被清理。

#### Scenario: [desktop-chat/draft-send-success] 发送成功后不残留草稿

- **WHEN** 用户带着文字和图片发送成功，随后离开并重新打开或重启应用后打开会话
- **THEN** 输入框为空且不出现刚才的图片，本机图片副本被清理

#### Scenario: [desktop-chat/draft-send-failure] 发送失败恢复草稿

- **WHEN** 用户带着文字和图片提交，服务端未接受且用户没有重新输入或添加内容
- **THEN** 文字和图片恢复到输入区；离开后再次打开仍能看到

#### Scenario: [desktop-chat/draft-newer-input] 失败恢复不覆盖新输入

- **WHEN** 用户提交后、结果返回前又输入了新文字或添加了新图片，随后原提交失败
- **THEN** 新内容保留且不被原提交的内容覆盖；未被取代的原内容按对应文字/图片分别恢复

#### Scenario: [desktop-chat/draft-remove-image] 移除图片清理本机内容

- **WHEN** 用户从草稿中移除一张图片，且随后重新打开会话或重启应用
- **THEN** 该图片不再恢复，其本机副本已删除，其余草稿内容保留

### Requirement: 发送失败的工作目录不可用提示

当 `StartTurn` 因会话工作目录不可用被拒绝时，桌面端 MUST 恢复本次输入、移除乐观用户消息，并在会话提示中按当前语言展示包含绝对路径的工作目录不可用主文案与恢复建议；MUST NOT 展示 `failed_precondition` 原始前缀或 provider 的启动失败文案。应用语言切换后该提示 MUST 使用当前语言的文案。

#### Scenario: [desktop-chat/start-turn-workspace-unavailable] 工作目录不可用提示

- **WHEN** 会话绑定的项目目录已被移动或删除，用户在桌面端提交消息
- **THEN** 乐观用户消息被移除，输入恢复，会话提示显示当前语言的「工作目录不可用」主文案、目录绝对路径与恢复建议，且不包含 `failed_precondition` 或 `codex app-server is not running`

#### Scenario: [desktop-chat/start-turn-workspace-unavailable-locale] 英文界面提示

- **WHEN** 应用语言为 English 且会话工作目录不可用导致发送被拒绝
- **THEN** 会话提示显示英文主文案、绝对路径与英文恢复建议，不包含中文文案

### Requirement: 运行状态行

桌面会话页的运行状态行 MUST 是固定在输入区上方、滚动区外的单行，展示逐帧星号、固定文案「思考中」与括号内元信息。元信息顺序 MUST 为整秒耗时、`↓ {tokens} tokens`（缺失或为 0 时省略）与阶段标签（`思考了 Ns`，思考时长不可得或正文流式输出时省略）；MUST NOT 展示工具文案、命令预览、动词轮换或 esc 提示。耗时 MUST 从 `turn.started` 起算并至少每秒更新；数据 MUST 来自现有 live 事件与 turn 元数据，MUST NOT 轮询或伪造。turn 完成、失败、取消、等待权限或计划审批时 MUST 隐藏状态行。

#### Scenario: [desktop-chat/running-status-line] 固定单行状态行

- **WHEN** turn 运行中且当前 turn 已有用户消息
- **THEN** 输入区上方显示一行星号、「思考中」与 `(耗时 · ↓ tokens tokens · 阶段标签)`，顺序固定，词表不轮换

#### Scenario: [desktop-chat/running-status-pinned] 固定在滚动区外

- **WHEN** 用户向上滚动对话，或 turn 完成、失败、取消、等待权限/计划审批
- **THEN** 滚动时状态行仍固定在输入区上方；满足隐藏条件时状态行隐藏

#### Scenario: [desktop-chat/running-status-tags] 阶段标签切换

- **WHEN** 思考进行中、思考结束且可取得思考时长、正文流式输出，或思考时长缺失
- **THEN** 思考进行中不显示思考标签；思考结束显示 `思考了 Ns`；正文流式输出或时长缺失时省略该标签

### Requirement: 运行中工具活动块与摘要行状态

没有摘要父行或位于展开摘要内的进行中工具 MUST 以活动块展示：命令类标题 MUST 优先使用 `input.description`，缺失时回退本地化动作短语，下一行 MUST 以 `└ $` 展示单行命令预览；MUST NOT 显示 `Bash(...)` 头部、转圈标记或对话流中独立运行行。折叠摘要 MUST NOT 渲染独立的运行中子活动行；存在进行中成员时摘要行 MUST 在原地显示位于动作标题左侧固定槽位中的进行中标记 `✻`、动作标题与命令预览；全部成员结束后保留槽位并在同一文本列原地切换为完成摘要，折叠态 MUST NOT 显示结果预览行（读/搜索摘要与过程组均不保留最近完成工具的结果预览）。

#### Scenario: [desktop-chat/tool-activity-block] 动作标题与命令预览

- **WHEN** 独立或展开后的运行中工具为带 `description` 的命令，随后为不带描述的命令或其他工具
- **THEN** 活动块以描述为标题并显示 `└ $ command`；无描述时使用本地化动作短语，其他工具只显示标题

#### Scenario: [desktop-chat/tool-summary-in-place] 摘要行原地更新

- **WHEN** 读/搜索或过程组出现运行中工具随后完成
- **THEN** 运行中在摘要行左侧固定槽位显示进行中标记 `✻`，其后显示活动标题与命令预览，右侧保留 `▸` 展开三角；完成后保留同一槽位并在相同标题列显示摘要计数/失败，右侧保留 `▸` 展开三角；读/搜索摘要与过程组完成后折叠态均不显示结果预览行；折叠态不出现运行中子行或逐条已完成工具

### Requirement: 文件列表在系统文件管理器中显示

桌面端「文件」页的文件与目录行 MUST 支持右键菜单在系统文件管理器中定位：macOS 菜单文案 MUST 为「在访达中显示」，Windows MUST 为「在资源管理器中显示」，其他平台 MUST 为「在文件管理器中显示」；文件 MUST 在系统文件管理器中显示并选中，目录 MUST 用系统文件管理器打开。目标 MUST 位于当前会话工作区内；工作区外路径 MUST NOT 弹出菜单或打开文件管理器。

#### Scenario: [desktop-chat/files-finder-context-menu] 右键在文件管理器中显示

- **WHEN** 用户在「文件」页右键文件行或目录行
- **THEN** 弹出对应平台的「在访达中显示」/「在资源管理器中显示」/「在文件管理器中显示」菜单；选择后文件在系统文件管理器中显示并选中，目录用系统文件管理器打开，路径限制在当前会话工作区内

### Requirement: 桌面预览在系统文件管理器中显示

桌面端的「文件」页预览区与「变更」页二进制预览对话框 MUST 提供在系统文件管理器中显示当前文件的入口：macOS 文案 MUST 为「在访达中显示」，Windows MUST 为「在资源管理器中显示」，其他平台 MUST 为「在文件管理器中显示」。「文件」页预览 MUST 覆盖文本、Markdown、图片与视频等文件预览；变更二进制预览 MUST 仅对未删除的文件显示该入口。点击入口 MUST 由主进程校验目标位于当前会话工作区内后，在系统文件管理器中定位并选中该文件，MUST NOT 打开或执行文件本身；工作区外路径 MUST 被拒绝；已删除的变更 MUST NOT 显示该入口。

#### Scenario: [desktop-chat/preview-reveal-in-file-manager] 预览中在系统文件管理器中显示

- **WHEN** 用户在「文件」页预览工作区文件（文本、Markdown、图片或视频），或在「变更」页打开未删除的二进制图片/视频预览对话框，并点击对应平台的显示入口
- **THEN** 桌面端在工作区范围内解析目标路径并在系统文件管理器中定位选中该文件，按钮文案按平台显示；已删除的变更不显示该入口

### Requirement: 文件预览布局切换

桌面端「文件」页 MUST 提供「半屏抽屉」与「全屏覆盖」两种预览布局，并允许用户在两者之间切换。半屏抽屉布局下，文件页 MUST 占据会话内容区右侧一半宽度，左侧会话聊天 MUST 保持可见且可交互，不得被文件页遮挡；全屏覆盖布局下，文件页 MUST 覆盖整个右侧会话内容区并保持现有行为，聊天区在该布局下不可交互。切换布局 MUST NOT 丢失当前文件树展开状态、选中文件与已加载预览。布局选择 MUST 在当前会话页内跨标签切换保留。

#### Scenario: [desktop-chat/files-preview-layout] 半屏抽屉与全屏覆盖切换

- **WHEN** 用户打开会话「文件」标签，并切换半屏抽屉与全屏覆盖布局
- **THEN** 半屏抽屉下文件页占右侧一半宽度且左侧聊天保持可见可交互，全屏覆盖下文件页覆盖整个右侧内容区且聊天不可交互；布局切换保留当前文件预览状态

### Requirement: 文件右键复制地址与发送到当前会话

桌面端「文件」页的文件与目录行右键菜单 MUST 在「在访达中显示 / 在资源管理器中显示 / 在文件管理器中显示」之外提供「复制地址」与「发送到当前会话」。「复制地址」MUST 把目标在当前会话工作区内的本地绝对路径写入系统剪贴板。「发送到当前会话」MUST 把同一本地绝对路径按既有拖入文件路径规则插入当前会话输入框（含空白字符时用反引号包裹），切回会话聊天标签并聚焦输入框，MUST NOT 自动发送消息或上传附件。目标 MUST 位于当前会话工作区内；工作区外路径 MUST NOT 弹出菜单或触发动作。

#### Scenario: [desktop-chat/files-context-copy-address] 右键复制文件地址

- **WHEN** 用户在「文件」页右键文件或目录行并选择「复制地址」
- **THEN** 该目标在当前会话工作区内的本地绝对路径被写入系统剪贴板

#### Scenario: [desktop-chat/files-context-send-to-session] 右键发送到当前会话

- **WHEN** 用户在「文件」页右键文件或目录行并选择「发送到当前会话」
- **THEN** 该目标的本地绝对路径按拖入路径规则插入当前会话输入框，界面切回会话聊天标签并聚焦输入框，不自动发送消息也不上传附件

### Requirement: 半屏文件拖入会话

桌面端文件页默认 MUST 以半屏抽屉打开。半屏下，用户 MUST 能将工作区内的文件或目录行、当前预览的文件路径拖到左侧会话输入区。放下后 MUST 沿用已有的本地文件路径插入规则，聚焦输入框并保留抽屉和预览，MUST NOT 自动发送、上传或影响其他会话。来自系统文件管理器的图片拖入仍按原有附件规则处理。

#### Scenario: [desktop-chat/files-drawer-drop] 从抽屉引用工作区文件

- **WHEN** 用户将半屏文件行或预览头部路径拖入当前会话输入框
- **THEN** 工作区内绝对路径替换当前选区或插入光标处，含空白的路径按既有规则包裹，抽屉仍然打开，消息等待用户发送

### Requirement: 桌面工作区文件外发

桌面端 MUST 在文件行右键菜单和半屏、全屏预览提供「分享到外部应用」入口。操作对象 MUST 是当前会话工作区内的普通文件原件，保留文件名和完整内容。禁止外发文件夹、已删除文件、工作区外目标或受保护的内部文件。用户选择外部应用前 MUST NOT 自动发送、上传或执行文件。分享和取消 MUST 保持预览及草稿，失败 MUST 提供可读反馈。

#### Scenario: [desktop-chat/files-share-external] 分享工作区文件

- **WHEN** 用户从文件菜单或预览发起分享
- **THEN** macOS 打开系统分享菜单并传入原件，目录菜单没有此入口，文件不可用时给出提示

#### Scenario: [desktop-chat/files-share-drag] 向外部应用拖放原件

- **WHEN** 用户在 Windows、Linux 或系统分享菜单不可用时选择分享
- **THEN** 展示可拖到外部应用的原文件及文件管理器入口，用户可关闭分享界面继续预览

### Requirement: 直接收起桌面文件预览

桌面文件面板 MUST 提供独立的收起按钮。再次点击已选中的「文件」标签或已选中的「半屏抽屉」按钮 MUST 收起面板并恢复完整聊天区。收起目录 MUST 只影响文件树。聊天区打开其他文件时 MUST 更新预览并保持面板打开。

#### Scenario: [desktop-chat/files-preview-dismiss] 收起并重新展开文件预览

- **WHEN** 用户通过文件面板关闭按钮、已选文件标签或已选半屏按钮收起预览，再打开文件
- **THEN** 收起时聊天区恢复完整宽度，草稿保留，重新展开时保持已选文件、预览和目录状态
