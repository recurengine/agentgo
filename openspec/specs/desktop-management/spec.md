# desktop-management Specification

## Purpose

定义桌面端 Agent、模型供应商、统计与设置页面的外部行为，以及登录边界在这些页面上的呈现。

## Requirements

### Requirement: Agent 页面

桌面端 MUST 展示已注册 Agent 的名称、入站协议与切换模式，并允许选择默认 Agent；安装/升级后端未提供时 MUST 显示不可用状态，不得伪造安装结果。

#### Scenario: [desktop-management/agents] 已注册列表

- **WHEN** 用户打开 Agent 页
- **THEN** 展示已注册 Agent 的协议与切换模式；选择默认 Agent 后新会话使用该默认值


### Requirement: 模型供应商页面

桌面端模型供应商页 MUST 按「Agent 官方订阅」「已添加供应商」两组展示列表，并支持添加、编辑、删除已添加供应商。添加 MUST 提供可搜索的预设目录、地区选择（预设支持多地区时）、可编辑的显示名称、API Key 与模型选择；选择地区后 MUST 自动填充各协议 Base URL。编辑 MUST 加载既有全部端点与模型。目录不可用时 MUST 回退到缓存或内置预设。

已添加供应商详情 MUST 展示名称、来源类别/地区、端点、模型与可用性，并在可得时展示「余额与额度」块；详情 MUST 提供用量查询配置入口。官方订阅项 MUST 进入只读详情，展示计划名、额度窗口与登录态，MUST NOT 提供编辑或删除。

供应商详情的编辑与删除入口 MUST 位于内容区右上角的详情标题行右侧，模型卡片下方 MUST NOT 保留独立操作工具栏；供应商列表项 MUST NOT 提供删除入口。删除 MUST 先展示二次确认弹窗，确认前 MUST NOT 调用删除接口；取消、关闭、Escape 或点击遮罩 MUST 关闭弹窗且不删除。确认后 MUST 调用删除接口并刷新列表，删除当前选中项后 MUST 优先选中下一个已添加供应商，其次首个官方订阅，最后显示空态；删除失败 MUST 保留弹窗并显示错误，供应商保持存在。

进入页面 MUST 查询一次余量；页面可见时 MUST 每 60 秒刷新列表余量，隐藏时暂停；详情 MUST 支持单项手动刷新。

#### Scenario: [desktop-management/providers] 添加自定义提供商

- **WHEN** 用户打开模型供应商页
- **THEN** 列表按官方订阅与已添加供应商分组；已添加项详情显示名称、来源类别/地区、端点、模型与可用性，并在可得时显示余量；两组都为空时显示空态与添加入口

#### Scenario: [desktop-management/providers-add-preset] 预设、地区与自动 Base URL

- **WHEN** 用户点击添加、搜索并选择支持多地区的预设，再选择地区
- **THEN** 对话框预填预设名与地区名，自动展示该地区各协议的 Base URL，并允许修改显示名称、输入 API Key、增删模型

#### Scenario: [desktop-management/providers-edit] 编辑保留完整配置

- **WHEN** 用户编辑一个已添加供应商并修改名称或 API Key 后保存
- **THEN** 全部既有端点与模型保留，`providerId` 不变，API Key 留空时沿用原密钥；用量查询配置保持不变

#### Scenario: [desktop-management/providers-fallback] 目录不可用时兜底

- **WHEN** 服务端目录不可用且本地无缓存
- **THEN** 添加对话框使用内置预设目录继续允许添加，并提示目录来源

#### Scenario: [desktop-management/providers-actions-placement] 详情操作入口位置

- **WHEN** 用户打开任一已添加供应商的详情
- **THEN** 编辑与删除按钮显示在内容区右上角的详情标题行右侧，模型卡片下方不再出现操作按钮；供应商列表项没有删除图标

#### Scenario: [desktop-management/providers-delete-confirm] 删除需二次确认

- **WHEN** 用户点击内容区右上角的删除
- **THEN** 先打开确认弹窗且不调用删除接口；取消、关闭、Escape 或点击遮罩均关闭弹窗且不删除

#### Scenario: [desktop-management/providers-delete-result] 确认后的删除结果

- **WHEN** 用户在确认弹窗中确认删除
- **THEN** 调用删除接口并刷新列表；删除当前项后优先选中下一个已添加供应商，其次首个官方订阅，最后显示空态；失败时弹窗保留并显示错误，供应商仍保留

#### Scenario: [desktop-management/providers-usage-config] 用量查询配置

- **WHEN** 用户打开已添加供应商的用量查询配置并保存启用状态、适配器、Base URL 或额外凭据
- **THEN** 保存后下一次查询使用新配置；取消不修改；额外凭据保存后只显示“已配置”，停用后详情与列表不显示余量

#### Scenario: [desktop-management/providers-official-detail] 官方订阅只读详情

- **WHEN** 用户选中官方订阅列表项
- **THEN** 展示该 Agent 的计划名、额度窗口、登录态与刷新入口，没有编辑/删除按钮，也不生成供应商或模型

### Requirement: 供应商对话框支持端点鉴权与请求定制

桌面端添加与编辑供应商对话框 MUST 允许为每个端点选择认证方式（协议默认、Bearer、x-api-key、x-goog-api-key、自定义 Header、无认证）、填写自定义 Header 名，并配置附加请求头、附加查询参数、附加请求体 JSON 与允许本机回环地址。预设 MUST 回填这些字段，编辑 MUST 回显已有值。所有端点均为无认证时 MUST 不要求填写 API Key；需要鉴权且无既有 Key 时 MUST 仍要求填写。非法高级字段 MUST 阻止保存并提示。

#### Scenario: [desktop-management/providers-endpoint-auth-none] 无认证端点可无 Key 保存

- **WHEN** 用户添加自定义供应商，将端点认证方式设为无认证且不填写 API Key 后保存
- **THEN** 对话框保存成功，端点的 `authStyle` 为 `none`

#### Scenario: [desktop-management/providers-endpoint-auth-header] 自定义 Header 与高级字段

- **WHEN** 用户将端点认证方式设为自定义 Header，填写 Header 名、附加请求头、查询参数与请求体 JSON 后保存
- **THEN** 请求包含对应 `authHeader`、`headers`、`query` 与 `extraBodyJson`

#### Scenario: [desktop-management/providers-endpoint-invalid-advanced] 非法高级字段阻止保存

- **WHEN** 用户填写无法解析的请求体 JSON 或缺少分隔符的请求头行后保存
- **THEN** 对话框显示错误且不调用保存接口


### Requirement: 用量查询配置支持模板与自定义规则

桌面端用量查询配置对话框 MUST 提供模板选择（不使用模板、通用余额、NewAPI、Sub2API、自定义声明式规则）与规则 JSON 编辑区。选择具体模板 MUST 填充对应规则 JSON 并清空手动适配器；编辑模板 JSON 后 MUST 切换为自定义规则；清空模板 MUST 清空规则 JSON。保存前 MUST 校验规则 JSON 可解析为对象，非法 JSON MUST 显示错误且不调用保存接口；保存请求 MUST 包含模板标识与规则 JSON，重新打开对话框 MUST 回显已有模板与规则。

#### Scenario: [desktop-management/providers-usage-template] 选择模板并保存

- **WHEN** 用户在用量查询配置对话框选择 NewAPI 模板并保存
- **THEN** 规则 JSON 已填充为 NewAPI 规则，保存请求包含 `template` 与 `customRecipeJson`

#### Scenario: [desktop-management/providers-usage-template-invalid] 非法规则 JSON 阻止保存

- **WHEN** 用户在规则 JSON 编辑区填写无法解析的 JSON 后点击保存
- **THEN** 对话框显示错误且不调用保存接口

### Requirement: 设置页面

桌面端 MUST 提供通用、账户、服务器（地址编辑与连接检测）、移动端访问、存储、帮助与反馈（日志目录与反馈邮件）与关于分组；设置变化 MUST 持久化。桌面端 MUST NOT 持久化服务端令牌，MUST NOT 在设备本地存储持久化服务器地址或自定义标记。未登录时移动端访问分组 MUST 展示登录引导与进入账户分组的「去登录」入口；点击入口 MUST 仅切换到账户分组，MUST NOT 直接发起 GitHub 登录，也 MUST NOT 生成登录凭证。主题、语言与侧栏宽度 MUST 作为设备本地偏好持久化，MUST NOT 进入 Daemon 或服务端。默认 Agent 与默认模型 MUST 只以 Daemon 的持久化状态为准，桌面端 MUST NOT 在本地保存副本；设置页 MUST 以 Daemon 返回值展示默认项，“自动 / 未设置” MUST 通过清除 Daemon 默认实现。服务器分组 MUST 提供可编辑地址与显式保存/连接操作：仅接受主机名非空的 `http(s)` URL，保存前去除首尾空白与尾部斜杠并保留路径与端口；非法值 MUST 页内报错且不改变连接状态。桌面端 MUST 将规范化后的有效地址作为用户偏好显式推送给 Daemon，由 Daemon 持久化偏好与运行时地址、检测 `/healthz`；仅当运行时地址变化时才清除云会话、手机中继与服务端派生状态，要求重新登录。地址未变 MUST 只落偏好并重新检测，不清除会话。开发期覆盖 MUST 仅在 Daemon 无用户偏好时作为默认地址；用户显式保存后 MUST 以 Daemon 偏好为准，覆盖值 MUST NOT 写入用户偏好或本地持久化设置。Daemon 不可达时首屏展示开发覆盖、构建默认或开发默认地址，用户保存 MUST 报错且 MUST NOT 只写本地存储。「帮助与反馈」分组 MUST 展示收件地址、日志目录与隐私说明，并支持打开日志目录与打开反馈邮件。

#### Scenario: [desktop-management/settings] 通用与账户

- **WHEN** 用户修改默认 Agent/模型、主题/语言/侧栏宽度或切换账户
- **THEN** 默认项写入 Daemon，主题/语言/侧栏宽度写入设备本地；切换账户按登出/登录规则处理，不移除本机会话

#### Scenario: [desktop-management/mobile-login] 移动端访问需登录

- **WHEN** 未登录用户打开设置 → 移动端访问
- **THEN** 显示登录引导与「去登录」入口；点击后仅切换到设置 → 账户分组，不发起 GitHub 登录，也不生成登录凭证

#### Scenario: [desktop-management/settings-server-normalize] 服务器地址规范化

- **WHEN** 用户保存带首尾空白、尾部斜杠、端口或子路径的合法服务器地址
- **THEN** 桌面端以显式保存推送去除首尾空白与尾部斜杠、保留路径与端口的规范地址，Daemon 同时持久化用户偏好与当前运行时地址

#### Scenario: [desktop-management/settings-server-stored-invalid] 非法持久化地址回退

- **WHEN** 旧版本设备本地存储残留非法或过期的服务器地址字段
- **THEN** 该字段被忽略且不影响首屏与启动对账；Daemon 可达时以 Daemon 偏好或运行时地址为准，且不把该值推送给 Daemon

#### Scenario: [desktop-management/settings-server-invalid] 拒绝非法服务器地址

- **WHEN** 用户提交空值、非 `http(s)`、缺少主机、含空白字符、查询参数、片段或带凭据等非法形式的服务器地址
- **THEN** 页面内显示错误，不推送 Daemon，不改写本地存储，不改变会话、手机接入与服务器派生状态

#### Scenario: [desktop-management/settings-server-edit] 编辑并保存服务器地址

- **WHEN** 用户保存与当前运行时地址不同的合法服务器地址
- **THEN** Daemon 持久化用户偏好并切换运行时地址；桌面端仅在运行时地址变化后关闭手机接入、清空账号/供应商目录等派生状态，并提示需要重新登录

#### Scenario: [desktop-management/settings-server-same-address] 相同地址仅重新检测

- **WHEN** 用户保存的地址规范化后与当前生效地址相同
- **THEN** 会话、手机中继与设置状态保持不变，只重新检测连通性

#### Scenario: [desktop-management/settings-server-same-address-preference] 相同地址仍持久化偏好

- **WHEN** 用户保存的地址规范化后与当前运行时地址相同
- **THEN** Daemon 仍持久化该地址为用户偏好，且不清除会话或手机中继

#### Scenario: [desktop-management/settings-server-dev-override] 开发覆盖作为默认地址

- **WHEN** 开发期 `VITE_AGENTGO_SERVER_URL` 覆盖生效且 Daemon 无用户偏好
- **THEN** 服务器分组以可编辑方式展示覆盖地址，覆盖值不写入用户偏好或本地持久化设置

#### Scenario: [desktop-management/settings-server-dev-override-saved] 自定义地址优先于开发覆盖

- **WHEN** 用户曾显式保存服务器地址
- **THEN** Daemon 偏好优先于开发期覆盖与构建默认地址，后续启动继续使用该地址

#### Scenario: [desktop-management/settings-help] 帮助与反馈分组

- **WHEN** 用户打开设置 → 帮助与反馈
- **THEN** 展示收件地址 dev@agentgo.club、日志目录与隐私说明，并提供发送邮件与打开日志目录操作

### Requirement: 存储设置

桌面端 MUST 提供「存储」设置分组，展示并修改本机 Daemon 的用量统计最大保存时间与会话最大保存时间（1 / 3 / 6 / 12 个月或永久，默认永久）。读取与保存 MUST 以 Daemon 返回值为准，MUST NOT 写入设备本地偏好；读取失败 MUST 显示可读错误并禁用控件，保存失败 MUST 保留原值并提示。

#### Scenario: [desktop-management/settings-storage] 存储分组修改保留时间

- **WHEN** 用户打开设置 → 存储并选择用量统计或会话的最大保存时间
- **THEN** 页面展示 Daemon 返回的两项当前值（未配置时为永久）与 1 / 3 / 6 / 12 个月、永久选项；修改后以 Daemon 返回值更新展示，且不写入设备本地偏好

#### Scenario: [desktop-management/settings-storage-unreachable] 存储设置读写失败

- **WHEN** 读取或保存存储设置时 Daemon 不可达或返回错误
- **THEN** 显示可读错误；读取失败时禁用控件且不伪造值，保存失败时保留原值并提示；不写本地持久化设置


### Requirement: 服务器地址启动对账

桌面端启动后 MUST 读取 Daemon 的用户偏好与运行时地址，并以“Daemon 用户偏好 > 开发覆盖 > 构建默认地址 > Daemon 运行时地址 > 开发默认地址”确定有效地址；未注入构建默认地址时跳过该项。桌面端 MUST NOT 在设备本地存储持久化服务器地址或自定义标记，旧版本残留的本地地址字段 MUST 被忽略且不影响有效地址。存在 Daemon 偏好时 MUST 以其为准；否则按上述顺序取有效地址，且 MUST NOT 创建或从本地存储写回用户偏好。Daemon 可达时 MUST 以 Daemon 运行时地址作为桌面端当前地址展示；Daemon 会话返回前的首屏 MUST 使用开发覆盖或构建默认地址，均未注入时使用开发默认地址。启动对账与用户保存在同一串行通道内执行，用户保存 MUST 优先，未被覆盖结果不得写入会话状态。

#### Scenario: [desktop-management/settings-server-preference-startup] 启动以 Daemon 偏好为准

- **WHEN** 桌面端启动且 Daemon 存在用户服务器地址偏好
- **THEN** 桌面端以该偏好为有效地址，运行时地址不一致时以不写入偏好的运行时推送方式对齐，并展示该偏好地址

#### Scenario: [desktop-management/settings-server-preference-seed] 本地自定义缓存写回偏好

- **WHEN** Daemon 无用户偏好且旧版本本地存储残留带自定义标记的地址
- **THEN** 桌面端不把该地址作为偏好写回 Daemon，而是按无偏好规则确定有效地址

#### Scenario: [desktop-management/settings-server-no-preference] 无偏好时的有效地址

- **WHEN** Daemon 无用户偏好
- **THEN** 有效地址依次取开发覆盖、构建默认地址、Daemon 运行时地址、开发默认地址；桌面端不创建用户偏好

#### Scenario: [desktop-management/settings-server-daemon-unreachable] Daemon 不可达

- **WHEN** 启动或保存时 Daemon 不可达
- **THEN** 首屏展示开发覆盖、构建默认或开发默认地址；保存显示错误且不写本地存储，也不伪造偏好

#### Scenario: [desktop-management/settings-server-reconcile-race] 启动对账与保存竞态

- **WHEN** 启动对账尚未完成时用户保存新的服务器地址
- **THEN** 用户保存结果优先，启动对账 MUST NOT 覆盖该保存结果

### Requirement: 服务器地址本地存储与首屏地址

桌面端 MUST NOT 在设备本地存储持久化服务器地址或自定义标记；旧版本残留的服务器地址字段 MUST 被忽略，并在下次写入本地设置时移除。Daemon 会话返回前的首屏地址 MUST 按“开发覆盖 > 构建默认地址 > 开发默认地址”取值。

#### Scenario: [desktop-management/settings-server-no-local-storage] 服务器地址不写本地存储

- **WHEN** 桌面端启动、启动对账或用户保存服务器地址
- **THEN** 不向设备本地存储写入服务器地址或自定义标记；旧版本残留的地址字段被忽略，并在下次写入本地设置时移除

#### Scenario: [desktop-management/settings-server-legacy-cache-ignored] 忽略旧版本本地地址缓存

- **WHEN** 设备本地存储残留旧版本写入的服务器地址（例如旧测试环境地址）
- **THEN** 该地址不参与启动对账、不推送给 Daemon；正式构建在 Daemon 无偏好时使用构建默认地址

#### Scenario: [desktop-management/settings-server-initial] 首屏初始地址

- **WHEN** Daemon 会话尚未返回
- **THEN** 首屏展示开发覆盖地址；无开发覆盖时展示构建默认地址；均未注入时展示开发默认地址

### Requirement: 默认 Agent 与默认模型来自 Daemon

桌面设置页的默认 Agent MUST 取自 Daemon Agent 列表的 `is_default`，默认模型 MUST 取自 Daemon 的已配置默认模型。修改默认项 MUST 调用对应 Daemon RPC 并刷新；选择“自动 / 未设置” MUST 调用清除 RPC；桌面端 MUST NOT 把默认 Agent/模型写入本地持久化设置。读取失败时 MUST NOT 回退到本地旧默认值。默认模型的展示性 hydration MUST NOT 改变活动会话的 desired 模型或 effort，也 MUST NOT 触发会话模型更新。

#### Scenario: [desktop-management/default-agent-daemon] 默认 Agent 来自 Daemon

- **WHEN** 桌面端加载或打开设置页
- **THEN** 默认 Agent 选择值来自 Daemon 列表的 `is_default`；用户修改时调用 Daemon，桌面端不写本地默认值

#### Scenario: [desktop-management/default-agent-clear] 清除默认 Agent

- **WHEN** 用户在设置页选择“自动”
- **THEN** 桌面端清除 Daemon 默认 Agent 并刷新列表，不写本地默认值

#### Scenario: [desktop-management/default-model-daemon] 默认模型来自 Daemon

- **WHEN** 桌面端加载设置页
- **THEN** 默认模型选择值来自 Daemon 的已配置默认；用户修改时调用 Daemon，桌面端不写本地默认值

#### Scenario: [desktop-management/default-model-clear] 清除默认模型

- **WHEN** 用户选择“未设置”
- **THEN** 桌面端清除 Daemon 默认模型并刷新，不写本地默认值

#### Scenario: [desktop-management/default-model-active-session] 默认模型不改活动会话

- **WHEN** 已打开会话时桌面端获取默认模型
- **THEN** 活动会话的 desired 模型与 effort 保持不变，且不调用会话模型更新

#### Scenario: [desktop-management/defaults-daemon-unavailable] 默认项读取失败

- **WHEN** 读取默认 Agent 或默认模型失败
- **THEN** 设置页不展示本地旧默认值，并显示 Daemon 不可用或对应错误状态


### Requirement: 移动端访问管理

桌面端设置 → 移动端访问 MUST 要求 Daemon 云会话已登录。登录后 MUST 支持经 Daemon 开启/关闭手机接入、通过 Daemon 云网关展示一次性登录二维码与可复制登录凭证（凭证 MUST 携带接入地址、一次性凭证与电脑配对密钥并展示有效期；同一凭证同时用于未登录手机登录与已登录手机添加电脑）、列出已配对设备并撤销配对；刷新 MUST 重新生成登录凭证；登出 MUST 关闭接入与中继。桌面端 MUST NOT 展示独立的配对二维码或配对载荷。桌面端 MUST 提供重置配对密钥入口，执行前 MUST 二次确认并提示所有已配对手机需重新扫码；重置成功后 MUST 使用新密钥重新生成登录凭证，并如实展示撤销结果。手机接入状态 MUST 以 Daemon 返回的启用意图、连接状态与认证失败标记为准；启用意图由 Daemon 持久化，重启后 MUST 恢复。设置页打开期间 MUST 周期性刷新 Daemon 中继状态，使「连接中…／在线」在约 2 秒内反映真实状态；启用接入或中继自动重连后 MUST NOT 停留在陈旧的「连接中…」或「在线」。接入地址 MUST 跟随当前生效的服务器地址；更改服务器地址 MUST 尽力关闭手机接入与中继并清空展示，重新登录后可重新开启。

#### Scenario: [desktop-management/mobile-access] 开启接入并生成登录凭证

- **WHEN** 登录用户在设置中开启手机接入
- **THEN** 桌面端经 Daemon 启动移动中继，并展示登录二维码、可复制登录凭证与有效期、接入地址与已配对设备

#### Scenario: [desktop-management/mobile-access-qr] 展示二维码与可复制凭证

- **WHEN** 登录用户查看已开启的手机接入面板
- **THEN** 面板展示包含接入地址与配对密钥的登录二维码与登录凭证；刷新后展示新生成的登录凭证，配对密钥保持不变

#### Scenario: [desktop-management/mobile-access-revoke] 撤销已配对设备

- **WHEN** 登录用户在已配对设备列表中撤销某台手机
- **THEN** Daemon 云网关删除该配对并关闭该手机的在线中继连接，手机无法再连接该电脑

#### Scenario: [desktop-management/mobile-access-logout] 登出停止接入

- **WHEN** 登录用户退出账号
- **THEN** Daemon 清除云会话并关闭手机中继，登录二维码、登录凭证与设备列表不再展示

#### Scenario: [desktop-management/mobile-access-reset] 重置配对密钥

- **WHEN** 登录用户点击重置配对密钥并确认
- **THEN** 桌面端调用 Daemon 轮换密钥，使用新密钥重新生成登录凭证，提示所有已配对手机需重新扫码，并刷新已配对设备列表

#### Scenario: [desktop-management/mobile-access-server-change] 更换服务器后关闭手机接入

- **WHEN** 登录用户更改服务器地址
- **THEN** 桌面端尽力关闭手机接入与中继，登录二维码、登录凭证与已配对设备列表不再展示，重新登录后可重新开启

#### Scenario: [desktop-management/mobile-relay-status-refresh] 设置页刷新中继状态

- **WHEN** 移动端访问设置页保持打开期间，Daemon 中继从未连接变为已连接，或从已连接变为断开
- **THEN** 状态在约 2 秒内更新为「在线」或「连接中…」，不要求用户离开再进入设置页

#### Scenario: [desktop-management/mobile-relay-enable-settles] 启用后状态最终一致

- **WHEN** 用户开启手机接入，且中继 socket 在启用调用返回后才完成连接
- **THEN** 桌面端继续刷新状态并最终显示「在线」，MUST NOT 永久停留在「连接中…」


### Requirement: 已配对设备列表自动刷新与设备标识

移动端访问设置页保持打开期间，已配对设备列表 MUST 周期性刷新（约 2 秒），新设备完成扫码配对后 MUST 在无需重启桌面端或重新进入设置页的情况下出现在列表中，设备计数 MUST 同步更新。页面关闭、切入其他设置分组或手机接入关闭时 MUST 停止刷新。刷新失败 MUST NOT 展示页面错误或清空已有列表。

列表项 MUST 展示服务端返回的设备名称（手机上报的机型与系统版本）；名称为空时 MUST 回退为完整设备 ID。设备 ID MUST 以唯一尾段展示，MUST NOT 只展示所有设备相同的前缀加省略号；完整 ID MUST 可查看（悬停提示）。

#### Scenario: [desktop-management/mobile-access-paired-devices-live] 新配对设备自动出现

- **WHEN** 移动端访问设置页保持打开，另一台手机扫码完成配对
- **THEN** 无需重启桌面端或重新进入设置页，列表在约 2 秒内出现该设备，设备计数同步更新

#### Scenario: [desktop-management/mobile-access-device-identity] 设备名称与唯一标识

- **WHEN** 列表展示两台已配对手机
- **THEN** 每行展示手机上报的机型与系统版本名称，并以 `#` 加设备 ID 末 8 位区分设备，完整 ID 保留在悬停提示中，不展示所有设备相同的 ID 前缀


### Requirement: 桌面端登出撤销手机配对

桌面端登出 MUST 在清除云会话前尽力撤销该电脑的全部手机配对，再关闭手机接入与中继；撤销失败 MUST NOT 阻塞登出。已配对手机 MUST 在后续连接或电脑刷新时检测到配对失效，停止重连、清除本地登录态并提示重新扫码。

#### Scenario: [desktop-management/mobile-access-logout-revoke] 登出撤销全部配对

- **WHEN** 登录用户退出账号
- **THEN** Daemon 在清除云会话前撤销该电脑的全部手机配对并关闭中继；已配对手机下次连接检测到配对失效并提示重新扫码

#### Scenario: [desktop-management/mobile-access-logout-revoke-failure] 撤销失败仍完成登出

- **WHEN** 撤销配对时服务端不可达
- **THEN** Daemon 仍完成登出与中继关闭；手机恢复网络后通过配对检查发现失效并提示重新扫码


### Requirement: GitHub 设备码登录入口

桌面端设置 → 账户在未登录时 MUST 只提供「使用 GitHub 登录」，MUST NOT 再展示邮箱、验证码或发送验证码控件。点击后 MUST 发起 GitHub Device Flow 并展示设备码、GitHub 验证地址与过期时间；MUST 支持打开验证页、复制设备码、取消等待与按服务端返回的间隔轮询。授权成功后 MUST 持久化访问令牌并展示用户名称、邮箱、登录状态与用户 ID；没有已验证邮箱时邮箱 MUST 显示为空。过期、拒绝、组织不允许、服务端未配置等结果 MUST 显示可诊断的不同错误，并允许重新发起登录。

#### Scenario: [desktop-management/github-sign-in] 未登录只显示 GitHub 登录

- **WHEN** 未登录用户打开设置 → 账户
- **THEN** 只显示「使用 GitHub 登录」按钮，不显示邮箱、验证码或发送验证码控件

#### Scenario: [desktop-management/github-sign-in-wait] 展示设备码并等待授权

- **WHEN** 用户点击「使用 GitHub 登录」且服务端返回设备码
- **THEN** 面板展示设备码、GitHub 验证地址与过期时间，并提供打开验证页、复制设备码与取消操作；客户端按服务端返回的间隔轮询

#### Scenario: [desktop-management/github-sign-in-cancel] 取消等待

- **WHEN** 用户在等待授权时点击取消
- **THEN** 客户端停止轮询并回到未登录初始态，不保存令牌

#### Scenario: [desktop-management/github-sign-in-success] 授权成功

- **WHEN** 轮询返回已授权
- **THEN** 客户端持久化访问令牌，展示用户名称、邮箱、登录状态与用户 ID，并结束等待面板

#### Scenario: [desktop-management/github-sign-in-errors] 登录失败状态

- **WHEN** 轮询返回过期、拒绝、组织不允许、失败，或服务端未配置
- **THEN** 客户端显示对应的可诊断错误并允许重新发起登录，不保存令牌

#### Scenario: [desktop-management/github-sign-in-no-email] 无邮箱用户展示

- **WHEN** 已登录用户没有任何已验证邮箱
- **THEN** 账户区邮箱显示为空（占位符），其余用户信息与登出操作正常


### Requirement: 默认模型设置入口

默认模型 MUST 通过设置页的默认模型选择器配置；模型供应商页 MUST NOT 提供「设为默认模型」按钮或等价入口。

#### Scenario: [desktop-management/default-model-settings-only] 默认模型仅在设置页配置

- **WHEN** 用户打开任一已添加供应商的详情
- **THEN** 详情与模型可用性区域不显示「设为默认模型」按钮；设置页的默认模型选择器保留


### Requirement: 桌面端仅通过 Daemon 访问服务端

桌面端 MUST 只通过本机 Daemon 的受 Bearer 保护的本地 RPC 访问服务端功能；MUST NOT 直接连接服务端 RPC 或 relay，MUST NOT 在本机持久化或展示服务端 access/refresh token。登录、登出、会话查询、服务器地址、健康检查、手机配对与模型目录 MUST 经 Daemon。桌面端关闭后 Daemon MUST 能继续维持已开启的手机接入。

#### Scenario: [desktop-management/no-direct-server] 不直连服务端

- **WHEN** 桌面端执行任何需要服务端数据的操作
- **THEN** 它只调用本机 Daemon RPC；本机设置中不出现服务端 token，renderer 不向服务端地址发起请求

#### Scenario: [desktop-management/login-via-daemon] 经 Daemon 登录

- **WHEN** 用户在账户设置点击 GitHub 登录并完成授权
- **THEN** Daemon 保存服务端会话；桌面端只展示用户信息，不持久化或展示令牌

#### Scenario: [desktop-management/settings-server-via-daemon] 服务器地址经 Daemon

- **WHEN** 用户保存合法服务器地址
- **THEN** 桌面端把地址推送给 Daemon；Daemon 校验并检测 `/healthz`，地址变化时清除云会话、关闭手机中继并清空服务端派生状态

#### Scenario: [desktop-management/mobile-access-intent] 以 Daemon 意图为准

- **WHEN** 桌面端打开移动端访问设置
- **THEN** 开关状态来自 Daemon 的 `enabled/connected/authLost`，不使用本地临时状态推断

#### Scenario: [desktop-management/mobile-access-restore-codes] 恢复时重新生成凭证

- **WHEN** 已开启手机接入的 Daemon 被重启后桌面端打开设置
- **THEN** 面板显示已开启，并重新生成登录凭证与已配对设备列表，不长期停留在“生成中”

#### Scenario: [desktop-management/mobile-access-reconcile] 认证失败后恢复

- **WHEN** Daemon 报告手机接入已开启但认证失败
- **THEN** 桌面端在云会话已登录时用当前会话重新开启接入并恢复面板

#### Scenario: [desktop-management/mobile-access-server-change] 更换服务器后关闭手机接入

- **WHEN** 用户保存不同的服务器地址
- **THEN** Daemon 清除云会话、关闭手机中继；桌面端清空二维码、凭证与设备列表，重新登录后可重新开启

#### Scenario: [desktop-management/mobile-access-logout] 登出停止接入

- **WHEN** 用户退出账号
- **THEN** Daemon 清除云会话并关闭手机接入；桌面端不再展示二维码、凭证与设备列表


### Requirement: 添加模型对话框按厂商族选择套餐版本

桌面端添加模型对话框 MUST 将共享 `familyId` 的预设合并展示为同一厂商，并在选择厂商后提供版本与地区选择；选择版本后 MUST 按该版本与地区填充端点、模型与默认值。未声明族的预设 MUST 保持单行展示。搜索 MUST 能匹配厂商名、版本标签与关键词，并允许直接选中对应版本。

#### Scenario: [desktop-management/providers-add-plan-variant] 选择厂商与套餐版本

- **WHEN** 用户打开添加模型、选择带多个版本的厂商并选择一个版本与地区
- **THEN** 对话框只展示该版本在该地区的端点与模型，并允许输入 API Key、修改显示名称与增删模型

#### Scenario: [desktop-management/providers-add-plan-search] 搜索匹配套餐版本

- **WHEN** 用户搜索某个套餐版本名（如 Coding Plan）
- **THEN** 结果定位到对应厂商并可直接选中该版本

### Requirement: 添加模型的已选预设展示

桌面端「添加模型」对话框在用户选择预设后，MUST 在「模型提供商」搜索输入框中直接显示所选预设名称（自定义供应商显示「自定义供应商」），MUST NOT 在输入框下方再显示已选标签或「重新选择」按钮。聚焦或点击输入框 MUST 仍打开预设列表；用户修改输入内容 MUST 清除已选预设并按新内容过滤列表。

#### Scenario: [desktop-management/providers-preset-inline] 已选预设回填输入框

- **WHEN** 用户搜索并选择一个预设
- **THEN** 搜索输入框显示该预设名称，输入框下方不再出现已选标签或「重新选择」按钮；聚焦输入框仍打开预设列表，修改输入内容后已选预设被清除并按新内容过滤


### Requirement: 添加模型对话框的说明副标题

桌面端「添加模型」对话框 MUST NOT 展示「搜索并选择厂商或中转站，按地区自动填充各协议 Base URL。」副标题；「编辑模型供应商」对话框 MUST 保留密钥说明副标题。

#### Scenario: [desktop-management/providers-dialog-subtitle] 添加模式不展示说明副标题

- **WHEN** 用户打开「添加模型」对话框
- **THEN** 标题下方不出现说明副标题；打开「编辑模型供应商」对话框时仍显示密钥保留说明


### Requirement: 桌面端关于分组构建信息

桌面端设置 → 关于 MUST 展示应用版本、构建时 Git 提交（分支与短提交号；存在未提交修改时 MUST 标记）与构建时间。发布构建 MUST 展示构建时注入的值；开发/测试运行且未注入时 MUST 显示「开发环境」，MUST NOT 伪造 Git 提交或构建时间。

#### Scenario: [desktop-management/settings-about-build-info] 关于页构建信息

- **WHEN** 用户打开设置 → 关于
- **THEN** 显示版本、Git 版本与构建时间；发布构建显示注入值，开发运行显示「开发环境」


### Requirement: 发布构建桌面端默认服务器地址

由发布构建产出的桌面安装包 MUST 在构建时注入默认服务器地址。Daemon 无用户偏好且无开发覆盖时 MUST 使用构建注入的地址作为有效地址，并覆盖旧版本留在 Daemon 中的运行时地址；未注入时 MUST 保持仓库当前的开发默认地址。Daemon 用户偏好 MUST 优先于构建注入地址；桌面端 MUST NOT 在本地持久化该地址。

#### Scenario: [desktop-management/settings-server-build-default] 构建默认服务器地址

- **WHEN** 发布构建启动且 Daemon 无用户偏好，包括从其他环境旧版本升级后 Daemon 运行时地址仍为旧地址
- **THEN** 桌面端以构建注入的默认地址为有效地址并以不写入偏好的运行时推送对齐 Daemon；存在 Daemon 偏好或开发覆盖时按启动对账规则取更优先者

### Requirement: 移动端访问的电脑休眠与保持唤醒

桌面端设置 → 移动端访问 MUST 仅在已登录且手机接入已开启时展示本机当前电源来源下的空闲休眠状态（不会自动休眠、空闲后休眠、当前被阻止或无法检测），并在会休眠时展示空闲时长与「休眠期间手机将无法访问」的明确提示；手机接入关闭时 MUST NOT 展示该卡片，也 MUST NOT 发起电源状态查询。状态 MUST 以 Daemon 的只读检测为准；Daemon 不可用或平台不支持 MUST 显示无法检测，MUST NOT 伪造为不会休眠。桌面端 MUST 提供打开操作系统电源设置的入口（macOS 与 Windows；Linux MUST 不展示该入口并给出检查提示）。桌面端 MUST 提供「保持唤醒」开关，默认关闭并作为设备本地偏好持久化；开启后 MUST 仅在桌面应用运行期间阻止系统空闲休眠，关闭开关或退出应用 MUST 释放；该开关 MUST NOT 修改系统电源设置。界面 MUST 说明合盖或主动睡眠仍会导致电脑断开。

#### Scenario: [desktop-management/mobile-sleep-access-off] 手机接入关闭时不展示

- **WHEN** 用户未登录，或已登录但关闭了手机接入
- **THEN** 移动端访问分组不展示电脑休眠卡片，且不查询主机电源状态

#### Scenario: [desktop-management/mobile-sleep-warning] 会休眠时提示手机无法访问

- **WHEN** Daemon 报告本机在当前电源来源下会在空闲后休眠，且保持唤醒开关关闭、未检测到休眠阻止
- **THEN** 移动端访问分组展示「空闲后休眠」状态、空闲时长与「休眠期间手机将无法访问」提示，并展示打开系统电源设置的入口与保持唤醒开关

#### Scenario: [desktop-management/mobile-sleep-safe] 不会休眠或被阻止时不误报

- **WHEN** Daemon 报告本机设置为不会自动休眠、当前存在休眠阻止，或用户已开启保持唤醒
- **THEN** 桌面端展示对应的正常状态与说明，MUST NOT 展示「休眠后手机无法访问」的警告

#### Scenario: [desktop-management/mobile-sleep-unknown] 无法检测时如实展示

- **WHEN** Daemon 不可达、检测命令失败或平台不支持
- **THEN** 桌面端展示「无法检测」与手动检查提示，MUST NOT 声称电脑不会休眠

#### Scenario: [desktop-management/keep-awake-switch] 保持唤醒默认关闭且仅在应用运行期间生效

- **WHEN** 用户在移动端访问分组开启或关闭「保持唤醒」
- **THEN** 开启后桌面应用运行期间阻止系统空闲休眠，关闭或退出应用后释放；开关状态持久化并在重启应用后恢复，系统电源设置保持不变

#### Scenario: [desktop-management/power-settings-open] 打开系统电源设置

- **WHEN** 用户点击「打开电源设置」
- **THEN** macOS 打开电池/节能设置面板，Windows 打开电源和睡眠设置；Linux 不展示该入口


### Requirement: GitHub 登录设备码自动复制

桌面端发起 GitHub 登录并取得设备码后 MUST 在打开 GitHub 验证页前尝试将设备码原样写入系统剪贴板，成功时 MUST 在界面显示已复制状态。自动写入失败 MUST NOT 阻止展示设备码与打开验证页，界面 MUST 不显示已复制状态，用户 MUST 仍可手动复制。自动复制 MUST 每次发起登录仅执行一次，MUST NOT 因界面重渲染重复写入；手动复制 MUST 能再次将当前设备码写入剪贴板并在成功后显示已复制状态。系统剪贴板写入 MUST 不依赖应用窗口保持焦点。

#### Scenario: [desktop-management/github-sign-in-auto-copy] 自动复制设备码

- **WHEN** 用户发起 GitHub 登录且服务端返回设备码
- **THEN** 设备码在打开 GitHub 验证页前被写入剪贴板，界面显示设备码与已复制状态，且不会因重渲染再次写入

#### Scenario: [desktop-management/github-sign-in-auto-copy-failed] 自动复制失败降级

- **WHEN** 用户发起 GitHub 登录并取得设备码，但系统剪贴板写入失败
- **THEN** 界面仍展示设备码并打开 GitHub 验证页，不显示已复制状态，用户可手动复制并成功写入


### Requirement: 桌面端显示工具调用块偏好

桌面设置「通用」分组 MUST 提供「显示工具调用块」开关，默认关闭。开关状态 MUST 作为设备本地偏好持久化，MUST NOT 写入 Daemon 或服务端。开关变化 MUST 立即作用于当前及后续会话：关闭时命令/编辑折叠在过程组摘要中，开启时命令/编辑作为单独工具块展示且默认折叠；读/搜索始终折叠为摘要。

#### Scenario: [desktop-management/settings-tool-blocks] 显示工具调用块偏好持久化

- **WHEN** 用户在设置「通用」分组关闭「显示工具调用块」并重启桌面端
- **THEN** 开关保持关闭，会话使用过程组合并模式；重新开启后命令/编辑显示为单独折叠的工具块

#### Scenario: [desktop-management/settings-tool-blocks-live] 开关立即生效

- **WHEN** 用户在已打开会话时切换「显示工具调用块」
- **THEN** 当前会话 transcript 立即按新设置重新分组，无需重启或重新打开会话

### Requirement: OAuth 预设在添加模型对话框中设备码登录

添加或编辑映射到 OAuth 的预设时，供应商对话框 MUST 隐藏 API Key 输入并要求通过设备码 OAuth 登录；发起登录后 MUST 展示用户码与验证地址并轮询状态；授权成功后 MUST 允许保存并将 `credentialRef` 随供应商提交；过期、拒绝或失败 MUST 展示错误且阻止在未登录时保存新供应商。编辑已有 OAuth 供应商且未重新登录时 MUST 保留原凭据引用。

#### Scenario: [desktop-management/providers-oauth-login] OAuth 预设登录后保存

- **WHEN** 用户在添加供应商对话框选择 `github-copilot` 预设，点击登录并完成设备码授权后保存
- **THEN** 对话框展示登录用户码并轮询，授权成功后显示已登录状态；保存请求携带凭据引用且不要求 API Key
