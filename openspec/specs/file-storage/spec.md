# file-storage Specification

## Purpose

定义服务端可替换的加密文件对象存储能力：COS 后端由客户端使用预签名 URL 直传/直下，local 后端经服务端分块中转；服务端只持有密文，对象按 1 小时 TTL 自动清理。

## Requirements

### Requirement: 可替换文件存储后端

服务端文件存储 MUST 通过统一的基础存储端口提供对象元数据查询、按范围读取与过期清理，并按能力拆分为两类后端：

- `staged`（宿主机本地目录）：提供原子 put-if-absent 写入，客户端经服务端分块上传/读取。
- `direct`（腾讯 COS）：提供预签名 PUT/GET URL 与对象删除，客户端直连对象存储传输字节。

部署配置 MUST 选择一种后端；服务端 MUST 恰好识别到一种能力，配置非法或能力缺失 MUST 启动失败。服务端 MUST NOT 为文件对象新增数据库元数据表。

#### Scenario: [file-storage/backend-local] 本地目录后端

- **WHEN** 部署配置选择宿主机本地目录后端并完成一次对象写入
- **THEN** 对象落在配置的本地目录，按范围读取与元数据查询返回与写入一致的内容和大小，上传/下载数据经服务端

#### Scenario: [file-storage/backend-cos] COS 后端

- **WHEN** 部署配置选择腾讯 COS 后端
- **THEN** 服务端签发预签名 PUT/GET URL，Daemon 与手机直连 bucket 传输密文；服务端只做授权、签名、Stat、41 字节头校验与清理，MUST NOT 转发文件字节

#### Scenario: [file-storage/backend-invalid] 后端配置缺失或非法

- **WHEN** 部署配置选择了不支持的后端，或所选后端缺少必需配置
- **THEN** 服务端启动失败并输出可诊断错误，MUST NOT 以不可用存储启动

### Requirement: 仅密文对象存储

服务端 MUST 只持久化客户端加密后的信封内容，MUST NOT 解密或读取明文。对象键 MUST 包含用户、电脑、不可逆密钥命名空间与明文 SHA-256；密钥命名空间变化 MUST 写入新对象。

`staged` 后端提交时 MUST 校验完整信封的 magic、版本、分块长度、帧结构与头部 SHA-256，且对象实际总字节数 MUST 等于 Begin 时按 `41 + plaintextSize + 32*ceil(plaintextSize/65536)` 计算的规范密文大小。零字节对象，或小于规范密文大小的截断信封，MUST 被拒绝且 MUST NOT 写入对象；`plaintextSize=0` 的 41 字节规范信封 MUST 仍可提交。`direct` 后端提交时 MUST 校验对象大小等于规范化密文大小、读取前 41 字节并校验 magic、版本、规范 chunkSize 与头部 SHA-256；校验失败 MUST best-effort 删除该无效对象并拒绝提交。

#### Scenario: [file-storage/ciphertext-only] 服务端只存密文

- **WHEN** Daemon 上传一个已加密的文件对象后直接读取存储后端
- **THEN** 后端中的字节与 Daemon 上传的信封字节一致，不含可识别的明文内容

#### Scenario: [file-storage/commit-rejects-plaintext] 拒绝非信封内容

- **WHEN** 上传内容缺少合法信封头，或 magic、版本、chunkSize、SHA-256、对象大小不合法
- **THEN** 提交失败并返回可诊断错误；staged 后端 MUST NOT 写入对象，direct 后端 MUST best-effort 删除已上传对象

#### Scenario: [file-storage/commit-verifies-header] 直传提交校验对象头

- **WHEN** Daemon 通过预签名 URL 直传完成后提交
- **THEN** 服务端按对象键重新派生路径，校验对象大小等于 `41 + plaintext + 32*ceil(plaintext/65536)`，并读取前 41 字节校验 `AGF1`、版本、64 KiB chunkSize 与 SHA-256

#### Scenario: [file-storage/key-namespace] 密钥命名空间变化可继续写入

- **WHEN** 同一电脑更换配对密钥后上传相同明文
- **THEN** 服务端按新的密钥命名空间写入新对象，不因旧对象存在而拒绝；旧对象仅按自身过期时间清理

#### Scenario: [file-storage/staged-size-mismatch] 拒绝大小不合法 staged 对象

- **WHEN** staged 上传未追加任何字节，或声明较大明文却只追加了合法 41 字节头
- **THEN** 提交失败并返回可诊断错误，暂存被丢弃，存储后端不产生对象

### Requirement: 直连上传与 Daemon 授权

`direct` 后端的上传 MUST 仅允许已登录的 Daemon 会话，且请求中的电脑 MUST 属于该会话用户。`BeginFileUpload` MUST 返回预签名 PUT URL、过期时间戳（毫秒）与期望密文大小；URL MUST 签名 `x-cos-forbid-overwrite: true` 与 `Content-Length`，有效期 MUST 严格小于对象 TTL。Daemon MUST 按原样发送这两个头；409 MUST 视为对象已存在。

`StatFile` 去重 MUST 同时要求对象存在且密文大小等于规范化密文大小。`CommitFileUpload` 校验失败 MUST 删除无效对象，避免后续 `StatFile` 永久跳过。预签名过期时 Daemon MUST 重新 Begin 并重试。

#### Scenario: [file-storage/direct-upload-presign] 签发直传 URL

- **WHEN** Daemon 对 COS 后端调用 BeginFileUpload
- **THEN** 服务端返回预签名 PUT URL、毫秒过期时间与规范化密文大小，不创建服务端暂存文件

#### Scenario: [file-storage/direct-upload-forbid-overwrite] 直传禁止覆盖

- **WHEN** Daemon 使用预签名 URL PUT 同一对象键
- **THEN** 首次上传成功；已存在时 COS 返回 409，Daemon 视为已上传并继续 Commit

#### Scenario: [file-storage/direct-upload-refresh] 预签名过期重签

- **WHEN** 直传 PUT 返回 401/403 或本地判断 URL 即将过期
- **THEN** Daemon 重新 Begin 获取新 URL 并重试，最多一次

#### Scenario: [file-storage/upload-daemon-only] 移动端不能上传

- **WHEN** 移动端会话调用任何上传方法
- **THEN** 服务端拒绝并要求 Daemon 会话

#### Scenario: [file-storage/stat-dedupe] 已存在对象免重复上传

- **WHEN** Daemon 在上传前查询同一对象键
- **THEN** 查询返回存在与密文大小；仅当大小等于规范化密文大小时 Daemon 可跳过上传

### Requirement: 分块上传（local 后端）

`staged` 后端 MUST 提供开始、追加、提交、中止方法。追加 MUST 按 offset 幂等：同一 offset 与相同数据重试 MUST 返回相同进度，MUST NOT 重复写入。单对象大小、单次追加大小、并发上传数与暂存总量 MUST 有上限；未提交暂存 MUST 在 1 小时内清理。

#### Scenario: [file-storage/upload-chunked] 分块上传并提交

- **WHEN** Daemon 对 local 后端开始上传后按 offset 追加多个分块并提交
- **THEN** 提交成功，按对象键可查询到完整密文，大小与追加总量一致

#### Scenario: [file-storage/upload-idempotent] 追加重试幂等

- **WHEN** Daemon 以相同 offset 与相同数据重复追加同一分块
- **THEN** 服务端返回相同接收进度，暂存内容不重复增长

#### Scenario: [file-storage/upload-limits] 上传上限

- **WHEN** local 上传超过单对象大小、单次追加大小、并发上传数或暂存总量上限
- **THEN** 服务端拒绝请求并返回资源耗尽或参数错误，MUST NOT 写入超限内容

### Requirement: 直连下载、配对授权与对象过期

下载 URL 签发 MUST 仅允许与该电脑配对且未撤销的移动设备会话；请求中的电脑、设备与当前会话用户 MUST 匹配。`GetFileDownloadURL` MUST 先确认对象存在，并返回模式：`direct` 返回预签名 GET URL、毫秒过期时间与密文大小；`proxied` 返回密文大小供 `ReadFileChunk` 使用。

预签名 GET URL MUST NOT 签名 `Range`，手机 MUST 可按任意单区间读取密文。`direct` 模式下 `ReadFileChunk`、`AppendFileUpload`、`AbortFileUpload` MUST 返回 `failed_precondition`，防止文件字节回退经过服务端。已签发 URL 在配对撤销后仍可使用至过期，这是显式接受的取舍。对象 MUST 在创建 1 小时后自动删除。

#### Scenario: [file-storage/direct-download-presign] 签发直连下载 URL

- **WHEN** 已配对手机对 COS 对象调用 GetFileDownloadURL
- **THEN** 服务端返回预签名 GET URL、毫秒过期时间与密文大小；服务端不读取或转发对象内容

#### Scenario: [file-storage/direct-download-range] 直连按范围下载

- **WHEN** 手机携带 `Range` 请求预签名 GET URL 的不同区间
- **THEN** COS 返回 206 与对应密文字节，拼接结果与完整密文一致

#### Scenario: [file-storage/direct-download-refresh] 下载 URL 过期重签

- **WHEN** 直连 GET 返回 401/403 或已过过期时间
- **THEN** 手机重新调用 GetFileDownloadURL 并从当前 offset 续传；404 MUST NOT 重签，提示对象已过期并重新中转

#### Scenario: [file-storage/direct-download-revocation-caveat] 撤销后 URL 仍有效至过期

- **WHEN** 下载 URL 已签发后手机配对被撤销
- **THEN** 该 URL 在过期前仍可下载；服务端不再签发新 URL，系统接受该窗口

#### Scenario: [file-storage/read-through-server-rejected] 直连模式拒绝服务端中转

- **WHEN** `direct` 后端下手机调用 ReadFileChunk，或 Daemon 调用 Append/Abort
- **THEN** 服务端返回 failed_precondition，MUST NOT 转发对象字节

#### Scenario: [file-storage/read-pairing] 未配对设备拒绝签发下载 URL

- **WHEN** 移动端会话未与该电脑配对，或设备已被撤销，或请求的电脑不属于当前用户
- **THEN** 服务端拒绝签发或读取，MUST NOT 返回对象内容或可用 URL

#### Scenario: [file-storage/ttl-one-hour] 对象 1 小时后过期

- **WHEN** 对象创建超过 1 小时
- **THEN** 清理任务删除该对象；之后的 Stat 与下载 URL 签发返回不存在，Daemon 可重新上传并继续读取

### Requirement: 传输模式发现与本地回退

`BeginFileUpload` 与 `GetFileDownloadURL` MUST 以互斥模式返回传输方式：`staged`/`proxied` 用于 local 后端，`direct` 用于 COS 后端。客户端 MUST 按模式选择服务端分块或直连对象存储，MUST NOT 混用两种模式。local 后端 MUST 保持现有服务端分块行为。

#### Scenario: [file-storage/mode-discovery] 客户端发现传输模式

- **WHEN** Daemon 调用 BeginFileUpload，或手机调用 GetFileDownloadURL
- **THEN** 响应只包含一个模式分支；客户端据此选择直连或服务端中转

#### Scenario: [file-storage/local-proxied] local 后端继续服务端中转

- **WHEN** 部署配置为 local 后端
- **THEN** Daemon 使用 staged 分块上传，手机使用 proxied 分块读取，行为与改造前一致

### Requirement: 服务端客户端配置接口

服务端 MUST 通过 `ClientConfigService.GetConfig` 向已认证的 Daemon 与手机会话返回当前生效的客户端配置。配置 MUST 按领域分组，当前至少包含文件存储的单对象最大明文字节数；该值 MUST 与上传校验使用同一份生效配置。后续新增配置 MUST 通过扩展同一配置消息与服务端聚合逻辑提供，MUST NOT 为每个配置新增独立 RPC。文件存储上限未显式配置时 MUST 返回服务端默认值。

#### Scenario: [file-storage/config-returns-transfer-limit] 返回生效的文件传输上限

- **WHEN** 服务端以非默认单对象上限启动，或未显式配置上限并收到 GetConfig
- **THEN** 返回该生效上限或默认上限；超过上限的上传被拒绝，不超过上限的上传按现有流程处理

#### Scenario: [file-storage/config-auth] 配置接口要求已认证用户会话

- **WHEN** 客户端调用 GetConfig
- **THEN** 仅 Daemon 与手机用户会话可调用；未登记为公开或可选鉴权，未认证请求被拒绝
