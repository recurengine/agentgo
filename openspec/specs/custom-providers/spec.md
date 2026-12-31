# custom-providers Specification

## Purpose

定义自定义提供商与其多协议端点、凭据引用、模型协议绑定与有效路由，使用户可以通过内嵌网关使用非内置提供商模型。

## Requirements

### Requirement: 创建自定义提供商

用户 MUST 能创建自定义提供商；提供商 MUST 有稳定 `providerId`、显示名称与至少一个协议端点；改名 MUST NOT 改变 `providerId`。

#### Scenario: [custom-providers/create] 名称与端点必填

- **WHEN** 用户提交自定义提供商的名称与一个合法端点
- **THEN** 系统创建提供商并返回稳定的 `providerId`，后续改名仍保持同一标识

### Requirement: 端点约束在保存时校验

提供商的端点数 MUST 至少为一个、同一协议至多一个；重复协议、未知协议、缺失 `baseUrl` 或无法解析到 Key 的鉴权端点 MUST 被拒绝。端点鉴权与请求定制字段 MUST 在保存时校验：非法 `authStyle`、`header` 缺少或使用保留 `authHeader`、保留/非法 `headers`、非法 `query`、非对象或超限的 `extraBody` MUST 被拒绝且已有配置保持不变。

#### Scenario: [custom-providers/endpoint-validation] 重复协议被拒绝

- **WHEN** 用户为同一提供商添加第二个 Anthropic Messages 端点
- **THEN** 系统拒绝保存并指出协议重复，已有配置保持不变

#### Scenario: [custom-providers/endpoint-auth-validation] 非法鉴权与请求定制被拒绝

- **WHEN** 用户提交 `authStyle=header` 但 Header 名为空，或在静态请求头中设置 `authorization`，或提交非对象的 `extraBody`
- **THEN** 系统拒绝保存并返回 `invalid_argument`

### Requirement: 端点鉴权方式

自定义供应商端点 MUST 支持 `bearer`、`x-api-key`、`x-goog-api-key`、`header` 与 `none` 认证方式；未声明时按协议默认。`header` 方式 MUST 声明合法 Header 名并通过该 Header 发送 API Key；`none` 方式 MUST NOT 发送认证头且 MUST NOT 要求 Key。SigV4 不在本能力内；OAuth 预设通过设备码凭据引用接入，见「OAuth 供应商设备码登录与凭据刷新」。

#### Scenario: [custom-providers/endpoint-auth-none] 无认证端点无需 Key

- **WHEN** 用户仅使用 `authStyle=none` 的端点创建自定义供应商且不填写 API Key
- **THEN** 系统保存该供应商，之后模型可用且凭据来源为 `none`

#### Scenario: [custom-providers/endpoint-auth-header] 自定义 Header 认证

- **WHEN** 端点配置 `authStyle=header` 与 `authHeader=api-key` 并填写 API Key
- **THEN** 网关使用 `api-key` 请求头发送该 Key，而不是 `Authorization` 或 `x-api-key`

### Requirement: 端点请求定制

端点 MUST 支持可选的静态 `headers`、`query`、`extraBody` 与 `allowLoopback`。`headers`、`query` 的值 MUST 为字符串；`extraBody` MUST 为普通 JSON 对象且 MUST NOT 覆盖协议字段（`model`、`messages`、`input`、`contents`、`stream`、`tools`、`tool_choice` 等）。`allowLoopback` 仅显式开启时允许回环地址，元数据与 link-local 地址仍 MUST 被拒绝。

#### Scenario: [custom-providers/endpoint-request-customization] 请求定制字段保存与回显

- **WHEN** 用户为端点配置附加请求头、查询参数、请求体字段与回环允许开关并保存
- **THEN** 系统持久化这些字段并在查询供应商详情时原样返回

### Requirement: 提供商级 Key 与端点级 Key

提供商 MAY 有默认 API Key 引用；端点 MAY 使用独立 Key 覆盖。需要鉴权的端点 MUST 解析到端点级或提供商级 Key，否则该端点不可用并返回 `credential_missing`；`authStyle=none` 的端点 MUST NOT 要求 Key。

#### Scenario: [custom-providers/endpoint-key] 端点级 Key 覆盖默认值

- **WHEN** 提供商配置默认 Key，某个端点配置独立 Key
- **THEN** 该端点使用独立 Key，其他端点继续使用默认 Key

#### Scenario: [custom-providers/endpoint-key-optional] 无认证端点无需 Key

- **WHEN** 提供商只包含 `authStyle=none` 的端点
- **THEN** 系统允许不设置提供商级 Key 与端点级 Key

### Requirement: 密钥不以明文返回

创建或更新提供商时提交的 API Key MUST 只保存为密钥引用；查询提供商与端点时 MUST NOT 返回明文 Key。

#### Scenario: [custom-providers/key-not-returned] 查询不返回密钥

- **WHEN** 客户端查询自定义提供商详情
- **THEN** 响应只包含 Key 来源/引用，不包含明文 API Key

### Requirement: 模型协议绑定决定可用协议

模型 MUST 通过协议绑定声明在哪些协议可用；有效上游模型 ID 为绑定覆盖值 ?? 模型级值。单端点且无绑定 MAY 隐式绑定该协议；出现第二个端点后绑定 MUST 显式。

#### Scenario: [custom-providers/protocol-binding] 按协议覆盖上游模型 ID

- **WHEN** 模型在 Anthropic 与 OpenAI Chat 上使用不同的上游模型 ID
- **THEN** 网关分别使用对应绑定的 `upstreamModelId`，未绑定协议不展示为可用

### Requirement: 每个 Agent 展示有效路由

提供商详情 MUST 展示每个 Agent 的有效路由（pass-through / 转换 / 不可用及 reason）；跨协议转换 MUST 带 `protocol_translated` 标记。

#### Scenario: [custom-providers/effective-route] 双端点 Agent 直通

- **WHEN** 提供商同时配置 Anthropic 与 OpenAI Responses 端点
- **THEN** Claude Code 与 Codex 的有效路由均为同协议 pass-through，不显示转换标记

### Requirement: 端点变更下一轮生效

新增、删除或修改端点，或轮换 Key，MUST 只影响下一轮；MUST NOT 中断当前 turn，也 MUST NOT 要求重启 worker（Agent 侧端点/认证变化除外）。

#### Scenario: [custom-providers/endpoint-change-next-turn] 删除端点不打断当前轮

- **WHEN** 会话有进行中的 turn，用户删除该提供商的一个端点
- **THEN** 当前 turn 继续使用其快照，下一轮按新端点集合重新解析

### Requirement: baseUrl 按协议拼接且不自动增删版本段

系统 MUST 原样保存 `baseUrl`（去掉末尾 `/`），按协议追加固定资源路径；P0 MUST NOT 自动增删 `/v1`，也不得从一个端点推导另一个端点。

#### Scenario: [custom-providers/base-url-join] Anthropic 端点追加固定路径

- **WHEN** Anthropic Messages 端点的 `baseUrl` 为 `https://api.example.com/anthropic`
- **THEN** 网关请求 `https://api.example.com/anthropic/v1/messages`，不额外添加或删除版本段

### Requirement: 删除提供商或模型影响可用性

删除提供商、端点或模型绑定后，依赖它们的模型 MUST 变为不可用并返回稳定 reason；MUST NOT 继续使用已删除配置发起请求。

#### Scenario: [custom-providers/delete-provider] 删除后模型不可用

- **WHEN** 用户删除一个自定义提供商
- **THEN** 其模型从可用目录移除或标记不可用，后续 turn 不会路由到已删除端点

### Requirement: 从预设与地区创建供应商

用户 MUST 能从供应商预设（含同一厂商的套餐版本）创建自定义供应商；创建时 MUST 记录来源预设、地区与类别，并保存所选预设声明的默认模型与默认思考强度。端点 MUST 由所选预设与地区自动填充，MUST 仍满足既有的端点/协议/Key 校验约束。服务端后续修改或删除预设 MUST NOT 追溯改动已添加供应商的端点、模型或默认值。

#### Scenario: [custom-providers/create-from-preset] 选择地区后自动填充端点

- **WHEN** 用户选择一个多地区预设并选择某地区、填写 API Key 后保存
- **THEN** 系统创建供应商并记录来源、地区与预设默认值，端点使用该地区的各协议 Base URL，默认模型按预设写入

#### Scenario: [custom-providers/create-from-plan-variant] 选择套餐版本后只保存该套餐配置

- **WHEN** 用户选择同一厂商的某个套餐版本（如火山方舟 Coding Plan）并填写该套餐 Key 后保存
- **THEN** 供应商记录该版本预设、默认值与地区，端点只包含该套餐的协议地址，不混入按量或其他套餐端点

### Requirement: 供应商显示名称可由用户命名

供应商显示名称 MUST 预填预设名称（多地区时附地区名），并 MUST 允许用户在创建前和创建后修改；改名 MUST NOT 改变 `providerId`、端点或已有密钥引用。

#### Scenario: [custom-providers/custom-name] 改名保持标识与密钥

- **WHEN** 用户将已添加供应商的名称从预填值改为自定义名称并保存
- **THEN** 列表与详情显示新名称，`providerId`、端点与 API Key 引用保持不变

### Requirement: 内置 providerId 为保留标识

内置官方供应商的 `providerId` MUST 为保留标识；创建或更新已添加供应商时 MUST 拒绝与内置供应商相同的 `providerId`。选择器 MUST 依据供应商身份（内置/已添加）而非名称或预设类别区分官方与已添加。

#### Scenario: [custom-providers/reserved-builtin-id] 拒绝占用官方标识

- **WHEN** 客户端尝试以 `anthropic`、`openai`、`deepseek` 等内置 providerId 创建或更新已添加供应商
- **THEN** Daemon 返回 invalid_argument，不创建/更新该供应商，内置官方供应商保持不变

#### Scenario: [custom-providers/name-does-not-change-identity] 名称不改变身份

- **WHEN** 用户添加的供应商显示名或预设类别与某内置官方供应商相同
- **THEN** 该供应商仍标记为已添加并使用 gateway 路由，内置官方条目仍标记为官方并使用 native 路由

### Requirement: OAuth 供应商设备码登录与凭据刷新

Daemon MUST 为映射到 OAuth 的预设（GitHub Copilot、xAI OAuth）提供设备码登录：发起登录 MUST 返回登录标识、用户码、验证地址、过期时间与轮询间隔；轮询 MUST 在待授权时保持 pending、在授权成功后将 OAuth 令牌写入 vault 并返回不透明凭据引用，对过期、拒绝与失败 MUST 返回稳定终态。令牌 MUST NOT 出现在 RPC 响应、日志或错误信息中。

供应商保存 MUST 接受可选凭据引用作为提供商级 Key 引用；凭据引用不存在时 MUST 拒绝保存。解析 OAuth 凭据时，Daemon MUST 使用有效访问令牌作为端点凭据；访问令牌临近或已过期且存在刷新令牌时 MUST 通过令牌端点刷新并持久化轮换后的刷新令牌；同一凭据的并发刷新 MUST 合并为单次请求；刷新失败且访问令牌仍有效时可继续使用，访问令牌已失效时 MUST 视为凭据缺失。

#### Scenario: [custom-providers/provider-oauth-device-flow] 设备码登录完成并返回凭据引用

- **WHEN** 客户端为 OAuth 预设发起登录并轮询直到用户授权
- **THEN** 发起响应返回用户码与验证地址；授权后轮询返回 `authorized` 与不透明 `credentialRef`，OAuth 令牌仅保存在 vault 中

#### Scenario: [custom-providers/provider-oauth-token-refresh] OAuth 令牌刷新与轮换持久化

- **WHEN** OAuth 访问令牌已过期且存在刷新令牌
- **THEN** Daemon 调用令牌端点刷新，将新的访问令牌与轮换后的刷新令牌写回同一 vault 引用，并用新访问令牌继续上游请求

#### Scenario: [custom-providers/provider-oauth-credential-ref] 保存 OAuth 供应商使用凭据引用

- **WHEN** 客户端以 `credential_ref` 保存 OAuth 供应商，且该引用在 vault 中存在
- **THEN** 供应商的提供商级 Key 引用设为该凭据引用，查询响应不包含 OAuth 令牌；不存在的凭据引用被拒绝

#### Scenario: [custom-providers/provider-oauth-terminal-states] 设备码登录终态

- **WHEN** 设备码登录过期、被用户拒绝或令牌端点返回失败
- **THEN** 轮询返回对应的 `expired`、`denied` 或 `failed` 状态，且不产生新的凭据引用
