# cli-lifecycle Specification

## Purpose

定义 `agentgo daemon` 子命令的可观察生命周期行为：确保 Daemon 就绪、启动或复用、查询状态与停止，并在失败时给出可诊断结果。

## Requirements

### Requirement: daemon ensure 确保 Daemon 就绪

`agentgo daemon ensure` MUST 在 Daemon 未运行时启动本地 daemon，并等待其 endpoint 可用后再成功退出；已有 daemon 时 MUST 按版本与构建标识收敛：运行中版本与期望 seed 相同且 `buildId` 相同，或运行中版本更高时 MUST 复用现有 Daemon，不得创建第二个实例；运行中版本更低或版本相同但 `buildId` 不同时，MUST 先优雅停止旧 Daemon 并等待其进程退出，再安装或刷新 seed 并启动新 Daemon，等待新 endpoint 的版本与 `buildId` 与期望一致后才能成功退出。切换过程中任一时刻 MUST NOT 存在两个 Daemon 实例。

#### Scenario: [cli-lifecycle/ensure-starts-daemon] 未运行时启动并等待就绪

- **WHEN** 在干净 `AGENTGO_HOME` 下执行 `agentgo daemon ensure`
- **THEN** 命令启动 Daemon，等待 endpoint 可用，并以成功状态退出

#### Scenario: [cli-lifecycle/ensure-reuses-running] 已运行且 identity 一致时复用

- **WHEN** Daemon 已在运行，且其版本与 `buildId` 与本次 ensure 的期望 seed 相同
- **THEN** 命令复用现有 Daemon 并成功退出，不创建第二个 Daemon，不重启现有进程

#### Scenario: [cli-lifecycle/ensure-upgrades-older] 旧版本运行实例升级

- **WHEN** Daemon 正在运行，且其版本低于本次 ensure 的期望 seed，或版本相同但 `buildId` 不同
- **THEN** 旧 Daemon 被优雅停止并退出，期望 seed 被安装或刷新，新 Daemon 以期望版本与 `buildId` 启动；命令返回新 endpoint，全程只有一个 Daemon

#### Scenario: [cli-lifecycle/ensure-never-downgrades] 运行中版本更高时不降级

- **WHEN** Daemon 正在运行，且其版本高于本次 ensure 的期望 seed
- **THEN** 命令复用运行中的高版本 Daemon，不停止进程，不把 current 指向低版本

### Requirement: daemon start 与 ensure 行为一致

`agentgo daemon start` MUST 与 ensure 一样确保 Daemon 就绪并按版本与构建标识收敛；重复执行 MUST 幂等。

#### Scenario: [cli-lifecycle/start-is-idempotent] 重复 start 幂等

- **WHEN** 连续执行两次 `agentgo daemon start`
- **THEN** 两次都成功，且始终只有一个 Daemon 在运行

### Requirement: daemon status 报告运行状态

`agentgo daemon status` MUST 报告 Daemon 是否运行；运行中 MUST 返回版本与可连接的 endpoint 信息；未运行 MUST 明确报告已停止。

#### Scenario: [cli-lifecycle/status-running] 运行中报告版本与 endpoint

- **WHEN** Daemon 正在运行，执行 `agentgo daemon status`
- **THEN** 命令报告运行中、Daemon 版本与 endpoint 信息

#### Scenario: [cli-lifecycle/status-stopped] 未运行报告已停止

- **WHEN** Daemon 未运行，执行 `agentgo daemon status`
- **THEN** 命令明确报告已停止，且不把过期的 endpoint 文件当作运行中

### Requirement: daemon stop 停止 Daemon

`agentgo daemon stop` MUST 请求 Daemon 优雅退出，并在返回前确认旧进程已退出（或单实例锁已释放）；优雅退出超时后才 MAY 强制结束并清理 endpoint。未运行时 MUST 幂等成功或明确报告已停止。

#### Scenario: [cli-lifecycle/stop-daemon] 停止后状态为已停止

- **WHEN** Daemon 正在运行，执行 `agentgo daemon stop`
- **THEN** Daemon 退出，随后 `agentgo daemon status` 报告已停止

#### Scenario: [cli-lifecycle/stop-waits-for-exit] 返回前等待进程退出

- **WHEN** Daemon 正在运行，执行 `agentgo daemon stop`
- **THEN** 命令返回时旧进程已退出且单实例锁已释放，紧接着执行 `agentgo daemon ensure` 能启动新实例而不报已运行

### Requirement: 启动失败可诊断且不留脏状态

当 Daemon 无法启动时，CLI MUST 以非零状态退出并输出可诊断信息；MUST NOT 留下指向未启动的 Daemon 的有效 endpoint 文件。

#### Scenario: [cli-lifecycle/start-failure-diagnostics] 启动失败给出诊断

- **WHEN** Daemon 因不可恢复错误无法启动
- **THEN** CLI 以非零状态退出并输出失败原因，且后续 status 不会把该次失败误报为运行中

### Requirement: CLI 只使用 AGENTGO_HOME

CLI MUST 把 Daemon 文件、endpoint、日志与锁限制在 `AGENTGO_HOME` 下；设置临时 `AGENTGO_HOME` 时 MUST NOT 读写真实用户目录中的 `~/.agentgo`。

#### Scenario: [cli-lifecycle/uses-agentgo-home] 临时 home 完全隔离

- **WHEN** 设置临时 `AGENTGO_HOME` 并执行 `agentgo daemon ensure`
- **THEN** 所有 Daemon 文件都位于该临时目录内，真实 `~/.agentgo` 不被创建或修改
