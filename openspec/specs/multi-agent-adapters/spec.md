# multi-agent-adapters Specification

## Purpose

为 Gemini CLI、opencode、Qwen Code、Kimi CLI 与 DeepSeek Harness 定义可检测、可启动、可切换的 Agent 适配器行为，并保证事件归一化、权限与中断与其他 Agent 一致。

## Requirements

### Requirement: 新增 Agent 注册与检测

Daemon MUST 注册五个新增 Agent：`gemini`、`opencode`、`qwen`、`kimi`、`deepseek`，每个 MUST 提供显示名、入站协议、能力、切换模式、安装包名与版本检测命令。DeepSeek Harness MUST 使用 npm 包 `@deepseek-ai/dsh`、binary `dsh` 与入站协议 `openai_chat`。检测 MUST 以真实可执行文件与退出状态为准，无法确定版本/登录状态时显示未知。

#### Scenario: [multi-agent-adapters/detect] 识别新增 Agent

- **WHEN** 用户打开或刷新 Agent 页
- **THEN** 五个 Agent 各自显示已安装/未安装、版本与路径；缺失时显示未安装而非伪造

### Requirement: 会话切换与运行边界

五个 Agent MUST 支持在 completed 会话中切换并保留完整历史；running/pending 时 MUST 拒绝切换。切换后 MUST 按目标账本建立或恢复原生会话：无账本则全量播种，有账本则 resume + 增量。默认 Agent、项目会话与模型能力校验 MUST 与其他 Agent 使用同一规则。

#### Scenario: [multi-agent-adapters/switch] 切换到 opencode

- **WHEN** 用户在 completed 会话选择 opencode
- **THEN** 后续 turn 使用 opencode，目标原生会话按账本建立或恢复；运行中切换被拒绝

#### Scenario: [multi-agent-adapters/switch-native-seed] 切换时建立原生会话

- **WHEN** 首次切到某个 CLI Agent
- **THEN** 适配器创建原生会话并播种一次，后续 turn 使用原生 resume

### Requirement: 权限与中断

五个适配器 MUST 支持 ACP 权限请求/响应、中断与进程清理；无法支持的能力 MUST 明确报告不支持而非静默忽略。

#### Scenario: [multi-agent-adapters/interrupt] 中断清理进程

- **WHEN** 用户中断运行中的新 Agent turn
- **THEN** 子进程与工具进程被终止，turn 结束且会话 completed

#### Scenario: [multi-agent-adapters/runtime-unsupported] 明确报告不支持

- **WHEN** CLI 无法支持某项适配器能力
- **THEN** 适配器明确报告不支持，不静默丢弃

### Requirement: 通用 CLI Agent 的网关路由

Gemini、opencode、Qwen Code、Kimi CLI 与 DeepSeek Harness 在 `route=gateway` 时 MUST 通过内嵌模型网关访问模型；MUST 注入对应 CLI 的 Base URL、短期令牌与模型配置，并清理上游 API Key；无法可靠约束端点或认证的 Agent MUST fail-closed，MUST NOT 静默直连。gateway 配置目录 MUST 稳定并按会话/路由隔离，令牌轮换重启后 MUST 通过原生会话引用恢复。

#### Scenario: [multi-agent-adapters/gateway-route] 经网关调用

- **WHEN** 用户为五个 CLI Agent 之一选择自定义提供商模型并启动 turn
- **THEN** CLI 请求发往 loopback 网关，上游只收到网关注入的真实 Key

#### Scenario: [multi-agent-adapters/gateway-config-isolation] 用户配置不覆盖网关

- **WHEN** 用户本机存在该 CLI 的 provider 或 Base URL 配置
- **THEN** gateway 会话使用独立配置目录，请求仍被约束到网关

#### Scenario: [multi-agent-adapters/gateway-fail-closed] 无法约束时拒绝

- **WHEN** 某 CLI 无法被网关变量与配置隔离可靠约束
- **THEN** 该 Agent 的 gateway 路由标记为不可用并拒绝启动，不直连上游

#### Scenario: [multi-agent-adapters/gateway-token-rotation-native] 令牌轮换后恢复会话

- **WHEN** gateway 令牌轮换导致 ACP 进程重启
- **THEN** 新进程使用稳定配置目录与账本引用恢复原生会话，不重新播种完整历史

### Requirement: 跨 Agent 单一行日志

同一会话内切换不同 CLI Agent 时，durable transcript MUST 保持为同一份行日志；不同 Agent 的行 MUST 使用一致的 `row_kind='line'` 信封，`provider` MUST 标识产出 Agent 的 provider family。客户端 MUST 能按 `seq` 顺序还原跨 Agent 的完整对话。

#### Scenario: [multi-agent-adapters/single-line-transcript] 切换后仍是同一行日志

- **WHEN** 会话从 Agent A 切换到 Agent B 并继续对话
- **THEN** 新行追加到同一会话的行日志，客户端按顺序看到 A 与 B 的完整内容

### Requirement: 五个 CLI 使用 ACP 启动与事件归一化

Gemini、Qwen、opencode、Kimi 与 DeepSeek Harness 适配器 MUST 通过 ACP（JSON-RPC over stdio）启动：Gemini `--experimental-acp`、Qwen `--acp`、opencode `acp`、Kimi `acp`、DeepSeek Harness `--profile acp`。适配器 MUST 完成 initialize 能力探测，并把 `session/update` 归一化为统一 AgentEvent；MUST NOT 泄漏 ACP 原始帧。未知通知 MUST 被忽略或诊断，MUST NOT 破坏 turn。适配器 MUST 尽力解析 `usage_update` 与 prompt result 中的 token 字段；usage-only 更新 MUST NOT 打断思考段，缺失字段 MUST NOT 伪造。

#### Scenario: [multi-agent-adapters/acp-entry] 按 CLI 启动 ACP

- **WHEN** Daemon 为五个 CLI Agent 之一启动会话
- **THEN** 适配器以对应 ACP 子命令启动子进程并完成 initialize

#### Scenario: [multi-agent-adapters/acp-stream] 归一化流式更新

- **WHEN** ACP Agent 发送 agent message、tool call 与 reasoning 更新
- **THEN** 客户端收到统一 delta/item/usage/completed 事件，未知帧被忽略而不破坏 turn

#### Scenario: [multi-agent-adapters/acp-load-replay] 抑制加载 replay

- **WHEN** 适配器为恢复会话调用 `session/load` 或 `session/resume`
- **THEN** 加载期间与 replay 宽限窗口内的更新不进入 live/durable；`user_message_chunk` 始终丢弃

#### Scenario: [multi-agent-adapters/acp-usage] 解析 usage_update

- **WHEN** ACP Agent 发出带 input/output/cache token 字段的 `usage_update`（camelCase 或 snake_case）
- **THEN** 适配器为该更新产生一条 usage 事件并保持当前思考段不分裂；没有 token 字段的上下文占用更新不产生 usage 事件

### Requirement: ACP 原生会话 attach 与恢复

适配器 MUST 优先使用 `session/resume` 恢复已有会话；不支持 resume 时 MAY 使用 `session/load`；两者都不可用时 MUST 新建 `session/new` 并按全量上下文播种。会话 id MUST 交给 Daemon 账本；关闭时 MUST NOT 删除 CLI 原生会话目录或稳定配置目录。

#### Scenario: [multi-agent-adapters/acp-resume] resume 恢复

- **WHEN** Daemon 传入已有 ACP 会话引用且 Agent 声明 resume
- **THEN** 适配器调用 `session/resume`，不创建新会话、不重放历史

#### Scenario: [multi-agent-adapters/acp-load] load 恢复

- **WHEN** Agent 不支持 resume 但支持 loadSession
- **THEN** 适配器调用 `session/load` 并抑制 replay

#### Scenario: [multi-agent-adapters/acp-unavailable] 恢复不可用

- **WHEN** resume/load 都不可用或失败
- **THEN** 适配器新建会话并按全量上下文播种，同时把失败作为可诊断状态上报

### Requirement: ACP 首轮播种与增量

切换到 CLI Agent 时，适配器 MUST 把 ContextBundle 渲染为 ACP ContentBlocks 并随首个 `session/prompt` 发送一次；切回旧 Agent 时 MUST 只发送 `covered` 水位之后的增量。播种 MUST NOT 出现在客户端可见 transcript；超过上下文大小上限时 MUST 使用资源链接或明确失败，MUST NOT 静默截断。命令轮（`TurnInput.command = true`）在 Daemon 判定为延后移交时 MUST NOT 收到 `context`；该轮 prompt MUST 只包含用户原始命令文本。随后第一条普通 turn MUST 按账本补交完整待处理区间。

#### Scenario: [multi-agent-adapters/seed-first-prompt] 首轮播种

- **WHEN** 会话切到 CLI Agent 且没有可恢复的原生会话，当前输入是普通消息
- **THEN** 首个 prompt 包含翻译后的上下文与用户原始输入，后续 turn 不再重复播种

#### Scenario: [multi-agent-adapters/delta-first-prompt] 切回增量

- **WHEN** 切回之前使用过的 CLI Agent 且当前输入是普通消息
- **THEN** prompt 只包含该会话覆盖水位之后的增量与当前输入

#### Scenario: [multi-agent-adapters/seed-once] 至多一次

- **WHEN** 首轮播种后 turn 成功
- **THEN** 后续 turn 不重复播种；若首轮失败或取消，下一轮新建会话并全量播种，不重试旧会话

#### Scenario: [multi-agent-adapters/seed-too-large] 超限可诊断

- **WHEN** 上下文序列化超过适配器上限
- **THEN** 适配器使用资源链接或返回 `context_too_large`，不静默截断历史

#### Scenario: [multi-agent-adapters/acp-command-deferred] 命令轮不播种

- **WHEN** 切换后第一条消息是命令，且 Daemon 判定需要延后移交
- **THEN** `session/prompt` 只有一个 text block（原始 `/name args`），不包含 `[Conversation transcript]`；下一普通 turn 才发送上下文

### Requirement: ACP 权限、取消与崩溃恢复

适配器 MUST 把 ACP `session/request_permission` 映射为带关联标识的权限请求，并把允许/拒绝结果回传。中断 MUST 发送 `session/cancel`（如支持）并清理 pending 权限；进程崩溃 MUST 结束当前 turn、回到 completed，并在下一轮按账本恢复或全量播种。

#### Scenario: [multi-agent-adapters/acp-permission] 权限往返

- **WHEN** ACP Agent 请求工具权限
- **THEN** 客户端收到权限请求；允许后 Agent 继续，拒绝后该工具不执行

#### Scenario: [multi-agent-adapters/acp-cancel] 中断清理

- **WHEN** 用户中断运行中的 CLI turn
- **THEN** 适配器发送 cancel、拒绝 pending 权限并清理进程树，turn 结束且会话 completed

#### Scenario: [multi-agent-adapters/acp-crash] 崩溃恢复

- **WHEN** ACP 子进程崩溃
- **THEN** 当前 turn 失败、会话回到 completed；下一轮按账本恢复或全量播种

### Requirement: ACP 官方模型目录发现

ACP 适配器 MUST 通过 `initialize` 与 `session/new` 读取各 CLI 广告的模型状态（`models.availableModels`/`currentModelId`，缺失时读取 model config option）；探测 MUST 清理产生的原生会话（CLI 支持 `session/close` 时）并关闭 peer，MUST NOT 发送 prompt。模型条目 MUST 归一为稳定 modelId；无具体模型时 MUST 回退 `default`，且字面 `default` MUST NOT 作为正常选择项。

#### Scenario: [multi-agent-adapters/model-catalog] 读取 ACP 模型目录

- **WHEN** ACP CLI 可用且在 `session/new` 中广告了模型
- **THEN** 返回具体 modelId 列表、以 `currentModelId` 为默认项，并报告是否支持原生模型切换

#### Scenario: [multi-agent-adapters/model-catalog-fallback] ACP 模型未广告或探测失败

- **WHEN** CLI 未广告模型、未安装或探测超时
- **THEN** 发现返回 unavailable/unsupported 与稳定原因，Daemon 回退静态快照；native 范围维持当前/默认模型

### Requirement: ACP 模式与模型应用

适配器 MUST 通过运行期探测确定每个 CLI 的模式、模型与 effort 能力，并据此裁剪 AgentDescriptor 声明。适配器 MUST 声明 `execModeSwitch = restart` 与 `modelSwitchTiming = restart`：运行中切换由 Daemon 取消当前 turn 并以新设置续跑，adapter MUST NOT 声称可在同一 prompt 内改变模式或模型。续跑 turn 的模式 MUST 在 `session/prompt` 前通过 `session/set_mode` 或 `session/set_config_option` 应用；模型 MUST 在 `session/new`/`session/resume` 后、`session/prompt` 前优先通过 `session/set_model` 应用，方法不可用时回退 `session/set_config_option`；effort MUST 通过 `session/set_config_option` 应用。无模式声明的 Agent MUST NOT 伪造模式。无法应用的非空模式 MUST 返回 `invalid_mode`；native 路由必需配置无法应用 MUST 返回 `model_unsupported`；gateway 固定 alias 或未声明 option MUST NOT 因此失败。

#### Scenario: [multi-agent-adapters/acp-mode] 应用模式

- **WHEN** 会话模式为 `plan` 且探测到 ACP 支持 plan 模式
- **THEN** 适配器在 prompt 前应用 plan 模式，本轮按该模式执行

#### Scenario: [multi-agent-adapters/acp-mode-invalid] 拒绝未声明模式

- **WHEN** 适配器收到探测后未声明的模式
- **THEN** 该轮以 `invalid_mode` 失败，不发送 prompt

#### Scenario: [multi-agent-adapters/acp-model] 应用模型与 effort

- **WHEN** Daemon 在 TurnSnapshot 中指定模型或 effort，且 ACP 会话声明对应模型状态或 config option
- **THEN** 适配器在 `session/new` 或 `session/resume` 后、prompt 前优先通过 `session/set_model` 应用模型，方法不可用时回退 `session/set_config_option`；effort 通过 config option 应用

#### Scenario: [multi-agent-adapters/acp-model-resume] resume 后重新应用模型

- **WHEN** Agent 在 `session/resume` 时恢复会话记录的旧模型或 effort
- **THEN** 适配器在本轮 prompt 前重新应用 TurnSnapshot 的模型与 effort，不沿用旧选择

#### Scenario: [multi-agent-adapters/acp-model-option-missing] 未声明 option 不阻断网关轮次

- **WHEN** gateway 路由下 Agent 未声明模型或 effort option，或 config option 方法不可用
- **THEN** 该轮继续使用固定 alias/网关快照执行，不因配置项缺失失败

#### Scenario: [multi-agent-adapters/acp-model-native-unsupported] native 必需配置无法应用

- **WHEN** native 路由下适配器声明了必需的模型配置项，但 Agent 未声明对应 option 或模型切换方法
- **THEN** 该轮以 `model_unsupported` 失败，不发送 prompt

#### Scenario: [multi-agent-adapters/acp-restart-switch] 续跑轮应用新模式与模型

- **WHEN** 会话在 ACP 运行中切换模式或模型，Daemon 取消旧 turn 并启动续跑 turn
- **THEN** 新 prompt 前通过 `session/set_mode`/`session/set_model`（或 config option 回退）应用新值，旧轮部分输出保留，adapter 不声称在同一 prompt 内切换

### Requirement: 五家 CLI 的 ACP 差异与工作目录稳定

五个适配器 MUST 各自声明实际探测到的 ACP 能力；Gemini 的 experimental ACP 与 loadSession 限制、Qwen/opencode/Kimi 的 resume/config 能力差异、DeepSeek Harness 的 resume/config option 与无模式能力 MUST 通过能力声明表达，MUST NOT 伪造。CLI 原生会话 MUST 与其 workspace/cwd 绑定；workspace 变化时适配器 MUST 报告不可恢复并重建会话。

#### Scenario: [multi-agent-adapters/acp-gemini] Gemini 限制

- **WHEN** Gemini 版本不支持 ACP resume/load
- **THEN** 适配器声明不可 resume，切换后每轮新建会话或按 Daemon 策略全量播种，不伪造恢复

#### Scenario: [multi-agent-adapters/acp-qwen] Qwen 能力

- **WHEN** Qwen ACP 声明 resume 与 config options
- **THEN** 适配器使用这些能力恢复会话并应用模式/模型

#### Scenario: [multi-agent-adapters/acp-opencode] opencode 能力

- **WHEN** opencode ACP 声明 session list/resume 与 config options
- **THEN** 适配器按声明恢复会话并应用模式/模型

#### Scenario: [multi-agent-adapters/acp-kimi] Kimi 能力

- **WHEN** Kimi ACP 声明 resume 与模式 config
- **THEN** 适配器按声明恢复会话并应用模式/模型

#### Scenario: [multi-agent-adapters/acp-deepseek] DeepSeek Harness 能力

- **WHEN** DeepSeek Harness ACP 声明 resume、model 与 `reasoning_effort` config options
- **THEN** 适配器使用 resume 恢复会话并应用模型/effort；不声明或发送任何模式，AgentInfo 的模式列表为空

#### Scenario: [multi-agent-adapters/acp-cwd-stable] 工作目录变化

- **WHEN** 会话 workspace 与原生会话记录的工作目录不一致
- **THEN** 适配器报告不可恢复，Daemon 重建原生会话并按全量播种

### Requirement: ACP 命令列表通知

ACP adapter MUST 解析 `session/update` 中的 `available_commands_update`，并在 `loading`、当前无 turn queue、以及 `session/new` 响应前后都 MUST 能捕获。通知 MUST 按会话缓存，MUST NOT 映射为 transcript 事件。解析 MUST 容忍字段差异：命令数组优先读 `availableCommands`，兼容 `commands`；参数提示兼容 `input.hint`、`argumentHint`、`inputHint`；缺失数组表示未知，空数组表示明确的空列表。无效项 MUST 被跳过。

#### Scenario: [multi-agent-adapters/acp-commands-update] 捕获通知

- **WHEN** ACP Agent 在 session/new 后或在 session/load 重放期间发送 `available_commands_update`
- **THEN** adapter 缓存该命令列表，客户端请求时返回 `ready`，transcript 不出现额外消息

### Requirement: ACP 首次 turn 前命令探测

当会话尚未产生 turn 且没有已知命令列表时，ACP adapter MAY 在不发送 `session/prompt` 的前提下启动 peer 并创建/复用 session，以等待 `available_commands_update`，默认等待 1.5 秒。探测 MUST NOT 在已有 turn 进行时启动；已有 peer 时 MUST NOT 因模型/spawnKey 变化重启。探测创建的 session MUST 被后续第一个真实 turn 直接复用，MUST NOT 再次调用 `session/resume`/`session/load` 或重复创建。探测失败 MUST 返回 `unavailable` 或 `error`，MUST NOT 退化为新建另一个 session。设置 `AGENTGO_COMMAND_PROBE=off` 时 MUST 不启动 peer。

#### Scenario: [multi-agent-adapters/acp-commands-before-turn] 首次探测

- **WHEN** 新建 ACP 会话后客户端输入 `/` 请求命令目录
- **THEN** adapter 只发送 `initialize` 与 `session/new`（或复用已有 session），不发送 `session/prompt`；后续首个真实 turn 复用该 session

#### Scenario: [multi-agent-adapters/acp-commands-timeout] 未推送命令

- **WHEN** ACP Agent 创建 session 后 1.5 秒内未发送 `available_commands_update`
- **THEN** 返回 `unavailable/commands_not_announced`，不伪造命令，聊天仍可用

### Requirement: Kimi CLI 的网关配置

Kimi CLI 在 `route=gateway` 时 MUST 在每会话隔离的 `$KIMI_CODE_HOME` 下写入 `config.toml`，声明网关 provider、网关模型 alias 与默认模型，使 ACP `auth.ensureReady()` 能在无用户 OAuth 登录的情况下解析到凭据。`config.toml` MUST 只引用令牌环境变量名，MUST NOT 写入令牌或用户凭据。配置目录 MUST 按会话/路由隔离，MUST NOT 覆盖用户全局 `~/.kimi-code` 配置。

#### Scenario: [multi-agent-adapters/kimi-gateway-config] 写入网关 provider 与模型

- **WHEN** Kimi 以 gateway 路由启动 turn 且隔离目录不存在配置
- **THEN** 适配器写入 `$KIMI_CODE_HOME/config.toml`，其中 `default_model` 指向网关 alias，`[providers.agentgo]` 使用 OpenAI 类型、网关 `/v1` Base URL 与 `api_key_env = "KIMI_API_KEY"`，`[models.<alias>]` 绑定 `agentgo` provider、网关模型 id 与正数 `max_context_size`
- **AND** 文件不包含网关令牌或上游 API key，文件权限不宽于 `0600`

#### Scenario: [multi-agent-adapters/kimi-gateway-env] 注入隔离环境

- **WHEN** Kimi gateway 子进程启动
- **THEN** `KIMI_CODE_HOME` 指向该会话的 gateway 目录，`KIMI_API_KEY` 承载短期网关令牌，`MOONSHOT_API_KEY` 不存在

### Requirement: 通用 CLI 官方 native 直连

Gemini CLI、opencode、Qwen Code、Kimi CLI 与 DeepSeek Harness 的内置官方供应商 MUST 使用 native 路由，MUST NOT 经由内嵌网关；只有用户已添加供应商走 gateway。native 路由 MUST 清理继承环境中的端点覆盖变量（如 `GOOGLE_GEMINI_BASE_URL`、`OPENAI_BASE_URL`、`OPENAI_API_BASE`、`KIMI_BASE_URL`、`KIMI_CODE_BASE_URL`、`DEEPSEEK_BASE_URL`、`DSH_BASE_URL`、`OPENCODE_CONFIG_CONTENT` 等），MUST 使用各 CLI 自身的登录/配置。用户 CLI 配置文件中的中转端点不在本次自动改写范围，文档 MUST 说明该限制。

#### Scenario: [multi-agent-adapters/native-direct-endpoint] native 子进程无端点覆盖

- **WHEN** 以 native 路由启动 Gemini/Qwen/Kimi/DeepSeek/opencode，且父环境存在对应端点覆盖变量
- **THEN** 子进程环境中这些变量不存在，CLI 使用自身官方登录与默认端点

### Requirement: 通用 CLI native 模型范围

有自有官方厂商的通用 CLI（Gemini/Qwen/Kimi/DeepSeek）的内置官方模型范围 MUST 来自其 ACP 会话广告的模型；支持原生模型切换的 CLI MUST 开放全部广告模型，不支持切换的 CLI MUST 只开放当前/默认模型。opencode 无自有厂商，沿用静态 OpenAI 默认，不参与目录发现。其余内置模型 MUST 返回 `agent_no_model_switch`，MUST NOT 在 native 会话中静默忽略模型选择。

#### Scenario: [multi-agent-adapters/native-model-scope] 仅默认模型可用

- **WHEN** 用户在这些 Agent 下查看内置官方模型，且 ACP 会话广告了模型
- **THEN** 可切换时为全部广告模型 native available；不可切换时仅当前/默认模型 available，其余 unavailable 且 reason 为 `agent_no_model_switch`

### Requirement: ACP CLI 模式声明使用原生词表

ACP CLI 适配器 MUST 只声明对应 CLI ACP `session/set_mode` 实际接受的 mode id，MUST NOT 混入其它 Agent SDK、权限档或内部命名；首个声明 MUST 是该 Agent 的默认模式。opencode MUST 声明 `build`、`plan`；Qwen MUST 声明 `default`、`plan`、`auto-edit`、`auto`（`default` 为首项），MUST NOT 声明 `acceptEdits`；Kimi MUST 声明 `default`、`plan`、`auto`。危险模式 `yolo` MUST NOT 出现在任何 Agent 的声明中。Gemini experimental ACP 未实现 `session/set_mode`，其适配器 MUST NOT 声明任何模式，客户端 MUST 显示无模式空态。DeepSeek Harness MUST 继续保持无模式声明。

#### Scenario: [multi-agent-adapters/acp-mode-vocab] 原生词表一致

- **WHEN** 任一 ACP CLI 适配器暴露 AgentDescriptor
- **THEN** 模式 id 列表等于本要求列出的该 CLI 原生词表，首项为默认模式，列表内 id 唯一且不含其它 CLI 的命名

#### Scenario: [multi-agent-adapters/acp-gemini-no-modes] Gemini 不伪造模式

- **WHEN** Gemini 适配器被描述，或 Daemon 为 Gemini 会话启动 turn
- **THEN** descriptor 不含 modes，客户端显示无模式空态；Daemon 不解析出模式，适配器不发送 `session/set_mode`

#### Scenario: [multi-agent-adapters/acp-qwen-mode-native] Qwen 应用原生模式

- **WHEN** 会话模式为 Qwen 原生声明中的 `auto-edit` 且 Qwen ACP 声明该模式
- **THEN** 适配器在 `session/prompt` 前通过 `session/set_mode` 应用 `auto-edit`，本轮正常完成
- **AND** 传入未声明的 `acceptEdits` 时该轮以 `invalid_mode` 失败且不发送 `session/prompt`

### Requirement: ACP 命令目录刷新

ACP adapter MUST 在 `refresh=true` 且会话不是探测创建时重放已有 native session（`session/resume` 或 `session/load`），等待新的 `available_commands_update`；超时后 MUST 返回旧缓存或 `unavailable/commands_not_announced`，MUST NOT 直接返回旧缓存并宣称已刷新。探测创建的 session 已存在于 peer 中，refresh MUST NOT 重放 resume/load。`cachedOnly` 或 turn 进行中 MUST 只读缓存。

#### Scenario: [multi-agent-adapters/acp-commands-refresh] 刷新等待新目录

- **WHEN** 客户端带 `refresh=true` 请求恢复会话的命令目录且会话已完成
- **THEN** adapter 重放 attach 并等待新的命令通知；未收到时返回旧缓存或 `commands_not_announced`

#### Scenario: [multi-agent-adapters/acp-commands-refresh-owned] 探测会话不重放

- **WHEN** 命令目录由探测创建（peer 已持有该 session）且客户端请求刷新
- **THEN** adapter 直接返回缓存，不发送 `session/resume` 或 `session/load`

### Requirement: ACP 恢复会话的命令探测

当 adapter 已知 native session 但当前 peer 尚未 attach 时，探测 MUST 先 attach 该 session，再等待命令通知。attach 成功不保证 Agent 广播命令；未广播时 MUST 返回 `unavailable/commands_not_announced` 或旧缓存。

#### Scenario: [multi-agent-adapters/acp-commands-resumed-attach] 恢复会话先 attach

- **WHEN** worker 为已有 native session 的恢复会话探测命令且 peer 尚未 attach
- **THEN** adapter 先发送 `session/resume` 或 `session/load`，再捕获 `available_commands_update`

### Requirement: ACP 网关会话的命令目录

`route=gateway` 时 ACP adapter MUST 优先返回真实 turn 缓存；无缓存时 MUST 返回 `unavailable/probe_requires_turn`，MUST NOT 启动 peer 或创建 session。

#### Scenario: [multi-agent-adapters/acp-commands-gateway] 网关不主动探测

- **WHEN** ACP 会话以 `route=gateway` 请求且没有真实 turn 缓存
- **THEN** adapter 返回 `unavailable/probe_requires_turn`，不启动 peer 或创建 session

### Requirement: ACP 命令轮的 in-band 边界与恢复

ACP 没有旁路历史注入 API，适配器 MUST NOT 在命令 prompt 前附加上下文文本。若同时收到 `command` 与 `context`，适配器 MUST 以 `context_handoff_failed` 失败且 MUST NOT 发送 prompt。命令轮的原生会话 attach 失败时，适配器 MAY 新建会话执行命令；Daemon 账本 MUST 在 native session id 变化时把 coverage 重置为 0。

#### Scenario: [multi-agent-adapters/acp-command-no-inband-context] 禁止 in-band 上下文

- **WHEN** 适配器收到 `command = true` 且 `context` 非空
- **THEN** 该轮以 `context_handoff_failed` 失败，不发送任何 `session/prompt`

#### Scenario: [multi-agent-adapters/acp-command-resume-fallback] 命令轮恢复失败新建会话

- **WHEN** 命令轮需要 resume 的原生会话，但 `session/resume`/`session/load` 失败
- **THEN** 适配器新建会话并执行命令；Daemon 收到新的 native session id 后把该账本 coverage 重置为 0，下一普通 turn 全量补交

### Requirement: ACP 重置命令声明

ACP 适配器 MUST 按 CLI 定义声明在该 ACP 模式下确实本地拦截、且会丢弃会话上下文的裸命令。未核实的 CLI MUST NOT 声明，以免 Daemon 误推进账本导致历史丢失。

#### Scenario: [multi-agent-adapters/acp-command-reset] 重置命令按 CLI 声明

- **WHEN** Qwen 会话切换后第一条消息是 `/clear`
- **THEN** 适配器按 `resetCommands` 声明收到无 context 的 `/clear` 并执行；Gemini 等未声明该命令的 Agent 仍走延后移交

### Requirement: DeepSeek Harness 网关配置

DeepSeek Harness 在 gateway 路由下 MUST 使用按会话隔离的 `$DSH_HOME`，并在首次启动前写入 `$DSH_HOME/profiles/acp/cordis.patch.yml`：固定 `agentgo` OpenAI Chat provider、网关 Base URL、短期令牌的环境变量引用与单一模型 alias。MUST NOT 把网关令牌写入磁盘，MUST NOT 继承 DeepSeek/OpenAI/Anthropic 上游凭据。

#### Scenario: [multi-agent-adapters/deepseek-gateway-profile] 写入网关 profile

- **WHEN** DeepSeek Harness 以 gateway 路由启动 turn
- **THEN** 隔离目录内存在 `profiles/acp/cordis.patch.yml`，声明 `agentgo` provider、`/v1` Base URL、模型 alias 与令牌环境变量名，文件不包含令牌明文

#### Scenario: [multi-agent-adapters/deepseek-gateway-env] 注入隔离环境

- **WHEN** DeepSeek Harness gateway 子进程启动
- **THEN** `DSH_HOME` 指向该会话的 gateway 目录，短期网关令牌通过环境变量注入，DeepSeek/OpenAI/Anthropic 上游凭据变量不存在

### Requirement: ACP 回合后计划审批

声明 plan 的 ACP 适配器 MUST 在 plan turn 中捕获最终 assistant 文本，并在完成前发出 `plan_proposed`；plan turn 完成后 MUST 声明 `planApproval.placement = post_turn`，选项为 implement（切到首个非 plan 模式并启动实现轮）与 stay（保持 plan）。实现轮 MUST 在 `session/prompt` 前应用目标模式，使用 synthetic input，MUST NOT 写入重复用户行。ACP MUST NOT 支持 fresh context：收到 `freshNativeContext = true` MUST 返回 `fresh_context_unsupported`，MUST NOT 创建新会话或静默复用旧会话。

#### Scenario: [multi-agent-adapters/acp-plan-proposed] 捕获计划正文

- **WHEN** ACP 的 plan turn 以非空最终文本完成
- **THEN** adapter 发出 `plan_proposed`，正文等于最终 assistant 文本，来源标记为 final text

#### Scenario: [multi-agent-adapters/acp-plan-implement] 切模式实现

- **WHEN** 用户选择 implement
- **THEN** 系统把 desired 模式切到首个非 plan 模式，在 prompt 前应用该模式并启动实现轮

#### Scenario: [multi-agent-adapters/acp-plan-stay] 留在 plan

- **WHEN** 用户选择 stay
- **THEN** 系统不启动实现轮，desired 模式保持 plan

#### Scenario: [multi-agent-adapters/acp-plan-fresh-unsupported] 拒绝 fresh context

- **WHEN** ACP 实现轮收到 `freshNativeContext = true`
- **THEN** 该轮以 `fresh_context_unsupported` 失败，不创建新会话，不静默复用旧上下文

### Requirement: ACP CLI 压缩观察

通用 CLI 适配器（Qwen Code、Kimi CLI、opencode、DeepSeek Harness、Gemini CLI）MUST 在每个 turn（普通轮与命令轮）观察对应 CLI 自身持久化的会话存储中新增的压缩记录，并把手动压缩命令与 CLI 自动压缩统一处理：Qwen Code 读取 `<QWEN_HOME>/projects/*/chats/*.jsonl` 的 `system/chat_compression` 记录，Kimi CLI 读取 `<KIMI_CODE_HOME>` 会话持久事件日志的 `context.apply_compaction` 记录，opencode 以只读方式读取 `<XDG_DATA_HOME>/opencode/opencode.db` 的压缩消息及其文本 part（无数据库时回退旧 JSON storage），DeepSeek Harness 读取 `<DSH_HOME>` 的 `session.*.jsonl.zstd` 中 `compaction/summary` 事件，Gemini CLI 读取 `$GEMINI_CLI_HOME/.gemini/tmp/<project>/chats/session-*`（未设置 `GEMINI_CLI_HOME` 时为 `~/.gemini/tmp/<project>/chats/session-*`）中新增的摘要 user 消息（含 `<state_snapshot>`）。发现新压缩记录时适配器 MUST 立即在当前事件流位置发出 `context_compaction` 事件，`summary` 取该记录可识别的摘要文本，记录存在但摘要不可识别时 MUST 仍发出不带摘要的事件；每个新记录 MUST 只上报一次，终端事件前 MUST 完成最终检查。观察逻辑 MUST 复用会话的隔离目录约定，MUST NOT 依赖斜杠命令名称或输出文本。对声明为异步压缩的命令（Kimi `/compact`），适配器 MUST 在发送 `completed` 前有界轮询等待压缩记录落盘；用户中断或关闭 MUST 立即停止等待且不写标记，超过有界超时 MUST 按未检测到处理并正常完成。存储缺失、不可读、表结构不符或无新记录时 MUST NOT 发出压缩事件，所有观察异常 MUST 被隔离，MUST NOT 导致 turn 失败或产生额外输出；压缩事件 MUST NOT 生成客户端可见 transcript item。

#### Scenario: [multi-agent-adapters/acp-auto-compact-detected] 自动压缩被检测并按流位置上报

- **WHEN** Qwen Code 在一次 turn 中途自动压缩并向 chat JSONL 追加 `system/chat_compression` 记录，随后继续输出
- **THEN** 适配器在压缩前输出之后、压缩后输出之前发出携带摘要的 `context_compaction` 事件

#### Scenario: [multi-agent-adapters/acp-compact-command] 同步压缩命令在完成前上报

- **WHEN** 用户在 Qwen Code 发送 `/compress`，CLI 在 prompt 结束前写入压缩记录
- **THEN** 适配器发出携带摘要的 `context_compaction` 事件，随后才发出 `completed`

#### Scenario: [multi-agent-adapters/acp-compact-async-settle] 异步压缩命令等待记录落盘

- **WHEN** 用户在 Kimi CLI 发送 `/compact`，prompt 已返回而后台稍后写入 `context.apply_compaction` 记录
- **THEN** 适配器保持 turn 打开并在记录落盘后发出 `context_compaction` 再发出 `completed`；若期间被中断则在有界时间内停止等待且不发标记，若超过配置超时则不发标记并正常完成

#### Scenario: [multi-agent-adapters/acp-compact-store-unreadable] 存储不可读或无记录不影响 turn

- **WHEN** CLI 会话存储缺失、不可读、格式不识别或没有新的压缩记录
- **THEN** 适配器不发出 `context_compaction` 事件，turn 正常完成且输出不受影响
