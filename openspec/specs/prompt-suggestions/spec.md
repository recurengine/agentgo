# prompt-suggestions Specification

## Purpose

定义 Claude Code 会话成功完成 turn 后向客户端提供下一条用户输入建议的瞬态与持久化恢复行为，以及桌面端与移动端的展示和接受规则。

## Requirements

### Requirement: Claude Code 会话成功后提供瞬态输入建议

Claude Code 会话（native 路由与网关路由）均 MUST 支持输入建议；一个 turn 成功完成后，系统 MUST 能在不改变该 turn、会话状态与 transcript 的前提下，向正在查看该会话的客户端提供至多一条预测的下一条用户输入建议；建议 MUST 为有界的单行文本。建议 MUST 只经瞬态通道下发，MUST NOT 写入 durable 事件、不推进游标、不进入 transcript 或历史回放。系统 MUST NOT 为失败或取消的 turn、slash 命令回合，或已不是当前最新成功 turn 的迟到建议下发建议；非 Claude Code 的 Agent MUST NOT 提供该建议。拿不到建议或建议不可用时 MUST 静默，MUST NOT 影响回合结果、会话状态与后续操作。

#### Scenario: [prompt-suggestions/claude-native-suggestion] 成功后产生建议

- **WHEN** Claude Code 会话的一个 turn 成功完成且 CLI 产出下一条输入建议
- **THEN** 回合先正常完成，随后系统向该会话的订阅方下发包含该 turn 与建议文本的瞬态建议，不产生额外 turn 事件

#### Scenario: [prompt-suggestions/live-event-ephemeral] 建议不进入持久历史

- **WHEN** 系统向客户端下发建议
- **THEN** durable 事件、游标与 transcript 不包含该建议，客户端重放历史也看不到它

#### Scenario: [prompt-suggestions/stale-dropped] 过期建议被丢弃

- **WHEN** 建议到达时会话已有新的进行中或更晚完成的 turn
- **THEN** 系统丢弃该建议，不向客户端下发

#### Scenario: [prompt-suggestions/gateway-suggestion] 网关路由同样提供建议

- **WHEN** 使用网关路由的 Claude Code 会话成功完成一个 turn 且 CLI 产出下一条输入建议
- **THEN** 系统在回合完成后仍能完成该建议请求，并像 native 路由一样向订阅方下发瞬态建议

#### Scenario: [prompt-suggestions/silent-when-unavailable] 没有建议时保持原流程

- **WHEN** 回合是 slash 命令、失败或被取消，或 CLI 未产出可用建议
- **THEN** 不显示任何建议，回合的完成状态与对话历史保持不变

### Requirement: 当前建议持久化并在重新打开会话后恢复

Daemon MUST 在本地持久化每个会话当前的一条建议；在建议仍属当前最新成功 turn 且会话空闲时，用户重新打开会话、客户端重新订阅或 Daemon 重启后 MUST 再次送达该建议。已被新 turn 开始、失败/取消、会话结束/删除或切换 Agent 清除的建议 MUST NOT 恢复；会话删除时建议 MUST 一并删除。

#### Scenario: [prompt-suggestions/reopen-restores] 重新打开会话或重启 Daemon 后恢复建议

- **WHEN** 建议仍属当前最新成功 turn 且会话空闲时，用户切走再打开会话，或 Daemon 重启后重新订阅该会话
- **THEN** 系统再次下发该建议并展示；新 turn 开始或会话删除等清除后不再恢复

### Requirement: 客户端只填入建议、不自动发送

桌面端与移动端 MUST 只在输入框为空、会话处于空闲完成状态、没有待发附件和斜杠命令菜单时展示当前会话的建议。用户明确接受后 MUST 只把建议文本填入输入框并聚焦，MUST NOT 自动发送。输入框为空且存在建议时，发送操作 MUST 可用，用户触发发送 MUST 直接发送该建议文本；没有用户发送动作时 MUST NOT 自动发送。输入非空时 MUST 隐藏建议；清空输入后，若建议仍属于当前 turn 且会话空闲，MUST 重新显示原建议。桌面端 MUST 支持按 Tab 接受、按 Esc 清除建议。移动端 MUST 通过点按建议接受。切换会话 MUST 清除当前本地展示，重新打开会话时按持久化规则恢复；新 turn 开始 MUST 清除当前建议且不再恢复。建议文本 MUST 按不可信的用户输入内容处理。

#### Scenario: [prompt-suggestions/desktop-accept] 桌面端显示并由 Tab 填入

- **WHEN** 桌面端会话空闲、输入框为空且收到当前 turn 的建议
- **THEN** 输入框以灰色占位展示建议；按 Tab 填入输入框但不发送，输入非空时隐藏、清空后恢复，Esc 清除，新 turn 后不再显示；切走再打开会话时建议恢复；输入框为空时发送按钮可用，点击直接发送建议

#### Scenario: [prompt-suggestions/mobile-accept] 移动端显示并由点按填入

- **WHEN** 移动端会话空闲、输入框为空且收到当前 turn 的建议
- **THEN** 输入框上方显示建议条；点按只填入输入框不发送，输入非空时隐藏、清空后恢复；输入框为空时发送按钮可用，点按直接发送建议
