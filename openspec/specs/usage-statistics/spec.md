# usage-statistics Specification

## Purpose

定义桌面端与移动端「统计」页面的外部行为：按时间范围与粒度查看本地 Daemon 记录的 token 用量与回合数，支持 Agent CLI / 模型供应商 / 模型筛选，并以累计 KPI、柱状图与表格展示同一份筛选结果；同时定义缓存命中/未命中、模型请求数与双时间口径的统计语义，以及本地用量数据的保留与清理策略。移动端经当前电脑中继读取同一份统计。

## Requirements

### Requirement: 统计页面

桌面端 MUST 提供「统计」一级导航入口；打开后 MUST 展示全宽统计页面，不显示列表栏与列表栏拖动分隔条。页面 MUST 在内容顶部提供一行筛选，并在其下展示累计 KPI、柱状图与表格；三者 MUST 使用同一份筛选结果。

#### Scenario: [usage-statistics/page] 打开统计页

- **WHEN** 用户点击「统计」导航
- **THEN** 主内容区展示全宽统计页，列表栏隐藏，筛选行、KPI、柱状图与表格同时可见

### Requirement: 时间范围

统计页 MUST 支持快捷时间范围（至少今天、近 7 天、近 30 天、本月、近 90 天、今年）与自定义起止日期；默认范围 MUST 为今天。查询范围 MUST 为左闭右开区间；自定义结束日期 MUST 覆盖当日全天。起止日期无效或结束早于开始时 MUST NOT 发起查询，并 MUST 显示可读提示。

#### Scenario: [usage-statistics/time-range] 快捷与自定义范围

- **WHEN** 用户选择「近 7 天」或输入自定义起止日期
- **THEN** 页面按新的左闭右开区间重新查询；结束日期当天的响应计入结果；无效区间被拒绝并提示

#### Scenario: [usage-statistics/default-range] 默认今天与小时

- **WHEN** 用户首次打开统计页
- **THEN** 时间范围默认为今天，统计粒度默认为小时；查询范围为今天 0 点到当前时刻

### Requirement: 统计粒度与分桶

统计页 MUST 支持月、日、小时三种粒度；默认粒度 MUST 为小时。当用户选择或应用时间范围时，客户端 MUST 按范围覆盖的本地自然日数自动选择粒度：不超过 3 天 MUST 使用小时；超过 3 天且不超过 90 天 MUST 使用日；超过 90 天 MUST 使用月。用户 MAY 在自动选择后手动切换粒度；手动切换 MUST NOT 改变时间范围；仅修改 Agent、供应商或模型筛选 MUST NOT 重置手动选择的粒度；下一次时间范围变化 MUST 重新自动选择。分桶 MUST 按 Daemon 所在机器的本地日历时间计算，月桶从每月 1 日 0 点开始，日桶从本地 0 点开始，小时桶从整点开始。响应 MUST 只包含有数据的桶（稀疏桶），客户端 MUST 按完整时间网格绘制图表。单次查询的桶数 MUST NOT 超过 5000；超过时 MUST 返回可读错误，客户端 MUST NOT 展示伪造数据。

#### Scenario: [usage-statistics/granularity] 月/日/小时边界

- **WHEN** 用户切换统计粒度
- **THEN** 图表与表格按对应本地日历边界重新分桶；超过 5000 桶时显示提示而不是部分数据

#### Scenario: [usage-statistics/adaptive-granularity] 时间范围变化自动选择粒度

- **WHEN** 用户选择快捷时间范围或应用自定义范围
- **THEN** 粒度按范围覆盖的本地自然日数自动切换；手动切换粒度不改变时间范围；再次改变范围后重新自动选择

#### Scenario: [usage-statistics/adaptive-granularity-thresholds] 自适应分档边界

- **WHEN** 时间范围覆盖 3 天、4 天、90 天或 91 天
- **THEN** 粒度分别为小时、日、日、月；非法或空区间不发起查询

### Requirement: 维度筛选

统计页 MUST 提供 Agent CLI、模型供应商、模型三个维度筛选，每个维度 MUST 支持「全部」与单选；多个维度 MUST 取交集。筛选项 MUST 来自当前时间范围内实际出现过的数据，且 MUST NOT 被其他维度筛选裁剪；已选项在新结果中缺席时 MUST 保留可读标签。

#### Scenario: [usage-statistics/filters] 三维筛选交集

- **WHEN** 用户同时选择某个 Agent、供应商与模型
- **THEN** KPI、图表与表格都只反映同时满足三个维度的用量；筛选项目录仍只受时间范围影响

### Requirement: 指标口径

统计页 MUST 展示以下指标：输入（缓存命中）、输入（缓存未命中）、输出、回合数、模型请求数。

- 输入（缓存命中）MUST 为各次模型响应中缓存读取 token 之和。
- 输入（缓存未命中）MUST 为总输入 token 减去缓存命中 token 后按 0 下限截断之和；缓存写入 MUST 计入总输入但不计入命中。
- 输出 MUST 为输出 token 之和。
- 回合数 MUST 按 turn 开始时间统计，包含失败与取消的 turn。
- 模型请求数 MUST 按模型响应时间统计，每个可观测响应计一次；仅提供整轮聚合的适配器 MAY 以整轮聚合的模型轮次计数。
- 缺失 usage 的 turn MUST 计入回合数，但 MUST NOT 伪造 token；页面 MUST 说明数据覆盖情况。

#### Scenario: [usage-statistics/metrics] 缓存命中与未命中

- **WHEN** 某次响应上报总输入 100、缓存命中 60、输出 20
- **THEN** 输入（缓存命中）增加 60，输入（缓存未命中）增加 40，输出增加 20；缓存命中大于总输入时未命中按 0 计

#### Scenario: [usage-statistics/long-turn] 长 turn 跨桶

- **WHEN** 一个 turn 跨越午夜并产生多次模型响应
- **THEN** 各响应的 token 归属于响应发生的本地时间桶，回合数仍只计入 turn 开始的桶

### Requirement: 累计展示

统计页 MUST 展示当前筛选范围的累计合计：KPI 卡片与表格合计行 MUST 使用同一组总计值；合计 MUST 等于该范围内所有可见桶之和。模型请求数在无任何可用响应数据时 MUST 显示「—」，部分覆盖时 MUST 标注「覆盖 N/M 回合」。

#### Scenario: [usage-statistics/totals] 累计与合计一致

- **WHEN** 用户查看任一筛选结果
- **THEN** KPI 卡片的数值与表格合计行一致，且等于可见桶的求和

### Requirement: 柱状图

统计页 MUST 提供柱状图，并 MUST 支持至少两种模式：

- Token 模式：输入（缓存命中）、输入（缓存未命中）、输出三系列堆叠柱；
- 请求模式：回合数与模型请求数的分组柱。

图表 MUST 使用单一数值轴，MUST NOT 使用双轴。两系列及以上 MUST 显示图例；悬停与键盘焦点 MUST 显示同一时间桶的完整数值。图表与表格 MUST 使用同一筛选结果。完整时间网格超过 400 桶时 MUST NOT 渲染图表，并 MUST 提示选择更粗粒度；表格仍 MUST 可用。

#### Scenario: [usage-statistics/chart] 堆叠与分组柱

- **WHEN** 用户在 Token 模式与请求模式之间切换
- **THEN** 图表分别显示三系列堆叠柱或两组分组柱，图例与 tooltip 显示对应系列数值，坐标轴只有一个数值轴

### Requirement: 表格

统计页 MUST 以表格展示每个有数据的桶：时间、输入（缓存命中）、输入（缓存未命中）、输出、回合数、模型请求数；数字列 MUST 右对齐并使用等宽数字。表格 MUST 包含合计行。模型请求数覆盖不足时 MUST 在表格下方注明覆盖的回合数。

#### Scenario: [usage-statistics/table] 表格与合计

- **WHEN** 查询返回多个有数据的桶
- **THEN** 表格按时间顺序列出各桶与合计行，数字右对齐，覆盖不足时显示覆盖说明

### Requirement: 数据覆盖与双时间口径

统计页 MUST 只展示本地 Daemon 记录的数据，MUST NOT 请求服务端或伪造数据。页面 MUST 明确说明：回合数按 turn 开始时间统计，Token 与模型请求数按模型响应时间统计。未上报 usage 的 Agent MUST 只贡献回合数，Token 显示 0，模型请求数显示「—」。

#### Scenario: [usage-statistics/coverage] 无 usage 的 Agent

- **WHEN** 某 Agent 不提供 token usage 但产生了 turn
- **THEN** 该 turn 计入回合数，Token 为 0，模型请求数显示「—」，页面标注覆盖情况与双时间口径

### Requirement: 加载、刷新、空与错误状态

统计页首次加载 MUST 显示加载状态；刷新 MUST 保留上一份渲染并降低视觉强调，MUST NOT 出现骨架闪烁或布局跳动。过期响应 MUST 被丢弃，MUST NOT 覆盖较新的筛选结果。无数据时 MUST 显示空状态；查询失败时 MUST 显示可读错误并保留上一份可用数据。

#### Scenario: [usage-statistics/empty] 空、加载与错误

- **WHEN** 查询无数据、正在刷新或请求失败
- **THEN** 页面分别显示空状态、降低强调的旧结果或可读错误，且不会出现旧响应覆盖新筛选

### Requirement: 可访问性

统计页 MUST 为两系列及以上图表提供图例，MUST 提供等价的表格视图，MUST 支持键盘焦点查看与悬停相同的数值。浅色与深色主题下的图表颜色 MUST 通过对比度与色觉校验；文字 MUST 使用文本颜色而不是系列颜色。

#### Scenario: [usage-statistics/a11y] 图例、表格与键盘

- **WHEN** 用户使用键盘聚焦图表或切换到深色主题
- **THEN** 焦点可读出同一桶的数值，图例与表格提供非颜色依赖的识别方式，颜色在两种主题下保持可区分

### Requirement: 用量统计保留策略

Daemon MUST 持久化用量统计最大保存时间，支持 1 / 3 / 6 / 12 个本地日历月与永久，未配置时 MUST 为永久。Daemon MUST 在启动时、设置变更后与运行期周期清理超过保留期的 token 用量记录与已结束回合记录，MUST NOT 清理运行中的回合；永久 MUST 不清理。设置 MUST 跨 Daemon 重启保留；非法值 MUST 被拒绝且不改变已保存值。清理后统计查询 MUST 不再返回已清理的数据。

#### Scenario: [usage-statistics/retention-default] 默认永久保留

- **WHEN** 新 Daemon 启动且从未修改保留设置
- **THEN** 存储设置返回永久，启动清理不删除任何用量或回合记录

#### Scenario: [usage-statistics/retention-scope] 清理范围

- **WHEN** 存在超过保留期的用量记录、已结束回合与运行中的回合
- **THEN** 过期用量与过期已结束回合被删除，运行中的回合保留，保留期内数据保留

#### Scenario: [usage-statistics/retention-update] 修改后立即清理并跨重启

- **WHEN** 用户把最大保存时间改为 1 个月
- **THEN** Daemon 立即持久化并清理；同一数据库重启后仍返回 1 个月并继续按该值清理

#### Scenario: [usage-statistics/retention-forever] 永久保留

- **WHEN** 用户选择永久
- **THEN** 设置变更、启动清理与周期清理都不删除任何用量或回合记录

#### Scenario: [usage-statistics/retention-calendar] 本地日历与月末

- **WHEN** 回退 N 个本地日历月得到的目标月份不存在对应日期
- **THEN** 截止时间取目标月份最后一天的同一本地时刻，用量与回合使用同一截止时间

#### Scenario: [usage-statistics/retention-invalid] 拒绝非法值

- **WHEN** 客户端提交 2、负数或未提供保留月数
- **THEN** 返回非法参数错误，已保存值与有效设置保持不变

#### Scenario: [usage-statistics/retention-periodic] 运行期周期清理

- **WHEN** Daemon 持续运行并跨过清理周期
- **THEN** 无需设置变更或重启，周期清理删除刚过期的数据

#### Scenario: [usage-statistics/retention-mobile-relay] 移动中继读写保留设置

- **WHEN** 移动端经中继读取或更新存储设置
- **THEN** 返回值与 Daemon 设置一致，非法值被拒绝且不改变已保存值

### Requirement: 移动端统计页

移动端 MUST 提供「统计」底部导航一级入口；打开后 MUST 经当前电脑中继读取该电脑 Daemon 的用量统计，MUST NOT 请求服务端或伪造数据。页面 MUST 提供与桌面统计一致的时间范围、粒度、维度筛选、KPI、柱状图与明细表，并使用同一份筛选结果。时间范围变化时 MUST 与桌面按同一规则自动选择粒度，并保留手动覆盖；仅修改维度筛选 MUST NOT 重置手动选择的粒度。无活动电脑或中继不可用时 MUST 显示不可用提示且 MUST NOT 发起查询。

#### Scenario: [usage-statistics/mobile-page] 移动端统计入口与数据来源

- **WHEN** 用户点击移动端「统计」一级入口
- **THEN** 显示当前电脑 Daemon 的统计页；无活动电脑或中继不可用时显示不可用提示，不请求服务端

#### Scenario: [usage-statistics/mobile-time-range] 移动端时间范围

- **WHEN** 用户选择快捷时间范围或输入自定义起止日期
- **THEN** 按左闭右开区间重新查询；结束日期覆盖当日全天；默认范围为今天且默认粒度为小时；无效区间不发请求并显示可读提示

#### Scenario: [usage-statistics/mobile-granularity-filters] 移动端粒度与筛选

- **WHEN** 用户切换月/日/小时粒度或选择 Agent、供应商、模型
- **THEN** 查询参数包含对应粒度与单选维度；多个维度取交集；筛选项来自当前时间范围且不被其他维度裁剪，已选项缺席时保留可读标签

#### Scenario: [usage-statistics/mobile-adaptive-granularity] 移动端范围变化自适应粒度

- **WHEN** 移动端选择快捷时间范围或应用自定义范围
- **THEN** 粒度与桌面按同一分档自动切换；手动选择可临时覆盖；下一次范围变化重新自动选择

#### Scenario: [usage-statistics/mobile-kpis-chart-table] 移动端累计与图表表格

- **WHEN** 移动端展示一份筛选结果
- **THEN** KPI 与表格合计使用同一组总计且等于可见桶之和；模型请求数无覆盖时显示「—」并标注覆盖回合；柱状图支持 Token 三系列与请求两系列并提供图例；表格列出各桶与合计行

#### Scenario: [usage-statistics/mobile-states] 移动端加载、刷新、空与错误

- **WHEN** 移动端首次加载、刷新、查询无数据、请求失败、无活动电脑或时间范围超过 5000 桶
- **THEN** 分别显示加载状态、降低强调的旧结果、空态、可读错误、不可用提示或超限提示；过期响应不覆盖新筛选；不展示伪造数据

### Requirement: 移动中继用量统计方法

移动中继 MUST 提供 `get_usage_stats`，按起止时间、粒度与 Agent/供应商/模型筛选返回当前电脑 Daemon 的桶、合计与筛选项。非法范围或单次查询超过 5000 桶 MUST 返回可读错误，MUST NOT 返回部分或伪造数据。

#### Scenario: [usage-statistics/mobile-relay-method] 中继返回真实统计

- **WHEN** 手机经中继请求 `get_usage_stats`
- **THEN** 返回当前电脑 Daemon 的真实桶、合计与筛选项；非法范围或超过 5000 桶返回可读错误
