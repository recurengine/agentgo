# projects-workspaces Specification

## Purpose

定义本地项目登记、Git 分支/worktree 读取与创建、项目绑定会话，以及桌面端按项目组织会话与分支/worktree 的外部行为。

## Requirements

### Requirement: 项目登记与持久化

Daemon MUST 允许登记存在的本地目录，记录稳定项目标识、名称、路径与当前分支；重复登记同一路径 MUST 返回既有项目。不存在或非目录的路径 MUST 被拒绝，且不得产生项目记录。项目详情 MUST 标明该目录当前是否为 Git 仓库，且该状态 MUST 按当前目录实时判定，MUST NOT 因登记时的状态而固化。

#### Scenario: [projects-workspaces/add-project] 登记本地项目

- **WHEN** 用户提交一个存在的本地目录
- **THEN** Daemon 返回项目标识、名称与路径，Git 项目还返回当前分支，并在重启后仍可查询

#### Scenario: [projects-workspaces/add-project-non-git] 登记非 Git 目录

- **WHEN** 用户提交一个存在且不是 Git 仓库的本地目录
- **THEN** Daemon 登记成功并标明该项目不是 Git 仓库，当前分支为空，分支数与 worktree 数为 0

#### Scenario: [projects-workspaces/add-project-git-status] Git 状态实时判定

- **WHEN** 已登记的非 Git 目录之后被初始化为 Git 仓库
- **THEN** 再次读取项目详情时标明该项目是 Git 仓库，并按 Git 项目返回分支信息

#### Scenario: [projects-workspaces/add-project-invalid] 拒绝无效路径

- **WHEN** 用户提交不存在或不是目录的路径
- **THEN** 登记失败并返回可诊断错误，不产生项目记录

### Requirement: 项目列表与详情

桌面端 MUST 展示项目列表；项目详情 MUST 固定展示名称、路径与会话数。Git 项目 MUST 额外展示当前分支、分支数与 worktree 数；非 Git 项目 MUST NOT 展示当前分支、分支数与 worktree 数。项目列表与详情 MUST 来自 Daemon 的持久化项目记录。

#### Scenario: [projects-workspaces/project-detail] 项目头部信息

- **WHEN** 用户打开一个已登记的 Git 项目
- **THEN** 头部展示名称、路径、当前分支以及会话/分支/worktree 数量

#### Scenario: [projects-workspaces/project-detail-non-git] 非 Git 项目头部信息

- **WHEN** 用户打开一个已登记的非 Git 项目
- **THEN** 头部展示名称、路径与会话数量，不展示当前分支、分支数与 worktree 数

### Requirement: 分支与 Worktree

Daemon MUST 读取 Git 项目的本地分支与 worktree，非 Git 项目 MUST 返回空的分支列表与空的 worktree 列表。Daemon MUST 能基于现有分支或新分支为 Git 项目创建 worktree，非 Git 项目 MUST 拒绝创建 worktree。新分支名中的 `/` MUST 映射为 `-` 形成默认 worktree 名称；目标 worktree 已存在、分支非法或 Git 失败时 MUST 返回错误且不覆盖既有目录。

#### Scenario: [projects-workspaces/list-refs] 读取分支与 worktree

- **WHEN** 用户打开 Git 项目的「分支与 Worktree」标签
- **THEN** 展示本地分支、当前分支标记与已有 worktree 路径

#### Scenario: [projects-workspaces/list-refs-non-git] 非 Git 项目没有分支与 worktree

- **WHEN** 客户端读取非 Git 项目的分支或 worktree
- **THEN** Daemon 返回空列表，不产生 Git 调用错误

#### Scenario: [projects-workspaces/create-worktree] 创建新分支 worktree

- **WHEN** 用户为 Git 项目选择基础分支、输入新分支名与 worktree 名称
- **THEN** Daemon 创建对应 Git worktree 并返回其路径，后续会话在该路径执行

#### Scenario: [projects-workspaces/create-worktree-non-git] 非 Git 项目拒绝创建 worktree

- **WHEN** 客户端请求为非 Git 项目创建 worktree
- **THEN** Daemon 返回可诊断错误，且不创建目录或会话

### Requirement: 项目绑定会话

从项目创建的会话 MUST 绑定项目与工作区路径；Git 项目在分支与 worktree 参数都为空时 MUST 在项目根目录运行，非 Git 项目 MUST 在项目目录运行。非 Git 项目携带分支或 worktree 参数时 MUST 被拒绝。会话历史、事件与权限语义 MUST 与普通会话一致。按项目查询时 MUST 只返回该项目会话。

#### Scenario: [projects-workspaces/create-session] 在 worktree 发起会话

- **WHEN** 用户为 Git 项目选择基础分支、新分支/Worktree 名称与 Agent 发起会话
- **THEN** Daemon 创建绑定该项目的会话，worker 在对应 worktree 目录运行

#### Scenario: [projects-workspaces/create-session-project-root] 在项目根目录发起会话

- **WHEN** 客户端为 Git 项目创建会话且新分支与 worktree 名称都为空
- **THEN** Daemon 创建绑定该项目的会话，其工作区路径为项目根目录

#### Scenario: [projects-workspaces/create-session-non-git] 在非 Git 项目目录发起会话

- **WHEN** 客户端为非 Git 项目创建会话且分支与 worktree 参数为空
- **THEN** Daemon 创建绑定该项目的会话，其工作区路径为项目目录

#### Scenario: [projects-workspaces/project-sessions] 项目会话过滤

- **WHEN** 用户查看项目会话标签
- **THEN** 只展示属于该项目的会话，按最后用户消息时间倒序平铺展示，不分组、不提供状态筛选控件

### Requirement: 桌面项目页面

桌面端项目页 MUST 提供项目列表、固定项目头部与标签页；Git 项目的标签 MUST 为 会话/分支与 Worktree，非 Git 项目 MUST NOT 展示「分支与 Worktree」标签。固定项目头部 MUST 提供「发起会话」按钮，点击 MUST 打开模态对话框展示发起会话表单，主内容区 MUST NOT 展示内联的发起会话表单。Git 项目对话框字段顺序 MUST 为 Agent、基于分支、同步创建新分支和 Worktree、新分支、Worktree 名称；开关打开时新分支与 Worktree 名称 MUST 可见且新分支必填，开关关闭时二者 MUST 隐藏且基于分支 MUST 不可编辑。Git 项目对话框 MUST NOT 展示「基于当前分支或新分支创建 worktree 会话」副标题。非 Git 项目对话框 MUST 只展示 Agent。Agent MUST 只展示名称。确认提交 MUST 创建项目会话，成功后 MUST 关闭对话框并打开新会话；取消或关闭对话框 MUST NOT 创建会话。项目列表栏 MUST 在列表项上方、列表栏顶部右侧固定提供仅图标 `+` 按钮（MUST NOT 位于窗口顶栏、MUST NOT 随列表滚动），点击 MUST 打开系统原生目录选择器；选中目录后 MUST 通过现有项目登记流程添加并选中该项目。主内容区 MUST NOT 提供手工路径输入或添加项目表单。未选中任何项目（包括尚无项目）时，主内容区 MUST 展示「请选择项目」。项目页 MUST NOT 伪造分支、worktree 或会话数据。

#### Scenario: [projects-workspaces/desktop-project-page] 项目页面与标签

- **WHEN** 用户打开项目页并选择 Git 项目
- **THEN** 列表栏展示项目，主内容区展示固定头部与 会话/分支与 Worktree 两个标签，标签内容来自 Daemon

#### Scenario: [projects-workspaces/desktop-project-page-non-git] 非 Git 项目页面

- **WHEN** 用户打开项目页并选择非 Git 项目
- **THEN** 项目头部不展示分支信息与分支/worktree 计数，标签仅为 会话

#### Scenario: [projects-workspaces/desktop-project-picker] 通过目录选择器添加项目

- **WHEN** 用户在项目列表栏顶部右侧点击 `+` 图标按钮并在系统目录选择器中选择一个本地目录
- **THEN** 桌面端登记并选中该项目，主内容区展示该项目的头部与标签

#### Scenario: [projects-workspaces/desktop-project-picker-cancel] 取消目录选择

- **WHEN** 用户在系统目录选择器中取消选择
- **THEN** 桌面端不发起项目登记，当前项目列表与选中状态保持不变

#### Scenario: [projects-workspaces/desktop-project-empty] 未选择项目空态

- **WHEN** 尚无项目或未选中任何项目
- **THEN** 主内容区展示「请选择项目」，且不展示手工添加项目表单

#### Scenario: [projects-workspaces/desktop-project-session-dialog] 打开发起会话对话框

- **WHEN** 用户在已选中 Git 项目的项目页点击固定项目头部的「发起会话」
- **THEN** 打开模态对话框，按 Agent、基于分支、同步创建新分支和 Worktree、新分支、Worktree 名称 顺序展示字段，开关默认为打开，不展示「基于当前分支或新分支创建 worktree 会话」副标题，且主内容区不出现内联的发起会话表单

#### Scenario: [projects-workspaces/desktop-project-session-dialog-sync] 切换同步创建开关

- **WHEN** 用户关闭或重新打开「同步创建新分支和 Worktree」开关
- **THEN** 关闭时新分支与 Worktree 名称隐藏、基于分支不可编辑并显示当前分支、已输入的分支值被清空；打开时新分支与 Worktree 名称重新显示、基于分支可选

#### Scenario: [projects-workspaces/desktop-project-session-dialog-non-git] 非 Git 项目对话框

- **WHEN** 用户在非 Git 项目的项目页点击「发起会话」
- **THEN** 对话框只展示 Agent，不展示基于分支、开关、新分支、Worktree 名称或说明文案

#### Scenario: [projects-workspaces/desktop-project-session-submit] 在对话框中发起会话

- **WHEN** 用户在开关打开时确认基于分支、新分支、Worktree 名称与 Agent
- **THEN** 桌面端创建项目会话，关闭对话框并打开新会话

#### Scenario: [projects-workspaces/desktop-project-session-submit-root] 在当前分支发起会话

- **WHEN** 用户关闭开关或项目不是 Git 仓库，并确认 Agent 后提交
- **THEN** 桌面端在不携带新分支与 worktree 参数的情况下创建会话，会话在项目目录运行

#### Scenario: [projects-workspaces/desktop-project-session-cancel] 取消发起会话

- **WHEN** 用户取消、关闭对话框或点击遮罩
- **THEN** 不创建会话，对话框关闭，项目页保持

### Requirement: 项目会话对话框分支刷新

打开 Git 项目的会话对话框时，桌面端 MUST 先从 Daemon 重新获取该项目的最新分支列表，再展示对话框；「基于分支」MUST 使用最新列表渲染，并默认选中最新列表中的当前分支。刷新失败时 MUST 保留已有分支列表并仍然打开对话框，同时在对话框内展示错误提示。非 Git 项目 MUST 跳过分支刷新。在「发起会话」对话框内切换项目时 MUST 按新项目重新刷新分支并重置新分支/worktree 输入。

#### Scenario: [projects-workspaces/desktop-project-session-branch-refresh] 打开发起会话对话框时刷新分支

- **WHEN** 用户在项目页点击「发起会话」，且 Daemon 返回的分支列表与页面已缓存的分支列表不同
- **THEN** 对话框展示 Daemon 最新返回的分支列表，且「基于分支」默认选中最新列表中的当前分支

#### Scenario: [projects-workspaces/desktop-project-session-branch-refresh-failure] 刷新分支失败时仍可发起会话

- **WHEN** 用户点击「发起会话」时 Daemon 获取分支列表失败
- **THEN** 对话框仍打开，展示已缓存的分支列表，并在对话框内展示错误提示

#### Scenario: [projects-workspaces/desktop-project-session-non-git-open] 非 Git 项目不刷新分支

- **WHEN** 用户为非 Git 项目打开会话对话框
- **THEN** 桌面端不请求分支列表，直接展示仅包含 Agent 的表单

#### Scenario: [projects-workspaces/desktop-project-session-project-switch] 发起会话切换项目时刷新

- **WHEN** 用户在「发起会话」对话框中选择另一个 Git 项目
- **THEN** 桌面端重新获取该项目的分支列表，基于分支默认选中该项目的当前分支，并清空已输入的新分支与 Worktree 名称

### Requirement: 项目路径可用性

已登记项目在本地路径不存在或不可访问时 MUST 继续保留在项目列表与持久化记录中，MUST NOT 自动移除。项目列表 MUST 标明是否可用及不可用原因类别；不可用项目的分支/worktree MUST 返回空列表，创建会话或 worktree MUST 被拒绝并返回可诊断错误。路径恢复后 MUST 在下一次读取时自动恢复可用状态。

#### Scenario: [projects-workspaces/project-path-unavailable] 路径不存在时保留项目

- **WHEN** 已登记项目的本地目录被删除后，客户端读取项目列表与详情
- **THEN** 项目仍出现在列表中，详情标明不可用且原因为路径不存在（`not_found`），该项目不是 Git 项目、分支数与 worktree 数为 0，已有关联会话仍可按项目查询

#### Scenario: [projects-workspaces/project-path-not-directory] 路径不再是目录

- **WHEN** 已登记项目的路径被替换为普通文件
- **THEN** 项目详情标明不可用且原因为路径不是目录（`not_directory`），项目不会被移除

#### Scenario: [projects-workspaces/project-path-restored] 路径恢复后自动可用

- **WHEN** 不可用项目的本地路径重新出现并可访问
- **THEN** 下一次读取项目详情时 `available` 变为 true，并按当前目录重新判定是否为 Git 项目及分支/worktree 信息

#### Scenario: [projects-workspaces/create-session-unavailable] 不可用项目拒绝创建会话

- **WHEN** 客户端为不可用项目创建会话或 worktree
- **THEN** Daemon 返回可诊断错误，且不创建会话记录或 worktree 目录

#### Scenario: [projects-workspaces/project-list-unavailable-marker] 桌面项目列表标记不可用项目

- **WHEN** 桌面端项目列表中存在路径不可用的项目
- **THEN** 项目仍保留在列表中，并显示路径不存在或不可访问的标记，MUST NOT 自动移除

#### Scenario: [projects-workspaces/project-detail-unavailable] 桌面不可用项目页

- **WHEN** 用户打开一个路径不可用的项目
- **THEN** 项目头部与历史会话仍展示，分支/Worktree 相关标签与信息隐藏，「发起会话」禁用；主内容区 MUST NOT 展示额外的不可用说明文案

#### Scenario: [projects-workspaces/desktop-project-session-dialog-unavailable] 不可用项目的会话弹窗

- **WHEN** 项目页与会话弹窗解析到不可用项目
- **THEN** 弹窗展示路径不可用提示且提交按钮不可用；切换到可用项目后恢复可提交状态

### Requirement: 项目删除与资源范围

已登记项目 MUST 支持显式删除并移除项目登记。删除选项 MUST 独立控制：是否删除本地项目目录，是否删除 Daemon 创建的 worktree、项目会话及其历史。未删除资源时，项目会话 MUST 保留并解除项目关联。存在正在运行或等待权限的会话时 MUST 拒绝删除且不修改任何内容。

#### Scenario: [projects-workspaces/delete-project-keep] 仅移除项目登记

- **WHEN** 用户删除项目且不勾选删除本地目录与 AgentGo 关联资源
- **THEN** 项目登记被移除，本地目录、Daemon worktree、会话历史保留；项目会话仍可读取，`project_id` 清空、`project_path` 保留

#### Scenario: [projects-workspaces/delete-project-directory-only] 只删除本地目录

- **WHEN** 用户删除项目并只勾选删除本地项目目录
- **THEN** 项目登记与本地目录被删除；Daemon worktree、会话历史保留并解除项目关联

#### Scenario: [projects-workspaces/delete-project-resources-only] 只删除 AgentGo 关联资源

- **WHEN** 用户删除项目并只勾选删除 AgentGo 关联资源
- **THEN** 项目登记、Daemon 创建的 worktree、项目会话及其 turns/events/native 记录被删除；本地项目目录保留

#### Scenario: [projects-workspaces/delete-project-purge] 同时删除目录与关联资源

- **WHEN** 用户删除项目并同时勾选删除本地目录与 AgentGo 关联资源
- **THEN** 项目登记、本地目录、Daemon worktree、项目会话及其历史全部被删除

#### Scenario: [projects-workspaces/delete-project-active-session] 运行中会话拒绝删除

- **WHEN** 项目存在正在运行或等待权限的会话，用户尝试删除项目
- **THEN** Daemon 拒绝删除并返回可诊断错误，项目、目录、worktree、会话与关联均保持不变

#### Scenario: [projects-workspaces/delete-project-worktree-scope] 只删除 Daemon worktree

- **WHEN** 用户勾选删除 AgentGo 关联资源
- **THEN** 只删除 `<AGENTGO_HOME>/worktrees/<projectId>` 下的 Daemon 创建 worktree；用户自行创建或位于其他路径的 worktree 不被删除

#### Scenario: [projects-workspaces/delete-project-stale-status] 过期状态不阻塞删除

- **WHEN** 会话在数据库中仍标记为 running/pending，但没有任何 live turn、worker 或待处理权限
- **THEN** 删除项目可以继续，不被过期状态阻塞

#### Scenario: [projects-workspaces/delete-project-unsafe-path] 不安全路径拒绝删除目录

- **WHEN** 用户勾选删除本地项目目录，但路径是文件系统根、用户 home、AGENTGO_HOME 或其重叠路径、嵌套的另一个已登记项目、symlink 或非目录
- **THEN** Daemon 拒绝删除并返回可诊断错误，不删除目录、项目、worktree 或会话

#### Scenario: [projects-workspaces/delete-project-missing-path] 路径已缺失

- **WHEN** 用户勾选删除本地项目目录，但该目录已经不存在
- **THEN** Daemon 视为目录已删除并继续完成删除，返回 warning；项目登记与勾选的其他资源按选项处理

### Requirement: 桌面项目删除入口

桌面端每个项目列表项 MUST 提供 `…` 菜单与「移除项目」入口；确认弹窗 MUST 提供两个默认关闭的独立开关，分别控制删除本地项目目录与删除 AgentGo 关联资源。弹窗 MUST NOT 展示额外的组合摘要文案，各开关 MUST 说明其删除范围。确认 MUST 调用删除接口；取消、关闭或遮罩 MUST NOT 删除。成功后 MUST 移除项目并选择下一个项目或展示「请选择项目」。失败 MUST 保留弹窗并展示错误。该入口 MUST NOT 位于项目页内容区。

#### Scenario: [projects-workspaces/desktop-project-delete-menu] 打开移除项目入口

- **WHEN** 用户在项目列表项点击 `…` 菜单
- **THEN** 展示「移除项目」菜单项；点击后打开确认弹窗；未确认前不删除任何内容

#### Scenario: [projects-workspaces/desktop-project-delete-options] 两个删除开关

- **WHEN** 用户在确认弹窗中切换「删除本地项目目录」与「删除 AgentGo 关联资源」
- **THEN** 两个开关默认均关闭且相互独立；不展示额外组合摘要；提交时分别传递对应选项，确认按钮文案随组合更新

#### Scenario: [projects-workspaces/desktop-project-delete-busy] 删除失败保留弹窗

- **WHEN** Daemon 因运行中会话、路径不安全或其他原因拒绝删除
- **THEN** 确认弹窗保持打开并展示错误，项目、目录与关联资源保持不变

#### Scenario: [projects-workspaces/desktop-project-delete-selection] 删除后的项目选择

- **WHEN** 用户成功删除当前选中的项目
- **THEN** 桌面端选中下一个剩余项目；没有剩余项目时展示「请选择项目」，并清理该项目详情与会话选择

### Requirement: 新建会话项目选择器按最近选择排序

桌面端与移动端的新建会话项目选择器 MUST 优先列出用户最近选择过的项目，越近越靠前；从未被选择过的项目 MUST 保持原有相对顺序。用户在选择器中切换到另一个项目时 MUST 立即记为一次最近选择并由 Daemon 持久化，不要求随后创建会话；关闭或取消对话框 MUST NOT 撤销该记录。打开对话框、默认选中项目、选择当前项目、在项目页操作项目以及创建会话 MUST NOT 记为一次选择。选择记录 MUST 在同一 Daemon 的各客户端间共享，重启后保留，并在项目移除后消失。排序 MUST 只影响新建会话选择器；项目页、侧栏顺序和打开对话框时默认选中的项目 MUST 保持不变。记录失败 MUST NOT 阻碍项目切换或会话创建，也 MUST NOT 向用户展示错误。

#### Scenario: [projects-workspaces/new-session-project-recency-order] 按最近选择排列项目

- **WHEN** 用户打开新建会话并展开项目选择器
- **THEN** 最近选择过的项目按选择时间由近到远排列在前，从未选择过的项目按原有相对顺序排列在后

#### Scenario: [projects-workspaces/new-session-project-recency-persist] 选择记录持久保留并共享

- **WHEN** 用户在某一客户端选择另一个项目，随后关闭或取消对话框，重新打开对话框、重连另一客户端或重启 Daemon
- **THEN** 该项目仍被视为最近选择并排在前面；连续快速选择时后一次选择排在前一次之前；项目移除后不再出现其选择记录

#### Scenario: [projects-workspaces/new-session-project-recency-select] 切换项目立即重排且不改变其他行为

- **WHEN** 用户在新建会话选择器中切换到另一个项目
- **THEN** 当前选择器立即将该项目的选项移到最前，之前选中的项目紧接其后，默认选中项目不变，项目页与侧栏顺序不变

#### Scenario: [projects-workspaces/new-session-project-recency-failure] 记录失败不阻碍会话创建

- **WHEN** 选择项目后保存最近选择失败
- **THEN** 项目切换和随后创建会话仍正常完成，界面不展示该记录失败

### Requirement: 项目内打开会话详情

桌面端从项目的会话列表打开已有会话时 MUST 保留项目导航、左侧项目列表与所选项目，仅将右侧切换为完整会话详情，默认显示聊天。详情顶部 MUST 提供返回按钮，允许用户从聊天、变更或文件页回到刚才的项目会话列表和滚动位置。直接选择其他项目 MUST 显示对应项目内容。普通会话导航 MUST NOT 显示项目返回按钮。

#### Scenario: [projects-workspaces/desktop-project-session-back] 从会话详情返回原项目

- **WHEN** 用户从项目会话列表打开一个会话，查看文件后点击返回
- **THEN** 打开期间项目列表仍可用，返回时恢复原项目的会话列表和滚动位置，保留该会话草稿

#### Scenario: [projects-workspaces/desktop-project-session-exit] 切换项目或导航

- **WHEN** 用户在项目内会话详情选择另一个项目或切到全局会话导航
- **THEN** 右侧显示所选项目或普通会话详情，先前的项目返回入口消失
