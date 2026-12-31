# session-preferences Specification

## Purpose

定义项目维度的会话配置、上次选择与新建会话解析。

## Requirements

### Requirement: 项目保存会话默认与上次选择

Daemon MUST 按项目保存两份独立的会话选择：项目默认与上次显式选择。字段包括 Agent、安全模式、模型供应商、模型和思考强度；每项 MUST 可单独设置、替换或清空，未设置与清空等价。模型供应商和模型 MUST 作为匹配的一组约束。删除项目时 MUST 删除其选择记录。项目间 MUST 互不影响。

#### Scenario: [session-preferences/clear-default] 清空单项默认

- **WHEN** 项目默认只清空了模型，其他默认仍保留
- **THEN** 新会话的模型使用上次选择，其他字段继续使用各自保留的项目默认

#### Scenario: [session-preferences/project-isolation] 项目互不影响

- **WHEN** 用户在同一 Daemon 的两个项目分别设置不同默认和上次选择
- **THEN** 两个项目的新会话分别使用各自的记录

### Requirement: 新会话按优先级解析配置

Daemon MUST 在创建项目会话时按 Agent → 安全模式 → 供应商/模型 → 强度的顺序逐项解析，优先级为项目默认、上次选择、现有系统默认。候选 MUST 对已选 Agent、供应商和模型当前可用，失效、未安装或未授权的值 MUST NOT 被采用。供应商与模型 MUST 成组匹配，MUST NOT 用另一供应商或另一 Agent 的模型补位；没有可用模型时 MUST 沿用现有未选择/发送门禁行为，MUST NOT 静默替换模型。失效的安全模式 MUST NOT 回退到更宽松的候选，无法安全回退时使用 Agent 内置默认模式。最终配置 MUST 在创建时写入新会话，已有会话 MUST NOT 被后续配置变化改写。

#### Scenario: [session-preferences/default-over-last] 默认优先于上次选择

- **WHEN** 项目默认模型为 B，上次选择为 A，用户新建会话且未显式选择模型
- **THEN** 新会话初始模型为 B

#### Scenario: [session-preferences/fallback-cleared] 清空默认后回退上次选择

- **WHEN** 用户清空项目默认模型后新建会话，且上次成功选择了模型 A
- **THEN** 新会话初始模型为 A，而不是系统默认模型

#### Scenario: [session-preferences/invalid-skip] 失效候选逐项跳过

- **WHEN** 项目默认 Agent 已不可用而上次选择有效
- **THEN** 新会话使用上次选择的 Agent，其余字段仍按各自优先级独立解析

#### Scenario: [session-preferences/no-cross-provider] 不跨供应商补位

- **WHEN** 项目默认供应商没有可用模型而另一供应商有可用模型
- **THEN** Daemon 不把另一供应商的模型当作该默认供应商的模型，回退只在完整候选中进行

#### Scenario: [session-preferences/mode-no-escalation] 安全模式不因回退放宽

- **WHEN** 项目默认安全模式已不受当前 Agent 支持
- **THEN** 新会话使用该 Agent 的内置默认模式，不采用可能更宽松的上次模式

#### Scenario: [session-preferences/existing-unaffected] 不影响已有会话

- **WHEN** 项目默认改变
- **THEN** 已有会话的 Agent、模式、模型和强度保持原值

### Requirement: 只记录显式且成功的选择

会话创建解析出的初始值 MUST NOT 更新上次选择。用户在项目中显式切换 Agent、模式、模型/供应商或强度且操作成功后，Daemon MUST 只记录这次实际选择的字段；失败、自动回退和因模型能力裁剪出的强度 MUST NOT 写入记录。修改项目默认 MUST NOT 改写上次选择。

#### Scenario: [session-preferences/record-model-only] 切模型不顺带记录强度

- **WHEN** 用户显式切换模型，客户端为适配能力顺带调整了强度
- **THEN** 项目上次模型与供应商更新，上次强度保持原值

#### Scenario: [session-preferences/auto-fallback-not-recorded] 自动回退不记录

- **WHEN** 当前模型失效，客户端自动选择首个可用模型
- **THEN** 项目上次模型不被自动回退覆盖

### Requirement: 两端提供项目配置与新建预选

移动端和桌面端项目页 MUST 提供配置入口，可逐项查看、设置和清除项目默认，并显示当前不适用的已保存值。新建项目会话 MUST 预选解析后的 Agent；用户在该流程中主动改选 Agent 才更新上次 Agent。创建后会话页 MUST 显示实际写入的模式、模型和强度。两端 MUST 共用 Daemon 的解析结果，不沿用当前会话或上一个项目的残留选择。

#### Scenario: [session-preferences/mobile-settings] 移动端配置并清除默认

- **WHEN** 用户在移动端项目页打开配置并清除某一项默认
- **THEN** 该行显示跟随上次选择，其他默认保持不变

#### Scenario: [session-preferences/new-session-project] 新会话按项目预选

- **WHEN** 用户从项目页或有项目的新聊天发起会话
- **THEN** 对话框按下一次解析结果预选 Agent，创建后的会话使用同一项目解析出的模式和模型配置
### Requirement: 同步创建分支和 Worktree 的项目选择

Git 项目的会话配置 MUST 包含「同步创建新分支和 Worktree」开关；未配置或清除表示跟随上次显式选择，仍无记录时 MUST 开启。非 Git 项目 MUST 不显示该配置，也不记录选择。

新建项目会话对话框打开或切换项目时 MUST 按项目默认、上次选择、开启解析初始开关；用户手动切换后 MUST NOT 被迟到的解析结果覆盖。只有用户主动切换并且会话创建成功时，Daemon MUST 记录实际开关值；沿用解析结果、取消或创建失败 MUST NOT 写入上次选择。切换项目 MUST 重置并按新项目重新解析，不沿用上一个项目的开关。

#### Scenario: [session-preferences/worktree-default-false] 默认关闭优先

- **WHEN** 项目默认关闭同步创建，上次选择为开启
- **THEN** 新会话对话框初始关闭该开关

#### Scenario: [session-preferences/worktree-clear-fallback] 清空后回退上次选择

- **WHEN** 用户清空该项目的开关默认值，且上次显式关闭过该开关
- **THEN** 新会话对话框初始关闭；从未选择过时为开启

#### Scenario: [session-preferences/worktree-explicit-record] 仅记录显式成功选择

- **WHEN** 用户主动切换开关并成功创建 Git 项目会话
- **THEN** 项目上次选择记录该值；直接使用解析结果创建时不更新记录

#### Scenario: [session-preferences/worktree-non-git] 非 Git 不适用

- **WHEN** 项目不是 Git 仓库
- **THEN** 项目配置页不显示该项，新的非 Git 会话也不记录它
