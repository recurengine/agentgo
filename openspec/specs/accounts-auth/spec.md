# accounts-auth Specification

## Purpose

定义用户与登录边界：GitHub Device Flow 登录、第三方身份与无邮箱用户、访问令牌、免登录本地能力，以及可选 GitHub 组织成员限制。

## Requirements

### Requirement: GitHub 设备码登录

用户 MUST 能通过 GitHub OAuth App Device Flow 登录。服务端 MUST 提供发起登录与轮询两个公开 RPC：发起 MUST 返回登录会话 ID、设备码、GitHub 验证地址、过期时间与轮询间隔，且 MUST NOT 返回访问令牌；用户授权后，轮询 MUST 返回用户身份与 SessionTokens。服务端 MUST NOT 依赖回调地址、client secret 或 **GitHub 自身的** refresh token；AgentGo 自己签发的 refresh token 由「访问令牌、刷新令牌与会话轮换」定义。

公开登录 RPC MUST 在进入业务处理前执行令牌桶限流：按客户端 IP 与全局各一层共享额度，超限 MUST 返回 `resource_exhausted`，且 MUST NOT 调用登录提供方或写入登录会话。服务端 MUST 默认按 TCP 对端地址识别客户端；仅当对端属于配置的可信代理 CIDR 时 MUST 采信 `X-Forwarded-For`。服务端 MUST 限制同时存在的未消费、未过期登录会话数；达到上限时发起登录 MUST 返回 `resource_exhausted` 且 MUST NOT 请求登录提供方。

#### Scenario: [accounts-auth/login-rate-limited] 公开登录端点超限

- **WHEN** 同一客户端在令牌桶耗尽后继续调用 `Login` 或 `PollLogin`
- **THEN** 服务端返回 `resource_exhausted`，登录提供方未收到新的请求，且不写入登录会话

#### Scenario: [accounts-auth/login-trusted-proxy] 可信代理后的客户端识别

- **WHEN** 请求来自配置的可信代理并携带 `X-Forwarded-For`，或来自非可信对端但伪造该头
- **THEN** 前者按转发链中的真实客户端地址计额度，后者只按 TCP 对端地址计额度

#### Scenario: [accounts-auth/login-session-cap] 未消费登录会话达到上限

- **WHEN** 未消费且未过期的登录会话数已达到配置上限，客户端再次调用 `Login`
- **THEN** 服务端返回 `resource_exhausted`，且不请求登录提供方

#### Scenario: [accounts-auth/github-login-start] 发起 GitHub 登录

- **WHEN** 桌面端以 GitHub provider 调用发起登录
- **THEN** 服务端创建登录会话并返回设备码、验证地址、过期时间与轮询间隔，不返回用户或访问令牌，数据库只存会话哈希

#### Scenario: [accounts-auth/github-login-authorized] 授权后签发令牌

- **WHEN** 用户已在 GitHub 完成授权，客户端轮询登录会话
- **THEN** 服务端返回用户身份与 SessionTokens，后续需要登录的 RPC 使用 access token 成功鉴权

#### Scenario: [accounts-auth/github-login-pending] 等待授权

- **WHEN** 用户尚未在 GitHub 完成授权，客户端轮询登录会话
- **THEN** 服务端返回 pending，不签发令牌；服务端 MUST 遵守返回的轮询间隔，不早于间隔重复请求 GitHub

#### Scenario: [accounts-auth/github-login-slow-down] 轮询过快

- **WHEN** GitHub 返回 slow_down
- **THEN** 服务端返回 slow_down 与更新后的轮询间隔，不签发令牌

#### Scenario: [accounts-auth/github-login-expired] 设备码过期

- **WHEN** 登录会话或设备码已过期，客户端轮询
- **THEN** 服务端返回 expired、删除会话，不签发令牌

#### Scenario: [accounts-auth/github-login-denied] 用户拒绝授权

- **WHEN** 用户在 GitHub 拒绝授权
- **THEN** 服务端返回 denied 并删除会话，不创建用户、不签发令牌

#### Scenario: [accounts-auth/github-login-session-single-use] 会话单次消费

- **WHEN** 已成功完成登录的会话被再次轮询
- **THEN** 服务端拒绝该轮询，不再签发第二个令牌

### Requirement: 身份绑定与无邮箱用户

服务端 MUST 以 `(provider, provider_user_id)` 唯一标识第三方身份；同一身份再次登录 MUST 返回同一用户。新身份带已验证邮箱时，服务端 MUST 按邮箱查找已有用户：恰好一个用户匹配时 MUST 绑定到该用户；多个用户匹配时 MUST NOT 自动合并，MUST 创建新用户。没有已验证邮箱时服务端 MUST 仍允许登录并创建无邮箱用户；用户邮箱 MUST 取自各身份上的已验证邮箱投影，可能为空。服务端 MUST NOT 把邮箱存为 `user` 主表列。

#### Scenario: [accounts-auth/github-identity-link] 身份绑定与自动关联

- **WHEN** 同一 GitHub 身份再次登录，或新身份携带的已验证邮箱恰好对应一个已有用户
- **THEN** 服务端返回同一用户，不创建重复用户；同一邮箱对应多个用户时不自动合并

#### Scenario: [accounts-auth/github-no-email] 无已验证邮箱登录

- **WHEN** GitHub 授权成功但没有任何已验证邮箱
- **THEN** 登录成功并创建无邮箱用户，用户邮箱投影为空；该用户不能被按邮箱邀请

### Requirement: 登录敏感信息不落日志

服务端 MUST NOT 在日志或错误消息中记录 GitHub access token、设备码（device code）或登录会话 ID。错误响应 MUST NOT 回显这些值。

#### Scenario: [accounts-auth/github-secrets-not-logged] 登录敏感信息不落日志

- **WHEN** 用户完成一次 GitHub Device Flow 登录
- **THEN** 服务端日志与错误消息不包含 GitHub access token、设备码或登录会话 ID

### Requirement: GitHub 调用瞬时失败容错与诊断

服务端调用 GitHub 进行登录时，MUST 对瞬时故障（传输层连接失败、超时、HTTP 5xx）自动重试，最多重试 2 次（首次请求之外最多 2 次），重试 MUST 覆盖发起设备码登录以及读取用户身份、邮箱和组织成员信息。设备码令牌轮询遇到瞬时故障时 MUST NOT 向客户端返回错误，而是 MUST 返回 pending 并保留登录会话，在后续轮询周期继续尝试，直到授权成功、明确失败或会话过期。限流（HTTP 429）、其他 4xx、响应解码失败与调用方取消 MUST NOT 重试，并 MUST 保持原有错误语义。GitHub 调用在重试后仍失败或轮询因瞬时失败保持 pending 时，服务端 MUST 记录包含底层失败原因的告警日志；日志 MUST NOT 包含 GitHub access token、设备码或登录会话 ID。

#### Scenario: [accounts-auth/github-transient-poll-pending] 轮询瞬时失败保持 pending

- **WHEN** 客户端轮询登录会话时 GitHub 令牌端点出现瞬时网络故障或 5xx
- **THEN** 服务端返回 pending 并保留登录会话，不签发令牌；在下一个轮询间隔后重试成功时登录可正常完成并签发令牌

#### Scenario: [accounts-auth/github-transient-request-retry] 发起登录与身份读取瞬时失败重试

- **WHEN** 发起设备码登录或读取 GitHub 身份、邮箱、组织成员信息的请求出现瞬时网络故障或 5xx
- **THEN** 服务端自动重试（最多 2 次），后续尝试成功时客户端不感知失败；4xx 与限流不重试

#### Scenario: [accounts-auth/github-failure-logged] 失败记录诊断日志

- **WHEN** GitHub 调用在重试后仍失败，或轮询因瞬时失败保持 pending
- **THEN** 服务端记录包含底层失败原因的告警日志，且日志不包含 GitHub access token、设备码或登录会话 ID

### Requirement: 可选 GitHub 组织成员限制

服务端 MAY 配置 `AGENTGO_GITHUB_ALLOWED_ORG`。配置后，登录 MUST 申请 `read:org` 并校验用户是该 GitHub 组织成员；非成员 MUST 收到 org_not_allowed，MUST NOT 创建用户或签发令牌。未配置时 MUST 允许任意 GitHub 用户登录。

#### Scenario: [accounts-auth/github-org-allowed] 组织成员通过

- **WHEN** 已配置允许组织，成员完成 GitHub 授权
- **THEN** 登录成功，申请的 scope 包含 read:org，用户与令牌正常签发

#### Scenario: [accounts-auth/github-org-denied] 非成员被拒绝

- **WHEN** 已配置允许组织，非成员完成 GitHub 授权
- **THEN** 服务端返回 org_not_allowed，不创建用户、不签发令牌

### Requirement: GitHub 配置门禁

所有模式 MUST 要求配置 `AGENTGO_GITHUB_CLIENT_ID`，缺失时服务端 MUST 启动失败。未知登录 provider MUST 返回 invalid_argument。

#### Scenario: [accounts-auth/github-unconfigured] 缺少 Client ID 拒绝启动

- **WHEN** 服务端（任意模式）未配置 AGENTGO_GITHUB_CLIENT_ID
- **THEN** 启动失败并输出明确配置错误

#### Scenario: [accounts-auth/github-unknown-provider] 未知 provider

- **WHEN** 客户端发起登录时传入未支持的 provider
- **THEN** 返回 invalid_argument，不创建登录会话

#### Scenario: [accounts-auth/github-production-client-id] 生产缺配置拒绝启动

- **WHEN** 生产模式启动且缺少 AGENTGO_GITHUB_CLIENT_ID
- **THEN** 启动失败并输出明确配置错误

### Requirement: 本地能力默认免登录

桌面端与 CLI 的本地模式 MUST 在无账号时使用全部本地能力；手机远程接入等需要账号的能力 MUST 要求登录。

#### Scenario: [accounts-auth/local-without-login] 未登录使用本地能力

- **WHEN** 用户未登录并使用本地会话、项目、模型与 CLI 本地命令
- **THEN** 这些能力正常工作；需要账号的入口展示登录引导

### Requirement: 令牌校验与过期

需要登录的 RPC MUST 校验 JWT 签名、发行方、过期时间与对应会话状态；缺失、无效、过期或会话已撤销的令牌 MUST 被拒绝，且 MUST NOT 返回用户或文件数据。

#### Scenario: [accounts-auth/token-required] 无令牌被拒绝

- **WHEN** 客户端未携带或携带过期/撤销令牌调用受保护 RPC
- **THEN** 服务端返回未认证错误，不返回任何用户数据

### Requirement: 服务端不保存会话内容

服务端 MUST 只保存用户、设备公钥、手机配对/凭证、目录与文件对象元数据；MUST NOT 保存会话消息、事件、文件内容或 prompt/response。

#### Scenario: [accounts-auth/no-session-content] 数据库无会话内容

- **WHEN** 会话产生消息与文件
- **THEN** 服务端数据库只包含元数据，不包含会话内容、事件载荷或文件正文

### Requirement: 访问令牌、刷新令牌与会话轮换

服务端 MUST 签发短时 JWT access token（默认 15 分钟，HS256，claims 含 `sub`、`sid`、`kind`、`typ`、`iss`、`exp`），并在每次受保护请求校验签名、过期与会话状态。服务端 MUST 同时签发不透明 refresh token，只存 SHA-256 摘要。刷新 MUST 轮换 refresh token：旧 token 标记已用，同 `session_id` 签发新 token，新 token 过期时间为 `now + 30 天`（滑动窗口）；30 秒宽限内 MUST 允许响应丢失后的重试；宽限外重用已用 token MUST 撤销整个会话。过期或已撤销的 refresh token MUST 被拒绝。

#### Scenario: [accounts-auth/jwt-access-accepted] JWT 访问令牌

- **WHEN** 客户端携带服务端签发的有效 JWT 调用受保护 RPC
- **THEN** 服务端验签并校验会话后返回数据；设置表不保存 access token 明文

#### Scenario: [accounts-auth/jwt-access-rejected] 无效 JWT 被拒绝

- **WHEN** 客户端携带过期、篡改、错误发行方或非 HS256 的 JWT
- **THEN** 服务端返回未认证，不返回用户数据

#### Scenario: [accounts-auth/refresh-rotates] 刷新轮换

- **WHEN** 客户端使用未使用的 refresh token 刷新
- **THEN** 服务端标记旧 token 已用并返回新的 access 与 refresh token；宽限后旧 token 不再可用

#### Scenario: [accounts-auth/refresh-extends-session] 刷新延长会话

- **WHEN** 客户端在会话有效期内成功刷新
- **THEN** 新 refresh token 的过期时间为当前时间 + 30 天；30 天不刷新才会失效

#### Scenario: [accounts-auth/refresh-retry-grace] 响应丢失重试

- **WHEN** 已用 refresh token 在 30 秒宽限内再次提交且其后继未被使用
- **THEN** 服务端消费后继并返回新的 refresh token，不撤销会话

#### Scenario: [accounts-auth/refresh-reuse-revoked] 重用已用令牌撤销会话

- **WHEN** 已用 refresh token 在宽限外再次提交，或其后继已被使用
- **THEN** 服务端撤销该会话，返回未认证；其他会话不受影响

#### Scenario: [accounts-auth/refresh-rejected] 过期或撤销的刷新被拒绝

- **WHEN** refresh token 已过期或会话已撤销
- **THEN** 服务端返回未认证，不签发新令牌

#### Scenario: [accounts-auth/session-revoked-logout] 登出立即失效

- **WHEN** 用户登出后继续使用原 access token
- **THEN** 服务端因会话已撤销立即返回未认证

### Requirement: 登出释放资源

登出 MUST 撤销当前会话并关闭引用该会话的中继连接；MUST NOT 撤销其他手机会话；本机会话与项目数据 MUST 保留。

#### Scenario: [accounts-auth/logout-cleanup] 登出释放资源

- **WHEN** 已登录用户登出
- **THEN** 服务端撤销当前会话并关闭对应中继，本机会话与项目数据不被删除，其他手机会话不受影响
