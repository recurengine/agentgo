# provider-usage Specification

## Purpose

定义模型供应商与 Agent 官方订阅的账户余额/额度余量查询、归一化、缓存与刷新、用量查询配置、凭据与令牌安全，以及桌面端的余量展示语义。

## Requirements

### Requirement: 已添加供应商余量查询

Daemon MUST 为已添加供应商提供账户余额或套餐额度查询，返回归一化金额与额度窗口；首版 MUST 覆盖：

- 余额：DeepSeek、StepFun、SiliconFlow（国内/国际）、OpenRouter、Novita AI、Xiaomi MiMo、智谱 GLM（无 Coding Plan 时回落）、Moonshot；
- 套餐额度：Kimi For Coding、智谱 GLM 个人/团队、MiniMax（国内/国际）、ZenMux、OpenCode Go、Command Code、Ollama Cloud、Xiaomi MiMo Token Plan、火山方舟 Agent/Coding Plan。

查询 MUST 使用供应商已保存的凭据；额外凭据（如需签名或组织标识）由用量查询配置提供。无法识别查询方式的供应商 MUST 返回 `unsupported` 且 MUST NOT 发起上游请求。上游拒绝、超时、响应畸形时 MUST 返回稳定原因码，MUST NOT 伪造余额或额度。

#### Scenario: [provider-usage/balance-providers] 余额供应商

- **WHEN** 用户查询一个可识别为余额供应商的已添加供应商
- **THEN** 返回按币种归一化的余额（含总额、赠金/充值等可得字段），并在桌面端展示对应金额

#### Scenario: [provider-usage/coding-plan-providers] 套餐额度供应商

- **WHEN** 用户查询一个可识别为套餐供应商的已添加供应商
- **THEN** 返回 5 小时/周/月等可用额度窗口，包含已用百分比、状态与重置时间；缺失窗口不得伪造

#### Scenario: [provider-usage/volcengine-signature] 火山方舟签名与凭据

- **WHEN** 用户为火山方舟供应商配置 AccessKey ID 与 Secret 并查询
- **THEN** Daemon 使用 AK/SK 签名调用官方 OpenAPI；缺少任一凭据时返回稳定不可用原因且不发起签名请求

#### Scenario: [provider-usage/unsupported] 未识别的供应商

- **WHEN** 已添加供应商的端点与预设均无法匹配任何余量适配器
- **THEN** 返回 `unsupported`，不向上游发起余量请求，桌面端不显示余量块与列表摘要

### Requirement: Agent 官方订阅额度查询

Daemon MUST 为已安装且受支持的 Agent CLI 提供官方订阅额度查询；首版 MUST 支持 Claude Code、Codex（ChatGPT 登录）与 Gemini CLI。官方订阅条目 MUST 只反映本机 CLI 的登录态与 OAuth 凭据，MUST NOT 创建或修改供应商、模型或路由。

Daemon MUST 只读本机 CLI 凭据（文件优先，macOS Keychain 回退），MUST NOT 写回凭据文件、MUST NOT 刷新 access token、MUST NOT 返回 token 或凭据内容。未登录、非订阅登录、凭据过期时 MUST 返回稳定状态与可读原因；未安装的 Agent MUST NOT 出现在官方订阅列表。

#### Scenario: [provider-usage/official-subscriptions] 官方订阅额度

- **WHEN** 本机已安装并登录 Claude Code、Codex 或 Gemini CLI
- **THEN** 官方订阅分组显示对应条目，并展示可得的订阅额度窗口、计划名与重置时间

#### Scenario: [provider-usage/credential-states] 凭据状态

- **WHEN** 官方订阅 Agent 未登录、使用 API Key 而非订阅登录、或凭据已过期
- **THEN** 返回未登录/非订阅登录/凭据过期状态与可读原因，不发起或安全失败于额度请求；token 不出现在响应中

### Requirement: 用量查询配置

已添加供应商 MUST 支持用量查询配置：启用/停用、手动指定适配器、可选 Base URL 覆盖、智谱团队版组织 ID 与项目 ID，以及火山方舟 AccessKey ID/Secret。未配置时 MUST 自动识别并启用。配置 MUST 在下一次查询生效；额外凭据 MUST 存入 Daemon 凭据 vault，查询接口 MUST 只返回“是否已配置”而 MUST NOT 返回明文。

配置 MUST 校验：适配器必须已知；Base URL 必须为 http(s)；智谱团队版必须同时提供组织与项目 ID；火山 AK/SK 必须成对提供（留空表示沿用，显式清除才删除）。

#### Scenario: [provider-usage/usage-config] 配置覆盖与密钥保护

- **WHEN** 用户为供应商选择手动适配器并提交额外凭据
- **THEN** 配置保存成功，额外凭据进入 vault，后续查询使用该配置；查询响应只表明已配置，不包含明文

#### Scenario: [provider-usage/config-persistence] 配置持久化与清理

- **WHEN** Daemon 重启，或用户删除该供应商
- **THEN** 重启后配置仍生效；删除供应商时配置与额外凭据引用一并清理

### Requirement: 余量缓存与刷新

Daemon MUST 缓存余量结果约 60 秒并按目标去重并发查询；显式刷新 MUST 绕过缓存。供应商配置、端点、Key 或用量查询配置变化后，旧缓存 MUST NOT 继续作为当前结果。刷新失败时，若存在最近一次成功结果（10 分钟内），Daemon MUST 返回该结果并标记为过期（stale）与失败原因；否则 MUST 返回不可用状态与稳定原因。

#### Scenario: [provider-usage/cache-refresh] 缓存与强制刷新

- **WHEN** 用户在缓存有效期内重复查询，或触发手动刷新
- **THEN** 前者复用缓存、后者重新请求上游；同一目标的并发查询只发起一次上游请求

#### Scenario: [provider-usage/last-good] 失败保留上次成功值

- **WHEN** 一次刷新因网络或鉴权失败，且此前有成功结果
- **THEN** 返回上次成功结果并标记 stale 与失败原因，桌面端显示“上次结果”提示

### Requirement: 凭据与查询安全

余量查询 MUST 只使用 Daemon vault 中的供应商凭据与用量查询额外凭据；MUST NOT 将 API Key、OAuth token、Authorization 头或上游响应体写入 RPC 响应、日志或错误信息。用户可配置的 Base URL MUST 经过 SSRF 校验：仅允许 http(s)，拒绝 loopback、链路本地与云元数据地址（测试环境可按显式开关放行 loopback）。上游请求 MUST 设置超时并拒绝重定向。

#### Scenario: [provider-usage/security] 密钥与 SSRF 防护

- **WHEN** 用户把用量查询 Base URL 指向 loopback/元数据地址，或上游返回错误体
- **THEN** 查询被拒绝或安全失败，RPC 响应与错误中不出现 Key、token 或上游响应体

### Requirement: 桌面端余量展示与刷新

桌面端 MUST 在已添加供应商详情展示「余额与额度」块，并在列表项展示紧凑余量摘要；无可用余量时 MUST NOT 显示伪造内容。金额 MUST 显示币种；额度 MUST 显示剩余百分比、重置时间与已用完/限流状态；失败时 MUST 显示可读原因与上次结果提示（如有）。官方订阅项 MUST 渲染只读详情，不提供编辑/删除。

进入供应商页 MUST 查询一次；页面可见时 MUST 每 60 秒刷新列表余量；页面隐藏时 MUST 暂停；回到可见时 MUST 立即刷新。详情列表 MUST 支持单项手动刷新。旧请求的晚到响应 MUST NOT 覆盖新结果。

#### Scenario: [provider-usage/auto-refresh] 60 秒可见刷新

- **WHEN** 用户停留在供应商页且页面可见
- **THEN** 进入时查询一次，之后每 60 秒刷新；切到后台暂停，回到前台立即刷新

#### Scenario: [provider-usage/list-summary] 列表余量摘要

- **WHEN** 列表项已有余量结果
- **THEN** 余额显示主币种金额，额度显示剩余百分比摘要；不可用显示短原因，unsupported 不显示余量

#### Scenario: [provider-usage/detail-display] 详情余量块

- **WHEN** 用户打开有可用余量的供应商详情
- **THEN** 展示金额、额度窗口、剩余百分比、重置时间、已用完/限流状态与更新时间，并提供刷新入口

### Requirement: 移动端余量展示与刷新

移动端 MUST 在已添加供应商列表项名称下展示 Daemon 返回的余量摘要：有金额时展示主币种金额，有额度窗口时展示剩余百分比摘要；查询失败时展示可读短原因；`unsupported` 的供应商 MUST NOT 展示余量摘要。移动端 MUST NOT 伪造余额、额度或查询状态。

移动端 MUST 在官方订阅列表项名称下展示 Daemon 返回的官方订阅余量摘要：有金额时展示主币种金额，有额度窗口时展示剩余百分比摘要，不可用时展示可读短原因；`unsupported` 或尚无结果时 MUST NOT 展示余量摘要并 MUST 回退展示既有计划名或登录状态；余量结果 `stale` 时 MUST 追加「上次」标记。官方订阅条目 MUST 保持只读、不可点击、不进入详情。移动端 MUST NOT 伪造官方订阅余量或查询状态。

移动端供应商详情 MUST 展示「余额与额度」块：金额与币种、赠金/充值/已用（可得时）、额度窗口与剩余百分比、重置时间、已用完/已达上限状态、stale 提示与更新时间；`unsupported` 时 MUST NOT 展示该块。

进入供应商列表 MUST 查询一次已添加供应商与官方订阅余量；列表 MUST 支持下拉刷新，详情 MUST 支持手动刷新；显式刷新 MUST 绕过 Daemon 缓存。余量请求失败 MUST NOT 阻塞或清空供应商列表/详情的主体数据，MUST 保留已展示的余量结果直到有新的成功结果。

#### Scenario: [provider-usage/mobile-list-summary] 移动端列表余量摘要

- **WHEN** 手机供应商列表中的已添加供应商已有余量结果
- **THEN** 名称下展示余额金额或额度剩余百分比摘要；不可用展示短原因；unsupported 不展示摘要

#### Scenario: [provider-usage/mobile-official-list-summary] 移动端官方订阅列表余量摘要

- **WHEN** 手机供应商列表中的官方订阅 Agent 已有余量结果
- **THEN** 名称下展示余额金额、额度剩余百分比摘要或短原因；stale 结果追加「上次」标记；无结果时回退计划名或登录状态；条目仍为只读且不展示 unsupported 摘要

#### Scenario: [provider-usage/mobile-detail-display] 移动端详情余量块

- **WHEN** 用户打开有可用余量的供应商详情
- **THEN** 展示金额、额度窗口、剩余百分比、重置时间、已用完/已达上限状态、stale 提示（如有）与更新时间，并提供刷新入口

#### Scenario: [provider-usage/mobile-refresh] 移动端余量刷新

- **WHEN** 用户进入供应商页、下拉供应商列表或在详情点击刷新
- **THEN** 进入时查询一次已添加供应商与官方订阅余量；下拉与手动刷新绕过 Daemon 缓存重新查询；刷新失败保留已有展示并显示可读原因

### Requirement: 声明式用量规则执行与识别

Daemon MUST 加载目录下发的声明式用量规则并用于已添加供应商的余量查询。识别顺序 MUST 为：先匹配声明了 `presetIds` 的规则（预设/套餐优先），未命中再匹配 `hostPatterns`/`pathPrefixes` 规则，仍未命中再使用原生适配器；复杂适配器 MUST 保留原生实现。规则执行 MUST 复用现有 60 秒缓存、10 分钟 stale、并发去重、超时与 SSRF 防护；规则请求目标 MUST 限定在供应商端点（或用量查询配置覆盖 Base URL）的 origin，跨 origin 的规则 MUST 被拒绝且 MUST NOT 发送凭据。规则按 `schemaVersion` 解析，未知版本或非法规则 MUST 被忽略；无可用规则且无原生适配器时 MUST 返回 `unsupported` 且 MUST NOT 报错或请求上游。Daemon MUST 通过既有 cloud gateway 拉取目录规则并缓存，服务端不可达时 MUST 回退到上次缓存与内置规则。

#### Scenario: [provider-usage/recipe-simple-balance] 简单余额规则

- **WHEN** 查询 DeepSeek、StepFun、SiliconFlow、OpenRouter、Novita、Xiaomi MiMo 或 Moonshot 供应商余额
- **THEN** 规则执行器按目录规则请求对应接口并提取归一化金额，结果与原生实现一致（含币种、零余额过滤、比例换算与已用字段）

#### Scenario: [provider-usage/recipe-simple-plans] 简单套餐规则

- **WHEN** 查询 Kimi For Coding、Ollama Cloud 或 Xiaomi MiMo Token Plan 供应商
- **THEN** 规则执行器提取剩余/已用百分比、重置时间与限流状态；缺少必需字段时返回 `malformed_response` 或规则声明的稳定原因

#### Scenario: [provider-usage/recipe-detect] 预设优先于 host/path

- **WHEN** 同一供应商既匹配预设规则又匹配 host/path 规则
- **THEN** 优先使用预设/套餐规则；仅 host/path 匹配时使用 host/path 规则；均不匹配时回退原生适配器

#### Scenario: [provider-usage/recipe-origin-restricted] 规则不得跨 origin 发送凭据

- **WHEN** 目录规则构造的请求 URL 指向供应商端点之外的 origin
- **THEN** 执行器拒绝该请求、返回稳定不可用原因且不向上游发送请求与凭据

#### Scenario: [provider-usage/recipe-unknown-version] 未知版本规则被忽略

- **WHEN** 目录中存在 `schemaVersion` 不受支持的用量规则，且供应商只能匹配该规则
- **THEN** Daemon 忽略该规则并返回 `unsupported`，不报错且不请求上游

#### Scenario: [provider-usage/recipe-catalog-fallback] 规则目录缓存与兜底

- **WHEN** 服务端规则目录首次拉取成功，之后服务端不可达或返回空/无效规则
- **THEN** Daemon 使用上次成功缓存或内置规则继续查询；规则目录请求遵守目录版本与缓存，不阻塞或破坏已有查询

#### Scenario: [provider-usage/recipe-cache] 规则查询遵守缓存与去重

- **WHEN** 使用规则查询的供应商在 60 秒内重复查询、并发查询或手动刷新
- **THEN** 分别复用缓存、只发出一次上游请求或绕过缓存；失败时按 10 分钟窗口保留 stale 结果

#### Scenario: [provider-usage/recipe-complex-native] 复杂适配器保留原生实现

- **WHEN** 查询火山方舟签名、智谱计划/团队版、ZenMux、OpenCode Go、Command Code 或 MiniMax 套餐
- **THEN** 仍由原生适配器处理，行为与既有规格一致

### Requirement: MiMo 预设用量规则匹配

Xiaomi MiMo 按量与 Token Plan 预设在已添加后 MUST 分别匹配内置余额与 Token Plan 声明式规则；识别 MUST 同时支持预设优先与主机名回退，Token Plan 规则 MUST 覆盖中国大陆、新加坡与欧洲集群主机。

#### Scenario: [provider-usage/mimo-recipe-detection] MiMo 按量与 Token Plan 规则识别

- **WHEN** 已添加供应商来源预设为 `mimo` 或 `mimo-token-plan`，或端点主机为 MiMo 官方域名
- **THEN** 分别识别为 `mimo-balance` 与 `mimo-token-plan` 规则，三个 Token Plan 集群主机均得到识别

### Requirement: Ollama Cloud 预设用量规则匹配

`ollama-cloud` 用量规则 MUST 支持以 `presetIds: ["ollama-cloud"]` 优先匹配，并保留 `ollama.com` 主机回退；由 Ollama Cloud 预设创建的供应商查询额度时 MUST 命中该声明式规则。

#### Scenario: [provider-usage/ollama-cloud-recipe-detection] Ollama Cloud 预设与主机规则识别

- **WHEN** 供应商预设 ID 为 `ollama-cloud` 或 Base URL 主机为 `ollama.com`
- **THEN** 用量规则识别结果为 `ollama-cloud`，其他主机不误匹配

### Requirement: 用户自定义用量模板

已添加供应商的用量查询配置 MUST 支持选择内置模板（通用余额、NewAPI、Sub2API、自定义声明式规则骨架）并保存自定义声明式规则 JSON；规则 MUST 复用版本化规则 schema（`schemaVersion=1`，包含 `label`、`request`、可选 `checks` 与 `extract`，不需要 `recipeId`/`match`），MUST NOT 接受任意脚本或绝对 URL。自定义规则 MUST 在保存时校验：非法 JSON、非法路径/鉴权/静态请求头、非法表达式或超限 MUST 返回 `invalid_argument` 且已有配置保持不变。模板与规则保存到 Daemon 设置，MUST NOT 包含或返回明文凭据；配置查询 MUST 返回可选模板列表、当前模板与规则 JSON。自定义规则优先于自动识别，手动适配器优先于自定义规则；规则查询 MUST 复用现有缓存、stale、并发去重、超时与 SSRF 防护，请求目标 MUST 限定在供应商端点（或覆盖 Base URL）的 origin。

#### Scenario: [provider-usage/custom-template-save] 保存模板与自定义规则

- **WHEN** 用户选择 NewAPI 模板（或编辑自定义规则 JSON）并保存用量查询配置
- **THEN** 配置查询返回所选模板、规则 JSON 与可选模板列表，后续查询按该规则执行；清空模板后恢复自动识别

#### Scenario: [provider-usage/custom-template-execute] 自定义规则查询余额

- **WHEN** 供应商配置了合法的自定义余额规则且没有手动适配器
- **THEN** 查询使用自定义规则请求对应接口并返回归一化金额，结果遵守缓存与 stale 语义；手动选择适配器时以手动适配器为准

#### Scenario: [provider-usage/custom-template-invalid] 非法自定义规则被拒绝

- **WHEN** 用户保存无法解析的 JSON、绝对 URL 请求、保留静态请求头或非法提取表达式
- **THEN** Daemon 返回 `invalid_argument`，不保存新配置且旧配置保持生效

#### Scenario: [provider-usage/custom-template-origin] 自定义规则不得跨 origin

- **WHEN** 自定义规则构造的请求 URL 指向供应商端点之外的 origin
- **THEN** 执行器拒绝该请求、返回稳定不可用原因且不发送请求与凭据
