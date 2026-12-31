# provider-catalogs Specification

## Purpose

定义服务端下发的只读供应商预设目录、用户已添加供应商列表，以及原生与已添加模型在统一模型选择器中的真实可用性与路由呈现。

## Requirements

### Requirement: 服务端供应商预设目录

服务端 MUST 提供带版本号的只读供应商预设目录，覆盖模型厂商与主流 token 中转站。每个预设 MUST 声明类别、默认模型、至少一个地区，以及该地区下各协议（Anthropic Messages / OpenAI Chat / OpenAI Responses / Gemini generateContent）的 Base URL 与鉴权方式。客户端 MUST 优先使用服务端目录并允许缓存；服务端不可达或返回无效目录时 MUST 回退到内置目录，且 MUST NOT 阻塞添加供应商。

#### Scenario: [provider-catalogs/presets-served-by-server] 服务端下发预设

- **WHEN** 桌面端打开「添加模型」并成功读取服务端目录
- **THEN** 预设列表包含厂商与中转站、类别、地区与各协议 Base URL，并可据此创建供应商

#### Scenario: [provider-catalogs/bundled-fallback] 服务端不可达时使用内置目录

- **WHEN** 服务端不可达或返回空/无效目录，且本地有缓存或内置目录
- **THEN** 添加流程仍展示可用的预设目录并允许创建供应商

### Requirement: 预设端点鉴权与请求定制字段

供应商预设端点 MUST 支持声明 `authStyle`（含 `header` / `none`）、`authHeader`、`headers`、`query`、`extraBody` 与 `allowLoopback`。服务端目录 MUST 通过 `GetProviderPresets` 透传这些字段；桌面端 MUST 解析并在创建供应商时写入记录。字段非法时目录 MUST 视为无效并回退缓存或内置目录。

#### Scenario: [provider-catalogs/preset-endpoint-customization] 预设端点请求定制字段下发与回填

- **WHEN** 服务端预设包含 `authStyle=header`、`authHeader=api-key`、`query` 与 `extraBody`
- **THEN** 桌面端解析该预设，创建供应商时端点记录这些字段

#### Scenario: [provider-catalogs/preset-endpoint-invalid] 预设端点字段校验

- **WHEN** 预设端点声明 `authStyle=header` 但缺少 `authHeader`，或 `extraBody` 覆盖 `model` 字段
- **THEN** 预设目录校验失败并拒绝该目录

### Requirement: 目录内声明式用量查询规则

服务端供应商预设目录 MUST 支持可选的 `usageRecipes` 列表，并与预设共用同一目录版本号与 `GetProviderPresets` 下发通道（不新增 RPC）。每条规则 MUST 声明 `recipeId`、`schemaVersion=1`、`label`、匹配条件（`presetIds` / `hostPatterns` / `pathPrefixes` 至少一项）、相对路径请求定义与提取规则。规则定义 MUST 在目录校验时验证：非法匹配条件、非相对路径、非法鉴权方式、保留/敏感静态请求头、非法提取表达式、超限数量 MUST 使目录无效；未知 `schemaVersion` 的规则 MUST 被忽略而不使目录无效。目录 MUST 提供内置规则作为兜底；服务端不可达或返回无效目录时客户端 MUST 回退到缓存或内置目录。

#### Scenario: [provider-catalogs/usage-recipes-served] 服务端下发用量规则

- **WHEN** 服务端目录包含一个声明了 `presetIds` 匹配与余额提取的用量规则
- **THEN** `GetProviderPresets` 响应包含该规则的 `recipe_id`、`schema_version`、`label` 与完整定义，目录版本覆盖规则内容

#### Scenario: [provider-catalogs/usage-recipes-fallback] 目录不可用时内置规则兜底

- **WHEN** 服务端不可达或返回无效目录
- **THEN** 客户端回退到缓存或内置预设目录，并仍可取得内置用量规则

#### Scenario: [provider-catalogs/usage-recipe-invalid] 非法用量规则校验

- **WHEN** 目录中某条规则声明绝对 URL 请求、保留的 `authorization` 静态请求头或空的匹配条件
- **THEN** 目录校验失败并拒绝该目录

### Requirement: 模型供应商列表与分组

模型供应商页列表 MUST 分为「Agent 官方订阅」与「已添加供应商」两组。

- 「Agent 官方订阅」MUST 只包含本机已安装且支持官方订阅额度查询的 Agent（Claude Code / Codex / Gemini CLI）；这些条目 MUST NOT 创建供应商或模型，MUST NOT 改变模型选择器、可用性或路由。官方订阅条目 MUST 展示登录状态与余量摘要（可得时），即使未登录也 MUST 可见。
- 「已添加供应商」MUST 只展示用户已添加的供应商；未添加的内置厂商 MUST NOT 出现在该分组。
- 列表项 MUST 在可得时展示余量摘要；不可得时 MUST NOT 展示伪造数据。

当前 Agent 对应原生厂商的模型 MUST 继续出现在统一模型选择器与可用性计算中；其他 Agent 的原生厂商模型 MUST NOT 出现在该选择器。

#### Scenario: [provider-catalogs/provider-groups] 分组顺序与内容

- **WHEN** 用户打开模型供应商页且本机已安装受支持的 Agent 并已添加供应商
- **THEN** 列表按「Agent 官方订阅」在前、「已添加供应商」在后分组展示

#### Scenario: [provider-catalogs/added-only-list] 只显示已添加供应商

- **WHEN** 用户打开模型供应商页且尚未添加任何供应商
- **THEN** 「已添加供应商」分组为空态，不展示内置厂商条目；官方订阅分组可独立存在

#### Scenario: [provider-catalogs/official-subscription-entries] 官方订阅条目

- **WHEN** 本机已安装 Claude Code、Codex 或 Gemini CLI
- **THEN** 官方订阅分组显示对应条目及登录状态；未登录时仍可见并显示未登录，不生成供应商或模型

#### Scenario: [provider-catalogs/provider-list-usage] 列表余量摘要

- **WHEN** 任一列表项已有余量结果
- **THEN** 该项展示余额或额度剩余摘要；查询失败显示短原因；不支持余量的项不显示摘要

#### Scenario: [provider-catalogs/native-models-in-selector] 原生模型仍在选择器

- **WHEN** 用户使用 Claude Code 或 Codex 的原生订阅且未添加对应供应商
- **THEN** 已添加供应商分组不显示该厂商，官方订阅分组可显示该 Agent，但模型选择器仍列出当前 Agent 的官方模型与可用性

### Requirement: 可用性与路由一致性

模型可用性 MUST 与端点解析一致：内置官方供应商 MUST 一律标记为 native 并直连，MUST NOT 经由内嵌网关；其可用性 MUST 进一步受 Agent CLI 原生登录态约束（见 model-switching）。已添加供应商只有存在可用端点/凭据时才 available，并 MUST 使用 gateway 路由。选择器 MUST 展示不可用原因与可切换的可用模型。默认模型设置 MUST 只能指向可用模型；创建会话未指定模型且没有任何可用模型时，MUST 仍以该 Agent 的静态默认模型创建并保留 desired（可 unavailable），由 `StartTurn` 与模型切换门禁拦截，MUST NOT 因此拒绝创建（见 model-switching）。

#### Scenario: [provider-catalogs/availability] 未配置厂商不可用

- **WHEN** 用户添加的 Gemini 供应商未配置 API Key/端点
- **THEN** 其模型显示不可用原因，不能设为默认，也不会在会话中被路由

#### Scenario: [provider-catalogs/official-native-direct] 官方供应商强制 native

- **WHEN** 用户选择当前 Agent 的内置官方供应商模型，且该 Agent 支持 gateway 路由
- **THEN** 该模型 route 为 native，直连 Agent CLI 自身登录/端点，不注册网关令牌且不经过内嵌网关

#### Scenario: [provider-catalogs/added-official-preset-gateway] 官方预设添加项保持网关

- **WHEN** 用户从「官方」或「国内官方」预设添加供应商（例如 Anthropic/DeepSeek API Key）
- **THEN** 该供应商为已添加供应商（非内置官方身份），模型 route 为 gateway，并继续使用其端点与凭据

### Requirement: 内置与自定义合并

统一模型选择器 MUST 只合并当前 Agent 对应的官方内置供应商与已添加供应商，按 provider/model 去重；其他官方内置供应商 MUST NOT 出现在选择器。同一模型引用 MUST 指向唯一端点路由。删除已添加供应商 MUST 不影响官方内置目录。

#### Scenario: [provider-catalogs/custom-merge] 自定义与内置共存

- **WHEN** 用户添加自定义提供商并保存模型
- **THEN** 选择器同时显示当前 Agent 的官方内置项与已添加项，已添加项使用其端点，官方项保持原有路由

### Requirement: 模型选择器的供应商范围与元数据

统一模型选择器 MUST 只包含当前 Agent 官方内置供应商与用户已添加供应商的模型。选择器中的每个模型 MUST 携带供应商显示名，并 MUST 标明该供应商是当前 Agent 的官方供应商还是已添加供应商。没有官方映射的 Agent MUST 只包含已添加供应商的模型。客户端 MUST 按 `desktop-chat` 与 `mobile-workspace` 的未登录隐藏规则渲染官方模型；Daemon `ListModels` 仍返回官方模型与其可用性，不因未登录而省略。

#### Scenario: [provider-catalogs/selector-provider-scope] 只保留当前 Agent 官方与已添加模型

- **WHEN** 用户在 Claude Code 下打开模型选择器，且已添加 Kimi 与自定义中转供应商
- **THEN** 只列出 Anthropic 官方模型与两个已添加供应商的模型；fake、Qwen、GLM 等其他内置项不出现

#### Scenario: [provider-catalogs/selector-official-mapping] Agent 对应官方供应商

- **WHEN** 当前 Agent 分别为 Claude Code、Codex、Gemini CLI、Qwen Code、Kimi CLI、opencode 或 DeepSeek Harness
- **THEN** 官方供应商分别为 Anthropic、OpenAI、Gemini、Qwen、Kimi、OpenAI 或 DeepSeek；未映射的 Agent 没有官方供应商，只显示已添加供应商

#### Scenario: [provider-catalogs/provider-metadata] 供应商元数据

- **WHEN** 模型选择器返回官方供应商与已添加供应商的模型
- **THEN** 每个模型都带有供应商显示名，且官方供应商标记为官方、已添加供应商标记为已添加

#### Scenario: [provider-catalogs/selector-empty-added] 未添加供应商时的官方模型

- **WHEN** 用户尚未添加任何供应商
- **THEN** Daemon `ListModels` 仍返回当前 Agent 的官方模型与可用性（未登录时为 unavailable 且含 `agent_not_authenticated`），客户端选择器在未登录时按规则隐藏这些官方模型；Agent 没有官方映射时模型列表为空

### Requirement: 官方模型目录来源

Daemon 的官方内置供应商模型目录 MUST 以当前已安装 Agent CLI 报告的模型为准；CLI 目录不可用、超时或测试环境时 MUST 回退到随 Daemon 发布的静态快照。发现成功时 `ListModels` MUST NOT 返回 `default` 伪模型。目录 MUST 按 Agent/供应商缓存，并在登录态或 CLI 版本变化后失效；探测失败 MUST NOT 阻塞模型列表或伪造模型。

#### Scenario: [provider-catalogs/official-catalog-from-cli] 使用 CLI 报告的官方目录

- **WHEN** 当前 Agent 的 CLI 可用并报告了官方模型目录
- **THEN** `ListModels` 返回该目录中的具体模型，顺序与默认项来自 CLI，且不包含 `default`

#### Scenario: [provider-catalogs/official-catalog-fallback] CLI 不可用时回退静态快照

- **WHEN** CLI 未安装、探测失败或超过超时
- **THEN** `ListModels` 返回静态快照中的具体模型；`anthropic`/`openai` 仍不展示 `default`，ACP 官方供应商可以 `default` 作为降级默认项

#### Scenario: [provider-catalogs/no-default-row] 发现成功不展示 default

- **WHEN** 打开当前 Agent 的模型选择器且 CLI 目录已就绪
- **THEN** 官方供应商模型列不包含 `default` 行，只包含具体模型

### Requirement: 网关不支持原因的展示

模型选择器 MUST 展示 `gateway_unsupported` 不可用原因；默认模型 MUST NOT 指向该状态；客户端在切换 Agent 后 MUST 重新计算可用性。

#### Scenario: [provider-catalogs/gateway-unsupported] 选择器展示原因

- **WHEN** 当前 Agent 不支持 gateway 路由
- **THEN** 选择器将需要网关的模型标为不可用并显示 `gateway_unsupported`，且不能设为默认

### Requirement: 预设族与套餐变体

供应商预设 MAY 声明 `familyId` 与 `variantLabel`，用于表示同一厂商下的不同版本（如按量、Coding Plan、Token Plan）。端点、Key 或模型集合不同的套餐 MUST 拆分为独立预设，每个预设 MUST 只包含该套餐的端点和模型，MUST NOT 混入另一套餐的 Base URL。共享 `familyId` 的预设 MUST 使用不同的版本标签；未声明 `familyId` 的预设保持独立展示。

#### Scenario: [provider-catalogs/plan-variant-endpoints] 套餐预设端点隔离

- **WHEN** 服务端目录提供百度千帆、火山方舟、腾讯 TokenHub 或阶跃星辰的按量与套餐预设
- **THEN** 每个预设只包含对应套餐的端点，不包含另一套餐的 Base URL

#### Scenario: [provider-catalogs/plan-variant-family] 同一厂商的版本共享族标识

- **WHEN** 目录同时提供同一厂商的按量与 Coding Plan 或 Token Plan 预设
- **THEN** 这些预设带相同的 `familyId` 与不同的 `variantLabel`

### Requirement: 首批扩展厂商预设

服务端与内置供应商预设目录 MUST 覆盖小米 MiMo、腾讯混元、LongCat、快手万擎、讯飞星辰 Astron、蚂蚁百灵、模力方舟、QwenCloud 与 BytePlus ModelArk。每个预设 MUST 声明该厂商官方 Base URL、OpenAI Chat / Anthropic Messages 等协议端点、默认模型及模型绑定；Anthropic 兼容端点仅接受 Bearer 鉴权时 MUST 显式声明 `authStyle=bearer`，目录校验 MUST 保持通过。

#### Scenario: [provider-catalogs/preset-batch-one-endpoints] 新增厂商预设端点

- **WHEN** 读取内置或服务端预设目录
- **THEN** 每个新增厂商预设包含其官方端点、正确协议与默认模型；LongCat 与小米 MiMo 的 Anthropic 端点声明 bearer 鉴权

#### Scenario: [provider-catalogs/preset-batch-one-models] 新增预设模型能力与绑定

- **WHEN** 目录加载新增预设的模型
- **THEN** 每个模型上下文窗口为正、默认模型属于该预设，且每个模型绑定到该预设声明的协议端点

### Requirement: 首批厂商的套餐与地区变体

同一厂商的按量、Coding Plan、Token Plan MUST 拆分为共享 `familyId` 的不同版本预设，且每个预设 MUST 只包含对应套餐的 Base URL 与模型。QwenCloud 按量预设 MUST 按地区提供各区域域名端点；BytePlus 按量预设 MUST 提供地区端点，Coding Plan MUST 使用独立端点且不混入按量端点。

#### Scenario: [provider-catalogs/preset-batch-one-variants] 新增套餐族与端点隔离

- **WHEN** 目录提供小米 MiMo、快手万擎、讯飞星辰、QwenCloud 与 BytePlus 的按量与套餐预设
- **THEN** 同族预设共享 `familyId`、`variantLabel` 不同，套餐预设只含对应套餐端点

#### Scenario: [provider-catalogs/preset-batch-one-regions] QwenCloud 与 BytePlus 地区端点

- **WHEN** 选择 QwenCloud 按量的地区或 BytePlus 按量的地区
- **THEN** 每个地区使用该区域官方域名端点；QwenCloud Token Plan 使用无地区前缀的 token-plan 域名

### Requirement: 第二批扩展厂商与本地运行时预设

服务端与内置供应商预设目录 MUST 覆盖 Ollama Cloud、Ollama、LM Studio、vLLM、llama.cpp、Azure OpenAI、Nvidia、SambaNova、DigitalOcean、Baseten、Vercel AI Gateway（含 Token Pass 变体）、Cloudflare AI Gateway、Meta Model API 与 Microsoft Foundry。每个预设 MUST 声明对应官方或本机 Base URL、协议端点、默认模型及模型绑定；需要自定义鉴权的端点 MUST 声明对应 `authStyle`/`authHeader`；带账户或资源占位符的预设 MUST 使用字面占位符 `YOUR_ACCOUNT_ID` / `YOUR_RESOURCE_NAME`。目录校验 MUST 保持通过。

#### Scenario: [provider-catalogs/preset-batch-two-endpoints] 第二批预设端点与鉴权

- **WHEN** 读取内置或服务端预设目录
- **THEN** 每个新增预设包含其官方或本机端点与默认模型；Azure OpenAI 端点声明 `authStyle=header` 与 `authHeader=api-key`；Ollama Cloud、DigitalOcean、Baseten、Vercel AI Gateway、Cloudflare AI Gateway 与 Meta Model API 的 Anthropic 端点声明 `authStyle=bearer`；Azure OpenAI、Microsoft Foundry 与 Cloudflare AI Gateway 使用字面占位符而非可解析的真实账号

#### Scenario: [provider-catalogs/preset-batch-two-local] 本地运行时无鉴权与回环许可

- **WHEN** 目录加载 Ollama、LM Studio、vLLM 与 llama.cpp 预设
- **THEN** 这些预设类别为 `local`，所有端点声明 `authStyle=none` 与 `allowLoopback=true`，且 Base URL 指向本机回环地址

#### Scenario: [provider-catalogs/preset-batch-two-models] 第二批预设模型能力与绑定

- **WHEN** 目录加载新增预设的模型
- **THEN** 每个模型上下文窗口为正、默认模型属于该预设且默认强度受支持，每个模型绑定仅指向该预设声明且模型实际支持的协议端点

### Requirement: 第二批预设族与网关变体

Vercel AI Gateway 按量与 Token Pass MUST 拆分为共享 `familyId=vercel` 且 `variantLabel` 不同的独立预设，Token Pass MUST 只包含套餐内模型；Azure OpenAI 与 Microsoft Foundry MUST 使用不同端点与模型集合，不混用部署路径。

#### Scenario: [provider-catalogs/preset-batch-two-variants] Vercel 变体与 Microsoft 端点隔离

- **WHEN** 目录加载 Vercel AI Gateway、Vercel Token Pass、Azure OpenAI 与 Microsoft Foundry 预设
- **THEN** 两个 Vercel 预设共享 `familyId` 且 `variantLabel` 不同，Token Pass 模型集合中的每个模型都属于套餐列表；Azure OpenAI 只包含 `openai.azure.com/openai/v1` 端点，Microsoft Foundry 只包含 `services.ai.azure.com/anthropic` 端点

### Requirement: 供应商预设默认选择

供应商预设 MAY 声明默认模型与默认思考强度。默认模型 MUST 属于该预设，默认强度 MUST 被默认模型支持。创建供应商时系统 MUST 将所选预设的默认模型与思考强度写入该供应商记录，之后 MUST 以记录为准，MUST NOT 依赖 Daemon 内置预设目录，服务端后续修改或删除预设 MUST NOT 改变已添加供应商的默认值。模型选择器在用户显式切换到某个供应商时 MUST 按以下优先级选择模型与强度：用户在本次会话中为该供应商显式选择过的模型与强度优先；否则采用预设默认值；预设默认模型不可用时退回该供应商首个可用模型，强度按实际模型能力就近钳制；预设未配置时保持现有选择与强度。会话恢复、模型列表刷新与自动回退 MUST NOT 使用预设默认值覆盖已有选择。

#### Scenario: [provider-catalogs/preset-default-on-provider-switch] 切换供应商采用预设默认

- **WHEN** 用户切换到配置了默认模型与思考强度的供应商，且本次会话未为该供应商显式选择过模型或强度
- **THEN** 模型选择器同时选中预设默认模型与默认思考强度

#### Scenario: [provider-catalogs/user-choice-beats-preset-default] 用户显式选择优先

- **WHEN** 用户为某供应商手动选择过模型或思考强度，之后切换到其他供应商再切回该供应商
- **THEN** 恢复用户上次为该供应商选择的模型与强度，而不是预设默认值

#### Scenario: [provider-catalogs/preset-default-fallback] 预设默认不可用时回退

- **WHEN** 预设默认模型不可用或不在该供应商当前模型列表中
- **THEN** 选择该供应商首个可用模型，并按模型支持的强度钳制预设默认强度

#### Scenario: [provider-catalogs/preset-default-persisted] 服务端预设默认值随供应商保存

- **WHEN** 用户从仅由服务端目录提供、Daemon 内置目录不存在的预设添加供应商，且该预设声明默认模型与思考强度
- **THEN** 之后切换到该供应商时模型选择器采用供应商记录中的默认值与强度

#### Scenario: [provider-catalogs/preset-default-not-retroactive] 服务端修改预设不影响已添加供应商

- **WHEN** 服务端修改或删除某预设的默认模型与思考强度
- **THEN** 已添加供应商记录中的默认值保持不变

### Requirement: 第三批扩展厂商与 OAuth/Bedrock 预设

服务端与内置供应商预设目录 MUST 覆盖 GitHub Copilot、xAI OAuth 与 AWS Bedrock。每个预设 MUST 声明端点、鉴权方式、必需静态请求头、默认模型与模型协议绑定；OAuth 预设 MUST 映射到设备码 OAuth 提供方，且 MUST NOT 依赖静态 API Key；AWS Bedrock MUST 覆盖多个常用 AWS 区域，并为 Anthropic Messages 与 OpenAI Chat 端点使用对应认证方式。目录校验 MUST 保持通过。

#### Scenario: [provider-catalogs/preset-batch-three-endpoints] 第三批预设端点与鉴权

- **WHEN** 读取内置或服务端预设目录
- **THEN** 目录包含 `github-copilot`、`xai-oauth` 与 `aws-bedrock`；GitHub Copilot 使用 `https://api.githubcopilot.com` 的 OpenAI Chat 端点并带 Copilot 必需的静态 Editor/Copilot Integration 请求头；xAI OAuth 使用 `https://api.x.ai/v1` 的 OpenAI Chat 与 Responses 端点并声明 `authStyle=bearer`；AWS Bedrock 的 Anthropic Messages 端点位于 `https://bedrock-runtime.{region}.amazonaws.com/anthropic` 且声明 `x-api-key` 与 `anthropic-version: 2023-06-01`，OpenAI Chat 端点位于 `https://bedrock-runtime.{region}.amazonaws.com/openai/v1` 且声明 `authStyle=bearer`

#### Scenario: [provider-catalogs/preset-batch-three-models] 第三批预设模型能力与绑定

- **WHEN** 目录加载新增预设的模型
- **THEN** 每个模型上下文窗口为正、默认模型属于该预设且默认强度受支持，每个模型绑定仅指向该预设声明且模型实际支持的协议端点；GitHub Copilot 与 xAI OAuth 提供可使用 OpenAI Chat 协议的模型，AWS Bedrock 的 Claude 模型绑定 Anthropic Messages、GPT-OSS 模型绑定 OpenAI Chat

#### Scenario: [provider-catalogs/preset-batch-three-oauth] 第三批 OAuth 预设映射

- **WHEN** 客户端为目录中的 OAuth 预设解析登录提供方
- **THEN** `github-copilot` 映射到 GitHub Copilot 设备码 OAuth 配置，`xai-oauth` 映射到 xAI 设备码 OAuth 配置，其他预设不映射到 OAuth
