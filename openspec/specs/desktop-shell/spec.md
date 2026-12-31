# desktop-shell Specification

## Purpose

定义 Electron 桌面端的外壳行为：进程边界、`app://` 加载、一次性 Daemon 引导、桌面端六大导航、主题/语言与免登录登录边界。

## Requirements

### Requirement: 渲染进程直接发起 RPC

桌面端 MUST 在渲染进程直接通过 loopback Connect 访问本地 Daemon，并直接使用 gRPC-Web 访问服务端；main/preload MUST 只负责窗口、系统托盘、`app://`、`agentgo daemon ensure`、一次性 endpoint/token 引导、项目目录选择、打开系统电源设置、保持唤醒、诊断日志目录与反馈邮件，以及渲染进程向主进程的单向托盘状态上报。目录选择 MUST 使用系统原生目录选择器，且只向渲染进程返回用户选中的绝对路径（取消时为 `null`）。打开系统电源设置 MUST 只接受无参调用并由 main 使用固定平台映射，MUST NOT 接受渲染进程传入的任意 URL 或命令。保持唤醒 MUST 只接受布尔值，开启后由 main 阻止系统空闲休眠，关闭或应用退出 MUST 释放。诊断桥 MUST 只读取固定日志文件信息、打开固定日志目录，并使用固定收件人 `dev@agentgo.club` 打开系统邮件客户端；MUST NOT 接受渲染进程传入的任意路径或任意 URL。main/preload MUST NOT 提供通用 RPC/文件系统桥。

#### Scenario: [desktop-shell/renderer-rpc] 无 IPC RPC

- **WHEN** 渲染进程创建会话或发送消息
- **THEN** 请求由渲染进程直接发往 Daemon 的 loopback 端点，不经过 main 进程转发

#### Scenario: [desktop-shell/directory-picker] 原生目录选择

- **WHEN** 渲染进程请求选择项目目录
- **THEN** main 进程打开系统原生目录选择器，仅把选中的绝对路径或 `null` 返回渲染进程

#### Scenario: [desktop-shell/keep-awake-ipc] 窄保持唤醒接口

- **WHEN** 渲染进程以布尔值请求开启或关闭保持唤醒
- **THEN** main 进程仅在开启时阻止系统空闲休眠，关闭或应用退出时释放；非布尔值 MUST 被拒绝或不改变当前状态

#### Scenario: [desktop-shell/open-power-settings-ipc] 窄电源设置接口

- **WHEN** 渲染进程请求打开系统电源设置
- **THEN** main 进程按固定平台映射打开对应系统设置页面，不接受渲染进程提供的 URL；平台不支持时返回未打开且不打开任意地址

#### Scenario: [desktop-shell/diagnostics-ipc] 窄诊断接口

- **WHEN** 渲染进程请求读取日志信息、打开日志目录或打开反馈邮件
- **THEN** main 只使用固定日志路径与固定收件人 `dev@agentgo.club`；非法邮件内容被拒绝，不接受任意路径、任意 URL 或命令

### Requirement: app:// 加载资源

桌面端 MUST 通过自定义 `app://` scheme 加载渲染资源；生产 MUST NOT 使用 `file://` 或放行 `Origin: null`。

#### Scenario: [desktop-shell/app-protocol] app:// 加载

- **WHEN** Electron 窗口启动
- **THEN** 渲染资源从 `app://` 加载，服务端 CORS 看到登记 origin 而不是 `null`

### Requirement: 一次性 Daemon 引导

桌面端 MUST 启动时通过随包 CLI 执行 `agentgo daemon ensure` 完成 Daemon 版本与构建收敛，等待 CLI 成功退出后再读取并探测 endpoint，并把 endpoint 的端口与令牌一次性交给渲染进程；MUST NOT 在 CLI 完成前仅凭运行中的旧 endpoint 判定就绪；MUST NOT 在日志或 UI 中展示令牌。随包版本或构建与运行中 Daemon 不一致时，由 ensure 优雅停止并替换为随包版本。

#### Scenario: [desktop-shell/daemon-bootstrap] 启动确保 Daemon

- **WHEN** 桌面端启动，Daemon 未运行或运行中实例与随包版本/构建不一致
- **THEN** main 执行随包 `agentgo daemon ensure` 并等待其成功退出，之后把可用的端口/令牌交给渲染进程一次

#### Scenario: [desktop-shell/daemon-bootstrap-failure] 启动失败可见

- **WHEN** Daemon 无法启动
- **THEN** 桌面端显示可诊断错误，而不是空白窗口或无限等待

### Requirement: 主题与语言

桌面端 MUST 支持浅色、深色、跟随系统三种主题，以及简体中文/English 切换；选择 MUST 持久化并在重启后保留。应用语言 MUST 决定桌面端全部用户可见文案，包括导航、设置、菜单、对话框、按钮、输入占位符、空状态、状态标签、错误提示、toast 与无障碍名称；切换语言 MUST 立即更新已渲染界面，MUST NOT 需要重启。应用语言变化时文档语言元数据（`<html lang>`）MUST 同步更新。

#### Scenario: [desktop-shell/theme-language] 主题语言持久化

- **WHEN** 用户切换主题或语言并重启桌面端
- **THEN** 重启后使用上次选择；跟随系统时随系统主题变化

#### Scenario: [desktop-shell/language-all-copy] 全界面文案随语言切换

- **WHEN** 用户在桌面端切换语言并浏览导航、设置分组与正文、页面、菜单与对话框
- **THEN** 全部用户可见文案立即切换为所选语言，不残留另一语言；文档语言元数据同步更新

### Requirement: 免登录本地边界

未登录用户 MUST 能使用会话、项目、Agent、模型供应商与本地设置；手机远程接入等需要账号的能力 MUST 展示登录引导，MUST NOT 展示伪造的账号数据。

#### Scenario: [desktop-shell/login-boundary] 未登录使用本地能力

- **WHEN** 用户未登录并打开会话/Agent/提供商页面
- **THEN** 本地能力正常工作；需要账号的入口显示登录引导

### Requirement: 列表栏添加入口

桌面端项目与模型供应商列表栏 MUST 在列表项上方的列表栏顶部固定展示一行操作区，其中包含右对齐的仅图标方形 `+` 按钮；该按钮 MUST NOT 出现在窗口顶栏，MUST NOT 随列表滚动移出视野。没有添加入口的列表栏 MUST NOT 渲染空操作行。点击各 `+` 按钮 MUST 执行该栏目既有的添加动作。

#### Scenario: [desktop-shell/list-add-entry] 列表栏添加入口

- **WHEN** 用户切换到项目或模型供应商导航
- **THEN** 对应 `+` 图标按钮显示在列表栏顶部右侧，不在窗口顶栏，且列表滚动后仍保持可见

### Requirement: 列表栏宽度可调

桌面端列表栏与主内容区之间的垂直分隔线 MUST 提供可拖动的分隔条；用户按住并左右拖动时 MUST 实时调整列表栏宽度。列表栏宽度 MUST 限制在 200–560px，且主内容区 MUST 保留至少 420px 可用宽度；窗口宽度不足时最大宽度 MUST 相应收缩。调整后的宽度 MUST 持久化并在桌面端重启后保留。双击分隔条 MUST 恢复响应式默认宽度。分隔条 MUST 具备 separator 语义，并 MUST 支持左右方向键调整（按住 Shift 时使用更大步长）。

#### Scenario: [desktop-shell/sidebar-resize] 调整列表栏宽度

- **WHEN** 用户拖动列表栏与主内容区之间的分隔条，或聚焦分隔条后按左右方向键
- **THEN** 列表栏宽度实时变化并限制在允许范围内，主内容区保持至少 420px 可用宽度；重启后保留该宽度；双击分隔条恢复默认宽度

### Requirement: 系统托盘状态图标

桌面端 MUST 在 macOS 菜单栏与 Windows/Linux 系统托盘展示 agentgo 状态图标。托盘 MUST 由本地 Daemon 推送的运行中与等待确认会话数量驱动：数量变化后 MUST 立即反映，MUST NOT 依赖定时轮询或窗口重新聚焦；状态分为离线、空闲、只有运行中、有待确认（可同时有运行中），有待确认 MUST 优先展示。

macOS 图标 MUST 只在正常单色与离线灰显之间切换，运行中、待确认与空闲共用正常图标；数量 MUST 通过菜单栏标题显示：只有运行中时为运行中数量，有待确认时为 `待确认数量·总活跃数量`，空闲与离线 MUST 为空。Windows/Linux MUST 直接显示 `logo.svg` 的透明底品牌字标，不添加圆角方块或其它底图；状态变化 MUST NOT 移动或缩放字标。数字角标 MUST 叠加在字标右下角，并以擦除字标透明度形成的透明留白与字标分隔：只有运行中时为绿色角标并显示运行中数量，有待确认（无论是否同时运行中）时为黄色角标并只显示待确认数量，空闲 MUST 无角标，离线 MUST 使用灰阶图标且无角标。紧凑显示的数字超过 99 MUST 显示 `99+`；图标 MUST 保持静止，不播放动画。

Daemon 不可连接或状态流中断时 MUST 立即显示离线、清空计数与 macOS 标题，重连后以最新数量恢复。tooltip 与菜单 MUST 始终展示当前状态及完整的运行中/等待确认数量，不受紧凑截断影响，文案 MUST 跟随应用当前语言并在语言切换后立即更新。菜单 MUST 提供显示主窗口与退出 agentgo。点击窗口关闭按钮或系统关闭窗口 MUST 只隐藏主窗口，MUST NOT 结束桌面应用；应用 MUST 继续在后台运行并保留托盘图标。显示主窗口 MUST 恢复隐藏或最小化的主窗口。执行退出 MUST 结束桌面应用；Daemon MUST 按既有独立生命周期继续运行。

#### Scenario: [desktop-shell/tray-status] 托盘反映状态与计数

- **WHEN** 本地 Daemon 就绪，后台会话在空闲、运行中、等待确认之间变化或结束
- **THEN** 无需等待周期刷新或切回窗口，托盘图标、标题、tooltip 与菜单即展示最新数量；存在等待确认会话时优先展示待确认但仍保留运行中数量

#### Scenario: [desktop-shell/tray-compact-counts] 各平台紧凑显示数量

- **WHEN** 运行中或待确认会话数量变化（包括同时存在和超过 99）
- **THEN** macOS 标题按 `运行中数` 或 `待确认数·总活跃数` 显示，Windows/Linux 按状态显示绿色运行中角标或黄色待确认角标，超过 99 显示 `99+`；tooltip 与菜单保留完整数量

#### Scenario: [desktop-shell/tray-offline-clear] 断开即离线清空

- **WHEN** 本地 Daemon 不可连接或状态流中断
- **THEN** 托盘立即显示无角标的离线灰显图标，清空计数与 macOS 标题，tooltip 显示 Daemon 未连接；恢复连接并以最新数量重新显示

#### Scenario: [desktop-shell/tray-logo-mark] 托盘字标与项目 logo 一致

- **WHEN** 托盘显示在线、待确认、运行中或离线状态
- **THEN** Windows/Linux 显示透明底品牌蓝 A 字标（离线为灰色），不带圆角方块背景；角标与字标之间有透明留白且不改变字标位置与比例；macOS 单色模板使用同一字标轮廓

#### Scenario: [desktop-shell/tray-language-switch] 托盘文案跟随语言切换

- **WHEN** 应用语言在简体中文与 English 之间切换且托盘可见
- **THEN** 托盘 tooltip 与菜单文案立即使用新语言，图标、标题、状态与运行中/等待确认计数保持不变

#### Scenario: [desktop-shell/close-to-tray] 关闭窗口隐藏到托盘

- **WHEN** 用户关闭主窗口
- **THEN** 窗口被隐藏而应用继续运行、托盘图标保留；选择显示主窗口后窗口恢复

#### Scenario: [desktop-shell/tray-quit] 托盘退出结束应用

- **WHEN** 用户选择托盘菜单的退出
- **THEN** 桌面应用退出且托盘图标移除；本地 Daemon 不被结束

### Requirement: 非会话页瞬时反馈

桌面端非会话页的瞬时操作反馈（设为默认模型、移除项目、Agent 安装与升级）MUST 以 toast 呈现。toast MUST 固定在内容区右上角、Header 下方，MUST NOT 参与内容布局或推挤内容；MUST 自动消失。多条 toast MUST 最新在前堆叠且数量受限；相同文案重复触发 MUST 刷新同一条而不是叠加。会话内提示 MUST 继续显示在会话区，MUST NOT 因切换到非会话页而出现在页面上。

#### Scenario: [desktop-shell/toast-feedback] 非会话页反馈使用 toast

- **WHEN** 用户在供应商、项目或 Agent 页完成对应操作
- **THEN** 内容区右上角出现对应 toast，页面内容不位移，toast 随后自动消失

#### Scenario: [desktop-shell/toast-no-cross-page] 会话提示不跨页

- **WHEN** 会话内产生提示后用户切换到非会话页
- **THEN** 该会话提示不在非会话页显示

### Requirement: 全局操作错误以 toast 呈现

桌面端跨页操作失败（包括 Agent 检测、安装、升级与设为默认，项目加载、添加与删除，供应商刷新与删除，会话创建，会话 Agent/模式/模型切换，默认模型读写等）MUST 以内容区右上角的错误 toast 呈现，MUST NOT 在主内容区顶部渲染全局内联错误横幅。错误 toast MUST 使用与内联错误一致的可读摘要与提示分类，MUST 支持展开与收起诊断详情（原始错误与错误码）。错误 toast MUST 约 8 秒后自动消失；指针悬停在错误 toast 上、焦点位于 toast 内或详情展开期间 MUST 暂停自动消失计时，解除后按剩余时间继续。错误 toast 与普通 toast MUST 共享同一堆叠队列：最新在前、最多 3 条，相同错误重复触发 MUST 刷新同一条而不是叠加；普通 toast 仍约 4 秒自动消失。错误 toast MUST NOT 参与内容布局或推挤内容；错误 toast 未消失前切换页面 MUST 继续按 toast 生命周期展示，MUST NOT 变为页面内联横幅。

#### Scenario: [desktop-shell/global-error-toast] 操作失败以错误 toast 呈现

- **WHEN** 用户在 Agent 页触发重新检测或安装失败，或其他页面操作返回错误
- **THEN** 内容区右上角出现错误 toast，显示当前语言下的可读摘要与提示；展开「查看详情」显示原始错误与错误码，页面不出现顶部内联横幅且内容不位移

#### Scenario: [desktop-shell/error-toast-lifecycle] 错误 toast 停留与暂停

- **WHEN** 错误 toast 出现后用户未悬停、聚焦或展开详情
- **THEN** 约 8 秒后错误 toast 自动消失；当指针悬停、焦点在 toast 内或详情展开时计时暂停，解除后按剩余时间继续并在到期后消失

#### Scenario: [desktop-shell/error-toast-dedupe] 相同错误去重与数量上限

- **WHEN** 相同错误在短时间内重复产生，或错误与普通提示合计超过 3 条
- **THEN** 相同错误只保留一条并刷新计时，队列最多显示最新 3 条

### Requirement: 导航栏账户入口

桌面端左侧导航栏底部 MUST 提供账户入口按钮（不属于六大一级导航项）。已登录且账号资料可用时，入口 MUST 显示账号名称首字符（名称为空时回退邮箱首字符）；未登录或资料尚不可用时 MUST 显示通用用户图标，MUST NOT 显示账号 ID 首字符或占位字母。入口 MUST 是可键盘聚焦的按钮，具备可访问名称与悬浮提示（未登录为「登录」，已登录为「账户」或账号标识），并在悬停、聚焦、按下时提供可见反馈。点击入口 MUST 切换到设置页并选中账户分组：未登录显示登录表单，已登录显示账号信息与退出登录。

#### Scenario: [desktop-shell/rail-account-entry] 账户入口展示身份

- **WHEN** 桌面端渲染左侧导航栏底部账户入口
- **THEN** 已登录显示账号名称或邮箱首字符，未登录或账号信息加载中显示通用用户图标；入口是可聚焦按钮，具备可访问名称

#### Scenario: [desktop-shell/rail-account-navigate] 点击账户入口进入账户设置

- **WHEN** 用户点击左侧导航栏底部账户入口
- **THEN** 主内容区切换到设置页账户分组：未登录显示登录表单，已登录显示账号名称、邮箱、登录状态与退出登录

### Requirement: Daemon 存活探测与恢复

桌面端 MUST 在把 endpoint 交给渲染进程前探测 Daemon 存活；启动与恢复时 MUST 通过随包 `agentgo daemon ensure` 完成版本收敛后再读取 endpoint，探测失败或 endpoint 陈旧时 MUST 重新运行 `agentgo daemon ensure`。渲染进程在事件流因 Daemon 不可用而中断时 MUST 重新获取 endpoint；端口或令牌变化时 MUST 重建 client 并恢复会话同步。

#### Scenario: [desktop-shell/daemon-recover] Daemon 退出后恢复

- **WHEN** Daemon 进程退出或 endpoint 无法响应探测
- **THEN** main 运行随包 `agentgo daemon ensure` 启动新 Daemon，渲染进程取得新 endpoint、重建 client 并恢复事件流

### Requirement: 六大导航固定顺序

桌面端 MUST 按固定顺序展示会话、项目、Agent、模型供应商、统计、设置六个一级导航项；未登录时六个入口仍显示。

#### Scenario: [desktop-shell/six-nav] 导航顺序固定

- **WHEN** 桌面端打开
- **THEN** 六个导航项按固定顺序显示，切换后列表栏（统计页除外）与主内容区展示对应内容

### Requirement: 应用菜单

桌面端 MUST 提供随应用语言本地化的原生应用菜单。菜单 MUST 至少包含关于、设置、隐藏/退出、编辑（撤销、重做、剪切、复制、粘贴、全选）与窗口操作。菜单文案 MUST 来自共享文案表，并 MUST 在应用语言切换后立即重建为新语言，MUST NOT 需要重启。选择设置 MUST 显示主窗口并进入设置。应用菜单 MUST NOT 改变关闭窗口隐藏到托盘与托盘退出的既有行为。macOS MUST 在系统菜单栏展示该菜单；Windows MUST 隐藏应用菜单栏行（不可见且按 Alt 不唤出），应用菜单仅作为快捷键来源保留（如 `Ctrl+,` 打开设置、编辑与窗口操作快捷键）。

#### Scenario: [desktop-shell/app-menu-language] 应用菜单随语言切换

- **WHEN** 应用语言在简体中文与 English 之间切换
- **THEN** 原生应用菜单的关于、设置、编辑与窗口等文案立即切换为新语言，角色与快捷键保持可用

#### Scenario: [desktop-shell/app-menu-settings] 从应用菜单进入设置

- **WHEN** 用户选择应用菜单的设置
- **THEN** 主窗口显示并进入设置页；关闭窗口仍按既有规则隐藏到托盘

#### Scenario: [desktop-shell/windows-menu-shortcuts] Windows 隐藏菜单栏保留快捷键

- **WHEN** 桌面端在 Windows 运行且用户按 Alt 或使用 `Ctrl+,`、编辑与窗口快捷键
- **THEN** 按 Alt 不出现菜单栏；`Ctrl+,` 显示主窗口并进入设置，编辑与窗口快捷键保持可用

### Requirement: Windows 窗口顶栏

Windows 桌面端 MUST 使用自绘窗口顶栏，MUST NOT 展示原生标题栏，MUST NOT 在窗口顶部展示应用菜单栏行。顶栏 MUST 为通栏细条并沿用当前主题的窗口底色，空白区域 MUST 可拖动窗口且双击 MUST 切换最大化/还原。顶栏右侧 MUST 依次提供最小化、最大化/还原、关闭三个按钮；图标 MUST 使用扁平线条样式，悬停 MUST 有可见反馈，关闭按钮悬停 MUST 为红底白图标。按钮 MUST 具备跟随应用语言的本地化无障碍名称与提示。关闭按钮 MUST 保持隐藏到托盘的既有行为；最小化与最大化/还原 MUST 作用于当前窗口。macOS 与 Linux 的窗口外壳 MUST 保持不变。

#### Scenario: [desktop-shell/windows-titlebar] Windows 自绘顶栏替代原生标题栏与菜单行

- **WHEN** 桌面端在 Windows 打开主窗口
- **THEN** 不显示原生标题栏和 `agentgo 编辑 视图 窗口` 菜单行；顶部显示主题底色的通栏细顶栏，右侧依次为最小化、最大化、关闭按钮，拖动顶栏可移动窗口，双击空白处切换最大化/还原

#### Scenario: [desktop-shell/windows-window-controls] 顶栏按钮执行窗口操作

- **WHEN** 用户点击 Windows 顶栏的最小化、最大化/还原或关闭按钮
- **THEN** 窗口分别最小化、最大化或还原、关闭并隐藏到托盘；按钮名称随应用语言变化

#### Scenario: [desktop-shell/windows-maximize-state] 最大化状态同步还原按钮

- **WHEN** 窗口最大化或还原（含双击顶栏与系统操作）
- **THEN** 顶栏按钮切换为还原图标与「还原窗口」标签，还原后切回最大化图标与标签

### Requirement: 桌面端错误展示

桌面端在请求、操作、登录或连接失败时 MUST 以用户可读摘要展示错误，MUST NOT 以 ConnectRPC 状态码前缀、原始异常字符串或纯英文技术错误作为主文案。存在可诊断的原始信息时 MUST 通过可展开详情保留原始错误与错误码，MUST 支持收起与重新展开；已本地化的业务提示与输入校验文案 MAY 直接作为摘要展示且 MUST NOT 被误判为未知技术错误。错误展示 MUST NOT 破坏原有重试、表单输入或弹窗状态。

#### Scenario: [desktop-shell/error-readable-summary] 技术错误显示可读摘要

- **WHEN** 桌面端收到带 `[internal]` 等状态码前缀、原始异常或纯英文技术信息的错误
- **THEN** 界面主文案显示当前语言的可读摘要，不包含 `[internal]`、异常栈或原始技术文本

#### Scenario: [desktop-shell/error-diagnostic-detail] 展开与收起诊断详情

- **WHEN** 用户点击错误区的「查看详情」
- **THEN** 界面显示去前缀后的原始错误信息与错误码；点击「收起详情」后恢复摘要视图

#### Scenario: [desktop-shell/error-localized-copy] 已本地化文案原样展示

- **WHEN** 错误或校验信息已经是当前语言的业务文案
- **THEN** 界面原样展示该文案，不替换为通用错误标题
