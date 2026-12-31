# localization Specification

## Purpose

定义桌面端与移动端界面文案、共享格式化与错误文案随应用语言切换的外部可见行为。

## Requirements

### Requirement: 界面文案随应用语言

桌面端与移动端 MUST 使用应用当前语言展示全部用户可见文案，包括导航、设置、菜单、对话框、按钮、输入占位符、空状态、状态标签、错误提示、toast 与无障碍名称。切换语言 MUST 立即更新当前已渲染的界面，MUST NOT 需要重启。界面 MUST NOT 展示未翻译的文案键、空白文案或与当前语言不符的固定文案。「简体中文」「English」等语言名称 MUST 使用其自身语言展示。其他 capability 规格中以中文引用的界面文案 MUST 视为简体中文基线；应用语言为 English 时 MUST 展示语义等价的英文文案。

#### Scenario: [localization/desktop-copy-switch] 桌面端切换语言

- **WHEN** 用户在桌面端从简体中文切换到 English，并浏览导航、设置分组、页面、菜单与对话框
- **THEN** 已渲染界面立即显示英文文案，设置导航与正文、操作菜单、模型选择器、项目/Agent/供应商/统计页面与对话框均无残留中文；文档语言元数据同步为英文；重启后仍使用 English

#### Scenario: [localization/mobile-copy-switch] 移动端切换语言

- **WHEN** 用户在移动端设置「通用」选择 English
- **THEN** 底栏、设置列表与正文、会话、项目、模型、统计、认证与对话框立即显示英文文案，无需重启；选择「简体中文」后恢复中文

#### Scenario: [localization/no-missing-copy] 中英文文案完整

- **WHEN** 构建或测试检查中英文文案表
- **THEN** 两种语言的键路径、占位符与叶子类型完全一致，所有叶子非空，英文文案不包含中文字符（语言名称除外）

### Requirement: 共享格式随应用语言

相对时间、绝对日期时间、数字与金额 MUST 使用应用当前语言格式化；统计范围、粒度与图表标签 MUST 使用当前语言。纯标识符、诊断详情与业务数据（路径、分支名、模型 ID、原始异常）MUST NOT 被翻译。

#### Scenario: [localization/relative-time-locale] 相对时间本地化

- **WHEN** 界面展示相对时间
- **THEN** 中文显示「刚刚」「N 分钟前」等，英文显示对应英文文案并正确区分单复数

#### Scenario: [localization/number-date-locale] 数字与日期本地化

- **WHEN** 界面展示数字、金额、绝对时间或凭据有效期
- **THEN** 使用当前语言对应的区域格式，而不是固定 `zh-CN`

#### Scenario: [localization/stats-labels-locale] 统计标签本地化

- **WHEN** 用户切换语言后查看统计页
- **THEN** 时间范围、粒度、图表系列与空状态标签使用当前语言，查询范围与数据不变

### Requirement: 错误文案随应用语言

客户端生成的错误主文案、提示与详情标签 MUST 使用应用当前语言。原始异常、服务端或 Daemon 返回的文本 MAY 保留在可展开或可复制的诊断详情中，MUST NOT 作为英文模式下的主文案。错误的分类、错误提示（含内联错误与错误 toast）去重与重试行为 MUST NOT 因语言变化而改变。

#### Scenario: [localization/error-copy-locale] 错误文案本地化

- **WHEN** 应用语言为 English 且发生网络、认证、配对或校验错误
- **THEN** 内联错误与错误 toast 的标题、提示、重试与详情标签显示英文，原始异常仅出现在可展开详情中；切换语言后已展示的错误（含错误 toast）重新以当前语言描述
