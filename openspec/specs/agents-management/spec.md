# agents-management Specification

## Purpose

定义内置 Agent 的已安装/未安装检测、版本与登录状态展示、npm 安装与升级、默认 Agent 持久化，以及桌面 Agent 页的外部行为。

## Requirements

### Requirement: Agent 检测与目录

Daemon MUST 提供内置 Agent 目录并区分已安装/未安装；已安装项 MUST 尽力从 PATH 检测可执行路径与版本。已安装项报告的版本 MUST 为纯语义化版本号（可保留 prerelease/build 后缀），MUST NOT 包含 CLI 名称、横幅或其它额外文本。检测时 MUST 对已安装与未安装 Agent 都尽力查询包管理器中的最新版本；查询失败 MUST NOT 写入或伪造最新版本。未安装项的更新状态 MUST 保持不可升级。登录状态 MUST 在可确定时报告 `authenticated` 或 `unauthenticated`，无法确定时 MUST 报告 `unknown`，MUST NOT 伪造。登录态探测 MUST 只读、设有超时与缓存，并在重新检测时刷新；探测失败 MUST 视为 unknown。

#### Scenario: [agents-management/detect] 已安装与未安装分组

- **WHEN** 用户打开 Agent 页或触发重新检测
- **THEN** 已安装 Agent 显示版本与可执行路径，未安装 Agent 显示为未安装；无法确定的登录状态显示未知

#### Scenario: [agents-management/detect-version-format] 版本只展示版本号

- **WHEN** Agent CLI 的 `--version` 输出包含名称、横幅或其它额外文本
- **THEN** AgentInfo 的版本只包含纯语义化版本号，并保留 prerelease/build 后缀

#### Scenario: [agents-management/detect-latest-uninstalled] 未安装 Agent 也展示最新版本

- **WHEN** 用户打开 Agent 页或触发重新检测，且某个 Agent 未安装
- **THEN** 该 Agent 的最新版本来自包管理器查询；查询失败时不更新，且更新状态不可升级

#### Scenario: [agents-management/login-status-probe] 登录态三态展示

- **WHEN** 已安装 Agent CLI 可确定已登录或未登录
- **THEN** AgentInfo 的 `login_status` 分别为 `authenticated` 或 `unauthenticated`，桌面 Agent 页显示已登录/未登录

#### Scenario: [agents-management/login-status-unknown] 探测失败不伪造

- **WHEN** Agent CLI 未安装、探测超时或无法可靠判断登录态
- **THEN** `login_status` 为 `unknown`，桌面显示未知，不推断为已登录

### Requirement: Agent 安装与升级

Daemon MUST 能通过包管理器安装未安装 Agent、对已安装但版本无法识别的 Agent 重新安装最新版本，并在有新版本时升级已安装 Agent。操作结果 MUST 以真实退出状态为准；失败 MUST 返回可诊断错误且不得标记为已安装/已升级。升级 MUST NOT 降级到更低版本。包管理器安装命令 MUST 使用足够长的超时（不少于 10 分钟），避免大体量 Agent 的冷缓存安装在完成前被终止。安装、升级与重新安装操作 MUST 串行执行；并发请求 MUST 按到达顺序排队，任意时刻 MUST NOT 有多个包管理器安装同时进行。单个请求失败 MUST NOT 阻塞后续排队请求。

#### Scenario: [agents-management/install] 安装 Agent

- **WHEN** 用户对未安装 Agent 点击安装且安装命令成功
- **THEN** 重新检测后该 Agent 显示已安装、版本与路径

#### Scenario: [agents-management/install-failure] 安装失败可见

- **WHEN** 安装命令失败
- **THEN** 页面显示失败原因，Agent 仍为未安装，不伪造成功

#### Scenario: [agents-management/upgrade] 升级不降级

- **WHEN** 用户升级有更新版本的 Agent
- **THEN** Daemon 执行升级并重新检测；若远端版本不高于当前版本则不执行降级

#### Scenario: [agents-management/install-serialized] 安装与升级串行执行

- **WHEN** 多个安装或升级请求同时到达 Daemon
- **THEN** 请求按到达顺序逐个执行，任意时刻最多一个包管理器安装在运行；所有请求最终各自成功或失败

#### Scenario: [agents-management/install-timeout] 大包冷缓存安装不被过短超时终止

- **WHEN** 大体量 Agent 在慢速网络或冷缓存下安装耗时超过 5 分钟
- **THEN** 安装命令不会被过短的固定超时终止，可在 15 分钟量级内继续直至完成；失败时返回可诊断错误，不伪造成功

#### Scenario: [agents-management/reinstall-unknown-version] 版本无法识别的已安装 Agent 可重装

- **WHEN** 已安装 Agent 的版本无法识别（版本为空）且用户触发重新安装
- **THEN** Daemon 重新执行包管理器安装最新版本，返回重新检测后的已安装状态与版本

### Requirement: 默认 Agent

Daemon MUST 持久化默认 Agent；项目或普通会话未指定 Agent 时 MUST 使用默认 Agent。设置为未安装或不支持的 Agent MUST 被拒绝。默认选择 MUST 跨重启保留。Daemon MUST 在 Agent 目录中返回默认标记，并 MUST 支持清除默认 Agent。清除后，未指定 Agent 的会话创建 MUST 失败并返回可诊断错误；既有会话 MUST 保持各自的 Agent；清除结果 MUST 跨重启保留。

#### Scenario: [agents-management/default] 默认 Agent 新会话

- **WHEN** 用户设置已安装 Agent 为默认并创建未指定 Agent 的会话
- **THEN** 新会话使用该默认 Agent，Agent 目录返回对应默认标记，重启后默认值仍保留

#### Scenario: [agents-management/default-invalid] 拒绝无效默认

- **WHEN** 用户将未安装或不支持的 Agent 设为默认
- **THEN** 设置失败并返回可诊断错误，原默认值不变

#### Scenario: [agents-management/default-clear] 清除默认 Agent

- **WHEN** 用户清除默认 Agent
- **THEN** Agent 目录不再返回默认标记；创建未指定 Agent 的会话失败并返回可诊断错误；既有会话的 Agent 不变

#### Scenario: [agents-management/default-clear-restart] 清除后跨重启保持

- **WHEN** 用户清除默认 Agent 后重启 Daemon
- **THEN** 默认 Agent 仍为空，Agent 目录不返回默认标记

### Requirement: 桌面默认标记来自 Daemon

桌面 Agent 页 MUST 以 Daemon 目录返回的 `is_default` 显示默认标记与默认操作状态；MUST NOT 使用本地设置作为默认来源。

#### Scenario: [agents-management/desktop-default-daemon] 默认标记来自 Daemon

- **WHEN** 用户在桌面 Agent 页设置或清除默认 Agent
- **THEN** 页面按 Daemon 刷新后的 `is_default` 更新默认标记，桌面端不写本地默认值

### Requirement: 桌面 Agent 页面

桌面 Agent 页 MUST 按已安装/未安装分组，展示版本、最新版本、路径、登录状态、更新状态与默认标记；MUST 提供安装、升级、重新安装、重新检测与设为默认操作。打开 Agent 页 MUST 触发一次检测以刷新版本与最新版本。安装或升级进行中 MUST 禁用该 Agent 自身的安装与升级操作，并在其按钮上显示「安装中」/「升级中」；MUST NOT 重复触发同一 Agent 的操作。其他 Agent 的安装/升级请求 MUST 排队并在前一个操作完成后自动执行。进行中 MUST 显示旋转的不确定进度指示与当前阶段文案（排队中/正在安装/正在校验）；MUST NOT 显示伪造的确定百分比。未安装 Agent MUST NOT 提供设为默认 Agent 操作。未安装 Agent 的安装入口 MUST 位于详情页「最新版本」行；详情页 MUST NOT 在底部展示未安装 Agent 汇总列表。已安装但当前版本无法识别的 Agent MUST 在详情页「最新版本」行提供「重新安装」操作；重新安装进行中 MUST 在按钮上显示「重装中」并禁用，MUST 与其他 Agent 的安装/升级排队执行，并显示旋转进度与阶段文案。登录状态 MUST 展示 `authenticated`/`unauthenticated`/`unknown` 对应的已登录/未登录/未知，MUST NOT 使用固定占位文本。

#### Scenario: [agents-management/desktop-page] 安装与默认操作

- **WHEN** 用户在 Agent 页安装 Agent 并设为默认
- **THEN** 页面按真实检测结果更新分组与默认标记，失败时展示错误

#### Scenario: [agents-management/desktop-page-install-entry] 未安装 Agent 详情提供安装入口

- **WHEN** 用户在 Agent 页选中一个未安装 Agent
- **THEN** 详情页在「最新版本」行显示「安装」按钮，详情页底部不展示未安装 Agent 汇总列表

#### Scenario: [agents-management/desktop-page-install-busy] 安装进行中可见且防重

- **WHEN** 用户点击安装且 Daemon 尚未返回
- **THEN** 安装按钮显示「安装中」并禁用，同一 Agent 的安装/升级不可重复触发；成功或失败后恢复，失败展示错误

#### Scenario: [agents-management/desktop-page-upgrade-busy] 升级进行中可见且防重

- **WHEN** 用户点击升级且 Daemon 尚未返回
- **THEN** 升级按钮显示「升级中」并禁用，同一 Agent 的安装/升级不可重复触发；成功或失败后恢复，失败展示错误

#### Scenario: [agents-management/desktop-page-install-progress] 进行中显示旋转进度与阶段文案

- **WHEN** 用户点击安装或升级且操作尚未完成
- **THEN** 按钮显示旋转进度指示与「安装中」/「升级中」，详情展示当前阶段文案；排队时显示「排队中」，请求返回后阶段切换为「正在校验」；不显示数字百分比

#### Scenario: [agents-management/desktop-page-install-queue] 其他 Agent 可排队安装

- **WHEN** 一个 Agent 安装或升级进行中，用户对另一个未安装 Agent 点击安装
- **THEN** 请求进入队列且按钮显示「排队中」；前一个操作完成后自动开始，无需再次点击

#### Scenario: [agents-management/desktop-page-default-only-installed] 未安装不提供设为默认

- **WHEN** 用户查看未安装 Agent 的详情
- **THEN** 不显示「设为默认 Agent」操作；已安装 Agent 详情仍提供该操作

#### Scenario: [agents-management/desktop-page-reinstall-unknown] 版本未知提供重新安装入口

- **WHEN** 用户选中一个已安装但当前版本无法识别（显示 —）的 Agent
- **THEN** 详情页在「最新版本」行显示「重新安装」按钮而非「升级」；点击后按钮显示「重装中」与旋转进度、详情展示阶段文案，完成后按真实检测结果更新版本；成功后以 toast 提示

### Requirement: Agent 目录暴露模式能力

Agent 列表、检测结果与安装/升级返回的 AgentInfo MUST 返回该 Agent 声明的模式 id 列表；未声明模式的 Agent MUST 返回空列表。模式列表 MUST 来自实际注册的适配器描述，MUST NOT 根据 Agent 名称伪造。列表首项 MUST 与 Daemon 使用的默认模式一致。

#### Scenario: [agents-management/agent-modes] AgentInfo 返回真实模式

- **WHEN** 客户端读取 Agent 列表或重新检测 Agent
- **THEN** 每个 AgentInfo 包含其适配器声明的模式列表；未声明时为空的列表

#### Scenario: [agents-management/agent-modes-install] 安装后返回模式

- **WHEN** 用户安装一个声明了模式的 Agent 并重新检测
- **THEN** 返回的 AgentInfo 模式列表与适配器声明一致，不需要客户端硬编码 Agent 名称

### Requirement: AgentInfo 暴露原生上下文能力

Agent 列表、检测结果与安装/升级返回的 AgentInfo MUST 暴露该 Agent 实际声明的原生上下文能力：是否支持原生会话、resume、结构化导出、播种方式与原生 home 是否持久；支持 ACP 的 Agent MUST 暴露探测到的协议版本、load/resume、模式与模型配置能力。能力 MUST 来自实际注册的适配器与运行期探测，MUST NOT 根据 Agent 名称伪造；探测失败时 MUST 明确报告未知或不支持。

#### Scenario: [agents-management/agent-native-capabilities] 列表暴露原生能力

- **WHEN** 用户打开或刷新 Agent 页
- **THEN** 每个 Agent 显示其原生上下文能力与是否支持 ACP，未知时不伪造

#### Scenario: [agents-management/agent-acp-probe] ACP 探测结果

- **WHEN** 某个 CLI Agent 安装并支持 ACP
- **THEN** AgentInfo 返回探测到的协议版本、load/resume 支持、模式与模型配置类别

#### Scenario: [agents-management/agent-native-capability-unknown] 探测失败明确未知

- **WHEN** 适配器无法探测某 Agent 的原生或 ACP 能力
- **THEN** AgentInfo 返回未知或不支持，不声明虚假能力

### Requirement: 桌面 Agent 页列表只查看详情

桌面 Agent 页的已安装/未安装列表项点击 MUST 只改变右侧详情所展示的 Agent，MUST NOT 对已选中会话调用 `SetSessionAgent`，MUST NOT 改变该会话的 Agent。Agent 页 MUST NOT 提供切换已选中会话 Agent 的操作；切换 MUST 仅由会话页的 Agent 选择器触发并沿用既有的会话已完成/回合进行中限制。列表点击 MUST NOT 改变全局当前 Agent 或 composer 的 Agent 选择。

#### Scenario: [agents-management/desktop-page-view-only] 列表点击仅查看详情

- **WHEN** 用户已选中一个会话，并在 Agent 页点击另一个 Agent
- **THEN** 右侧详情切换为该 Agent，已选中会话的 Agent 保持不变，且不产生 `SetSessionAgent` 请求

#### Scenario: [agents-management/desktop-page-explicit-switch] 显式切换当前会话

- **WHEN** 用户在 Agent 页查看任一已安装或未安装 Agent 的详情
- **THEN** 详情页不提供「切换当前会话」操作；切换会话 Agent 仅能通过会话页 Agent 选择器完成

### Requirement: AgentInfo 暴露运行中追加输入能力

Agent 列表、检测结果与安装/升级返回的 AgentInfo MUST 暴露该 Agent 适配器声明的 `steering` 能力；未声明或探测失败时 MUST 返回 false，MUST NOT 根据 Agent 名称、Provider 家族或安装状态伪造。

#### Scenario: [agents-management/agent-steering] AgentInfo 返回真实 steering 能力

- **WHEN** 客户端读取 Agent 列表或重新检测 Agent
- **THEN** 每个 AgentInfo 的 `steering` 与注册适配器的声明一致；未声明时为 false
