# agent-session-import Specification

## Purpose

定义 AgentGo 发现并导入本机各 Agent CLI 原生会话的外部行为：已安装 CLI、原生项目与会话的分页发现、完整历史导入并在 AgentGo 中新建原生会话的语义、导入幂等与删除边界，以及来源与大小校验。

## Requirements

### Requirement: 已安装 Agent 的可导入列表

Daemon MUST 返回本机已安装的 Agent CLI 列表，并标明每个 CLI 是否可导入及其不可导入原因。未安装的 CLI MUST NOT 出现在列表中。

#### Scenario: [agent-session-import/list-agents] 列出已安装 CLI

- **WHEN** 客户端请求可导入的 Agent 列表
- **THEN** 只返回已安装的 CLI，包含名称、版本与可导入标记；无可用会话源的 CLI 标记为不可导入并给出原因

#### Scenario: [agent-session-import/list-agents-empty] 没有已安装 CLI

- **WHEN** 本机没有安装任何 Agent CLI
- **THEN** 返回空列表，不报错

### Requirement: 原生项目发现与分页

对可导入的 Agent，Daemon MUST 从该 CLI 的本机存储发现原生项目，按最近活动倒序返回，并支持不透明游标分页。项目 MUST 包含稳定 key、名称、路径、会话数、最近活动时间与已登记 AgentGo 项目标识；路径当前不可用时 MUST 标明。

#### Scenario: [agent-session-import/list-projects] 分页列出原生项目

- **WHEN** 客户端请求某个 Agent 的原生项目第一页
- **THEN** 返回按最近活动倒序的项目页、`has_more` 与 `next_cursor`；使用该游标请求下一页时不重复上一页项目

#### Scenario: [agent-session-import/list-projects-unreadable] 存储不可读

- **WHEN** Agent 的会话存储目录不可读
- **THEN** 返回空项目页与可诊断错误，不抛出未处理异常

### Requirement: 原生会话发现与分页

对选定的原生项目，Daemon MUST 从该 CLI 的本机存储发现会话，按最近活动倒序返回，并支持不透明游标分页。会话 MUST 包含 id、标题、预览、创建/更新时间、最后用户消息时间与是否已导入；已导入会话 MUST 同时返回对应 AgentGo 会话 id。

#### Scenario: [agent-session-import/list-sessions] 分页列出原生会话

- **WHEN** 客户端请求某项目的会话第一页
- **THEN** 返回会话页与翻页游标；每项标题、时间与已导入标记来自本机存储/账本

#### Scenario: [agent-session-import/list-sessions-imported] 已导入标记

- **WHEN** 某原生会话已导入为 AgentGo 会话（账本记为其来源或当前原生会话）
- **THEN** 该会话 `imported=true` 并返回对应 AgentGo 会话 id，后续不可重复选择导入

### Requirement: 导入会话

Daemon MUST 把选中的原生会话导入为 AgentGo 会话：保留标题与时间，复制完整消息/工具调用到 durable 历史。导入 MUST NOT 绑定、resume、写入或占用原 CLI 会话：`native_context` 账本 MUST 只记录来源会话 id（`source_native_session_id`），`native_session_id` MUST 为空，`covered_through_seq` MUST 为 0。首次继续（第一条消息）MUST 新建原生会话（thread/session）并把完整导入历史作为上下文播种，MUST NOT 调用原会话的 resume；原 CLI 会话 MUST 保持独立、可同时继续使用。播种后账本 MUST 重绑到新原生会话并保留来源 id，之后按既有原生 resume 逻辑续跑新会话。原生项目路径存在时 MUST 复用或自动登记 AgentGo 项目；路径不存在时 MUST 仍允许导入历史，但不绑定项目。导入 MUST NOT 修改、移动或删除原生 CLI 文件。

#### Scenario: [agent-session-import/import-session] 导入历史并记录来源

- **WHEN** 客户端导入一条尚未导入的原生会话
- **THEN** Daemon 创建 AgentGo 会话并返回它；会话出现在会话列表与对应项目会话列表，历史消息可见，账本只记录来源 id 且没有可 resume 的原生会话，原始 CLI 文件不变

#### Scenario: [agent-session-import/first-turn-new-native] 首次继续新建原生会话

- **WHEN** 用户对导入会话发送第一条消息
- **THEN** Daemon 不 resume 来源会话，而是新建原生会话并播种完整导入历史；账本重绑到新原生会话，来源 id 保留

#### Scenario: [agent-session-import/import-while-source-active] 来源 CLI 会话被占用

- **WHEN** 来源会话仍在原 CLI 中打开时用户导入并发送消息
- **THEN** 导入与首次发送均成功；Daemon 不 attach 来源会话，原 CLI 会话不受影响

#### Scenario: [agent-session-import/import-session-project] 自动登记项目

- **WHEN** 导入的原生项目路径存在但尚未登记为 AgentGo 项目
- **THEN** Daemon 登记该项目并把导入会话绑定到它；项目导航可见该项目

#### Scenario: [agent-session-import/import-session-missing-path] 项目路径不存在

- **WHEN** 原生项目路径当前不存在
- **THEN** 导入成功且保留项目路径，但不绑定 AgentGo 项目；会话仍出现在会话列表

### Requirement: 导入幂等与删除边界

重复导入同一原生会话 MUST 返回既有 AgentGo 会话且不创建重复记录；首次继续把账本重绑到新原生会话后，按来源会话 id 再次导入 MUST 仍然命中既有会话。删除导入的 AgentGo 会话 MUST 只删除 AgentGo 数据与账本，MUST NOT 删除或修改原生 CLI 文件；删除后同一原生会话 MUST 再次可导入。

#### Scenario: [agent-session-import/duplicate-import] 重复导入

- **WHEN** 客户端再次导入已导入的原生会话
- **THEN** 返回既有会话（`created=false`），会话数量不变

#### Scenario: [agent-session-import/duplicate-import-after-bind] 重绑后仍幂等

- **WHEN** 导入会话已经发送过消息、账本已重绑到新建的原生会话，客户端再次导入原始会话
- **THEN** 按来源会话 id 命中同一 AgentGo 会话并返回 `created=false`，不创建重复会话；按新的原生会话 id 也不会产生第二条 AgentGo 会话

#### Scenario: [agent-session-import/delete-does-not-touch-native] 删除导入会话

- **WHEN** 用户删除一条导入的 AgentGo 会话
- **THEN** 原生 CLI 会话文件保持不变，刷新可导入列表后该原生会话重新标记为未导入

### Requirement: 导入校验与大小限制

Daemon MUST 只接受当前扫描结果中的 `agent_id`、`project_key` 与 `native_session_id`，拒绝未知来源、非法游标与任意路径。单个原生会话超过大小或行数上限时 MUST 拒绝并返回可诊断错误，MUST NOT 留下部分导入的会话。

#### Scenario: [agent-session-import/reject-unknown-source] 拒绝未知来源

- **WHEN** 客户端提交不属于当前扫描结果的 Agent、项目或会话 id，或非法游标
- **THEN** Daemon 返回可诊断错误且不创建会话

#### Scenario: [agent-session-import/session-too-large] 会话过大

- **WHEN** 原生会话超过大小或行数上限
- **THEN** Daemon 拒绝导入并返回 `session_too_large`，不创建部分历史

### Requirement: 导入历史会话的压缩感知

导入原生会话时，Daemon MUST 识别该 CLI 持久化的压缩记录，并在 durable 历史中与原生记录一致的顺序位置写入 `system/context_compaction` 行：有可识别摘要时 MUST 写入 `summary`，摘要不可解析时 MUST 只写压缩标记。导入 MUST 保留压缩前的全部历史消息；压缩记录自带的合成摘要消息 MUST NOT 再作为普通用户或助手消息重复导入。多次压缩 MUST 在各自原生位置记录，首次续聊与后续上下文重建 MUST 按既有压缩规则只投递最近一次压缩摘要与其后的消息。原生压缩记录缺失、不可读或格式无法识别时 MUST NOT 写入推测的压缩标记。导入 MUST NOT 修改原生 CLI 文件。

#### Scenario: [agent-session-import/import-compaction-markers] 导入已压缩会话保留标记与摘要

- **WHEN** 用户导入一个已由 CLI 压缩过的原生会话
- **THEN** 导入后的 durable 历史保留压缩前的完整消息，并在原生压缩位置包含带摘要的 `system/context_compaction` 行；摘要文本与原生压缩记录一致，原生文件不变

#### Scenario: [agent-session-import/import-compaction-latest] 多次压缩取最后一次重建

- **WHEN** 导入的原生会话包含多次压缩记录，用户首次继续该会话
- **THEN** durable 按顺序保留所有压缩标记，发送给模型的上下文只包含最近一次压缩的摘要与其后的消息

#### Scenario: [agent-session-import/import-compaction-missing-summary] 压缩记录缺少摘要

- **WHEN** 原生会话存在压缩记录但无法解析摘要
- **THEN** 导入写入无摘要的压缩标记；首次续聊按固定占位说明压缩历史，不重新投递压缩前消息

#### Scenario: [agent-session-import/import-compaction-unreadable] 原生压缩记录不可读

- **WHEN** 原生会话的压缩记录文件缺失、损坏或格式无法识别
- **THEN** 导入不写入压缩标记，按既有完整历史导入，不报错中断会话导入
