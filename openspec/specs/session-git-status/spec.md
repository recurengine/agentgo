# session-git-status Specification

## Purpose

定义会话工作区的 Git 状态基线、状态判定规则，以及 Session / MobileSession 快照中 Git 状态字段的携带与省略行为。

## Requirements

### Requirement: 工作区 Git 基线

项目会话创建时仍记录该会话创建时的分支与 HEAD commit；同一工作区内的展示状态 MUST 以该工作区现有会话中最早创建者的基线为准，所有会话 MUST 共用这一份基线，后创建的会话 MUST 继承工作区已有状态，不得各自按创建时间判定。基线 MUST 持久化到会话记录。最早会话被删除后工作区基线 MUST 顺延到剩余会话中最早创建者并让该工作区所有会话一起变化。非 Git 项目、detached HEAD 或基线解析失败时系统 MUST NOT 伪造基线，且 MUST NOT 阻断会话创建。

#### Scenario: [session-git-status/baseline-workspace] 工作区共用最早会话的基线

- **WHEN** 同一工作区先后创建两个会话，且第二个会话创建时 HEAD 已前进
- **THEN** 两个会话使用第一个会话的基线计算新增提交，并显示相同的分支、状态与提交数

#### Scenario: [session-git-status/baseline-inherit] 新会话继承工作区状态

- **WHEN** 工作区已有未合入提交后再创建一个会话
- **THEN** 新会话立即显示工作区已有的未合入状态与提交数，不因创建晚于这些提交而隐藏状态

#### Scenario: [session-git-status/baseline-shift] 最早会话删除后基线顺延

- **WHEN** 删除工作区中最早创建且持有当前基线的会话
- **THEN** 基线改为剩余会话中最早创建者，工作区所有会话一起按新基线刷新

#### Scenario: [session-git-status/baseline-non-git] 非 Git 不记录基线

- **WHEN** 会话绑定的项目不是 Git 仓库，或创建时基线解析失败
- **THEN** 会话正常创建，基线字段为空，不产生合并判定

### Requirement: 会话工作区 Git 状态判定

系统 MUST 为绑定 Git 项目的会话计算工作区状态，且只产生 `uncommitted` 与 `unmerged` 两种可展示状态。同一工作区在一次读取中的分支、状态、提交数与未提交计数 MUST 来自同一份工作区观察并写给该工作区的所有会话；不得因会话创建时间或缓存命中时间不同而不同。工作区存在除 `.agentgo/`、`.git/` 外的未提交变更时 MUST 返回 `uncommitted`，并优先于合并判定。无未提交变更时，仅当工作区共用基线以来存在新增提交、且当前分支 HEAD 未被任何其他本地分支或远程跟踪分支包含时 MUST 返回 `unmerged`。无新增提交、HEAD 已被任一其他本地或远程跟踪分支包含（已合并）、无基线可判定、detached HEAD、非 Git 工作区、目录不可用或探测失败时 MUST NOT 返回状态。合并判定 MUST NOT 执行 fetch、commit、merge 等写操作；判定 MUST 排除当前分支自身、任意 remote 的同名跟踪分支与 `refs/remotes/*/HEAD`。单个会话探测失败 MUST NOT 导致会话列表查询失败。

#### Scenario: [session-git-status/uncommitted] 未提交优先

- **WHEN** 会话工作区存在未提交的修改、新增或删除
- **THEN** 返回 `uncommitted`，无论基线以来是否有提交或是否已合并

#### Scenario: [session-git-status/internal-paths-ignored] 内部路径不计入变更

- **WHEN** 工作区只有 `.agentgo/` 或 `.git/` 下的变化
- **THEN** 不返回 `uncommitted`

#### Scenario: [session-git-status/no-new-commits] 无新增提交不产生状态

- **WHEN** 工作区干净，且工作区共用基线以来没有新增提交
- **THEN** 不返回状态，即使仓库中其他分支存在未合并提交

#### Scenario: [session-git-status/unmerged] 已提交未合入其他分支

- **WHEN** 工作区干净，基线以来有新增提交，且当前分支 HEAD 未被任何其他本地或远程跟踪分支包含
- **THEN** 返回 `unmerged`，并携带当前分支与新增提交数

#### Scenario: [session-git-status/merged-no-indicator] 已合入本地分支不显示

- **WHEN** 工作区干净，工作区共用基线以来有新增提交，且 HEAD 已被另一个本地分支包含
- **THEN** 不返回状态

#### Scenario: [session-git-status/merged-remote-tracking-no-indicator] 已合入远程跟踪分支不显示

- **WHEN** 工作区干净，工作区共用基线以来有新增提交，且 HEAD 已被一个远程跟踪分支（如 `refs/remotes/origin/main`）包含
- **THEN** 不返回状态，且判定不要求网络 fetch

#### Scenario: [session-git-status/merged-excludes-same-branch] 同名分支不算合并

- **WHEN** 当前分支 `feature/x` 的 HEAD 只被 `refs/heads/feature/x`、`refs/remotes/*/feature/x` 或 `refs/remotes/*/HEAD` 包含
- **THEN** 不视为已合并，仍返回 `unmerged`

#### Scenario: [session-git-status/detached] detached HEAD 只判定未提交

- **WHEN** 工作区处于 detached HEAD
- **THEN** 有未提交变更时返回 `uncommitted`，干净时不返回状态

#### Scenario: [session-git-status/non-git] 非 Git 不产生状态

- **WHEN** 会话工作区不是 Git 仓库
- **THEN** 不返回状态，且不报错

#### Scenario: [session-git-status/probe-failure] 探测失败不影响列表

- **WHEN** 会话工作区目录被删除、不可读或 Git 命令失败
- **THEN** 该会话不返回状态，会话列表查询仍成功返回其他会话

### Requirement: 会话快照携带 Git 状态

Daemon 的 `ListSessions`、`ListProjectSessions`、`GetSession`、`CreateProjectSession`、`SetSessionTitle` 与 `SetSessionAgent` 返回的 `Session` 在状态可判定时 MUST 携带 `git_status`，不可判定时 MUST 省略。`session.updated` 事件 payload MUST NOT 携带 `git_status`；客户端 MUST NOT 因事件快照省略该字段而清除已有状态，列表全量读取是状态权威。

#### Scenario: [session-git-status/list-sessions] 桌面列表与详情携带状态

- **WHEN** 会话工作区返回 `uncommitted` 或 `unmerged`，客户端调用 `ListSessions`、`ListProjectSessions` 或 `GetSession`
- **THEN** 响应中的会话携带对应 `git_status`

#### Scenario: [session-git-status/event-payload-omits-status] 事件省略运行时状态

- **WHEN** Daemon 发出 `session.updated` durable 事件
- **THEN** payload 中的会话快照不包含 `git_status`

#### Scenario: [session-git-status/no-status-omitted] 无状态时省略字段

- **WHEN** 会话非 Git、无新增提交或已合并
- **THEN** 会话快照不包含 `git_status`，客户端按无标识处理

### Requirement: 移动中继会话快照携带 Git 状态

移动中继的 `list_sessions`、`list_project_sessions`、`get_session`、`set_session_title`、`set_session_agent` 与 `create_project_session` 返回的 `MobileSession`，以及 `list_session_changes` 中每个会话快照，MUST 在状态可判定时携带 `gitStatus`，不可判定时 MUST 省略。系统 MUST NOT 为此新增 RPC 或移动中继方法。

#### Scenario: [session-git-status/mobile-list] 移动列表与详情携带状态

- **WHEN** 手机请求 `list_sessions`、`list_project_sessions` 或 `get_session`
- **THEN** 响应中的 MobileSession 在可判定时携带 `gitStatus`

#### Scenario: [session-git-status/mobile-catalog] 增量快照携带状态

- **WHEN** 手机通过 `list_session_changes` 增量同步会话目录
- **THEN** 每个会话快照在可判定时携带 `gitStatus`，删除墓碑与分页游标语义不变

### Requirement: 会话工作区当前分支

Daemon 的 `ListSessions`、`ListProjectSessions`、`GetSession`、`CreateProjectSession`、`SetSessionTitle` 与 `SetSessionAgent` 返回的 `Session` 在会话绑定 Git 项目且工作区当前 HEAD 分支可解析时 MUST 携带 `git_branch`。分支 MUST 来自会话工作区当前 HEAD，MUST NOT 使用项目根目录分支或创建基线替代；detached HEAD、非 Git、无项目绑定、目录不可用或探测失败时 MUST 省略。`git_branch` 与 `git_status` MUST 来自同一次工作区探测，`git_status` 的携带与省略规则不变。`session.updated` 事件 payload MUST NOT 携带 `git_branch`；客户端 MUST NOT 因事件或动作响应省略该字段而清除已获取的分支，全量列表读取是权威。单个会话探测失败 MUST NOT 导致列表查询失败。

#### Scenario: [session-git-status/workspace-branch] 干净工作区携带分支

- **WHEN** 会话绑定 Git 项目、工作区干净且位于分支 `feature/x`
- **THEN** `ListSessions` 与 `GetSession` 返回的会话包含 `git_branch = feature/x`，且不包含 `git_status`

#### Scenario: [session-git-status/workspace-branch-updates] 切换分支后刷新

- **WHEN** 会话工作区从 `feature/x` 切换到 `feature/y` 并再次读取列表或详情
- **THEN** 返回的 `git_branch` 为 `feature/y`

#### Scenario: [session-git-status/workspace-branch-omitted] 无法解析分支时省略

- **WHEN** 会话工作区处于 detached HEAD、不是 Git 仓库、目录不可用，或会话未绑定项目
- **THEN** 响应不包含 `git_branch`，会话列表查询仍成功返回

#### Scenario: [session-git-status/workspace-branch-event-omitted] 事件省略与客户端保留

- **WHEN** Daemon 发出 `session.updated` durable 事件，或会话动作响应缺少 `git_branch`
- **THEN** 事件 payload 不包含 `git_branch`；客户端保留上一次全量读取的分支，直到下一次全量列表读取按新快照更新或清除

### Requirement: 移动中继会话快照携带当前分支

移动中继的 `list_sessions`、`list_project_sessions`、`get_session`、`set_session_title`、`set_session_agent` 与 `create_project_session` 返回的 `MobileSession`，以及 `list_session_changes` 中每个会话快照，MUST 在会话工作区当前 HEAD 分支可解析时携带 `gitBranch`，不可解析时 MUST 省略。分支 MUST 来自会话工作区当前 HEAD，MUST NOT 使用项目根目录分支或创建基线替代。系统 MUST NOT 为此新增 RPC 或移动中继方法，MUST 复用既有 sealed Session 编码；Go 服务端 MUST NOT 解析或依赖该字段。

#### Scenario: [session-git-status/mobile-workspace-branch] 移动列表与详情携带分支

- **WHEN** 手机请求 `list_sessions`、`list_project_sessions` 或 `get_session`
- **THEN** 响应中的 MobileSession 在分支可解析时携带 `gitBranch`，与是否有 `gitStatus` 无关

#### Scenario: [session-git-status/mobile-workspace-branch-catalog] 增量快照携带分支

- **WHEN** 手机通过 `list_session_changes` 增量同步会话目录
- **THEN** 每个会话快照在分支可解析时携带 `gitBranch`，删除墓碑与分页游标语义不变
