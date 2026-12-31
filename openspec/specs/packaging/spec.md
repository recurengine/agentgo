# packaging Specification

## Purpose

定义 agentgo 的分发与升级归属行为：单文件 fat CLI 携带 Daemon seed、install.json owner 策略、install/update/doctor 命令、升级永不降级，以及桌面与独立 CLI 的同构建产物哈希一致性。

## Requirements

### Requirement: Daemon seed 构建标识

Daemon seed MUST 携带与发布构建一致的语义版本与内容派生的 `buildId`；`buildId` MUST 覆盖 seed 的可执行内容（`main.js` 与 `migrations` 等，排除 manifest 自身），相同内容 MUST 得到相同 `buildId`，内容变化 MUST 改变 `buildId`。fat CLI 内嵌的 seed MUST 携带相同版本与 `buildId`。

#### Scenario: [packaging/seed-build-identity] seed 携带版本与构建标识

- **WHEN** 构建 Daemon seed 与内嵌该 seed 的 fat CLI
- **THEN** seed manifest 的版本等于发布构建版本，`buildId` 由内容确定；相同输入重复构建得到相同 `buildId`，修改 seed 内容后 `buildId` 变化


### Requirement: fat CLI 单文件携带 Daemon seed

发布 CLI MUST 是一个可执行入口文件，内含 CLI 代码与 Daemon seed；在没有外部 seed 路径配置时，`agentgo daemon ensure` MUST 从内嵌资源解压 seed 到 `~/.agentgo/daemon/versions/<version>/` 并写入 `current` 指针。解压后 Daemon MUST 能独立启动，不依赖仓库目录或外部 seed。内嵌 seed 的版本与 `buildId` MUST 与 CLI 构建一致。

#### Scenario: [packaging/fat-cli] 从内嵌 seed 启动 Daemon

- **WHEN** 在只有 fat CLI 的临时 HOME 中运行 `agentgo daemon ensure`
- **THEN** CLI 解压内嵌 seed、启动 Daemon 并返回可连接的 endpoint，已安装 seed 的版本与 `buildId` 等于 CLI 内嵌 identity

### Requirement: 构建产物哈希一致

独立发布 fat CLI 与桌面端携带的 CLI MUST 来自同一次构建且 SHA-256 完全一致；重复构建相同输入 MUST 产生相同哈希。桌面 main MUST 优先使用随包 CLI，不依赖仓库内 `apps/cli/dist` 路径。

#### Scenario: [packaging/hash-identical] 独立 CLI 与桌面 CLI 同哈希

- **WHEN** 打包脚本生成 desktop resources CLI 并计算两侧 SHA-256
- **THEN** 哈希一致，桌面包内 CLI 可直接替代独立 CLI

### Requirement: Daemon 永不降级

切换 Daemon `current` 版本时 MUST 比较版本；待安装 seed 版本低于当前版本时 MUST 保留当前版本与 current 指针，MUST NOT 降级。版本相同且 `buildId` 不同时 MUST 以随包 seed 原子替换已安装目录并更新 manifest 与 current；版本相同且 `buildId` 相同时 MUST 跳过写入。安装新版本或刷新同版本目录 MUST 先写临时目录再原子替换目标目录并原子写 current，失败 MUST 保留旧目录与旧 current。新版本成功安装后 current MUST 指向新版本，旧版本目录 MAY 保留。

#### Scenario: [packaging/daemon-never-downgrade] 低版本 seed 不覆盖 current

- **WHEN** 已安装 Daemon 版本高于 fat CLI 内嵌 seed 版本
- **THEN** ensure 继续使用已安装的高版本，current 指针不指向低版本

#### Scenario: [packaging/daemon-same-version-refresh] 同版本不同构建刷新已安装目录

- **WHEN** 已安装 Daemon 版本与随包 seed 相同但 `buildId` 不同
- **THEN** 已安装目录被原子替换为随包 seed 内容并写入新 manifest，current 保持该版本；`buildId` 相同时不重写目录

### Requirement: install.json owner 策略

CLI MUST 通过 `install` 命令原子写入 `~/.agentgo/install.json`，记录 owner 为 `desktop` 或 `standalone`，并可记录桌面路径/版本与 CLI 路径/版本。已存在 `owner: desktop` 时，独立安装 MUST 默认拒绝，只有显式 `--standalone` 才切换为 standalone；写入中断 MUST NOT 留下部分 JSON。

#### Scenario: [packaging/install-owner] 记录与切换 owner

- **WHEN** installer 写入 `owner: desktop` 后普通独立安装尝试写入
- **THEN** 独立安装被拒绝且 marker 保持 desktop；显式 `--standalone` 才改为 standalone

### Requirement: update 归属与不降级

`update` MUST 在 `owner: desktop` 时拒绝自更新并提示由桌面端管理；在 standalone（或无 marker 的 legacy 独立安装）时允许使用指定 artifact 更新。目标版本不高于当前 CLI 版本时 MUST 不替换文件；替换 MUST 先写临时文件再原子 rename，失败不得破坏现有 CLI。

#### Scenario: [packaging/update-owner] desktop owner 拒绝自更新

- **WHEN** `install.json` 为 owner desktop 时执行 update
- **THEN** 返回由桌面端管理的错误，CLI 文件与 marker 均不变

#### Scenario: [packaging/update-no-downgrade] 不降级 CLI

- **WHEN** standalone CLI 收到不高于当前版本的目标 artifact
- **THEN** 报告已是最新，目标 CLI 文件哈希不变

#### Scenario: [packaging/update-standalone] standalone 原子更新

- **WHEN** standalone CLI 收到更高版本 artifact
- **THEN** 目标 CLI 被原子替换，marker 的 CLI 版本同步更新

### Requirement: doctor 诊断与修复

`doctor` MUST 报告 install.json owner、desktop marker 有效性、CLI 版本、Daemon current 版本与问题列表。desktop marker 无效时 MUST 提示；`--fix` 或 `--standalone` MUST 将 owner 转为 standalone 并保留 CLI 信息，修复后 `update` 可继续使用。

#### Scenario: [packaging/doctor-fix] 失效 marker 转为 standalone

- **WHEN** owner desktop 的 appPath 不存在时执行 `doctor --fix`
- **THEN** 报告问题并把 owner 改为 standalone，后续 update 不再被桌面 owner 阻止

### Requirement: 更新 manifest 签名验证

当配置更新公钥时，`update --manifest` MUST 要求并验证 manifest 的 Ed25519 签名；签名覆盖 `version\nartifactUrl\nsha256\n` 的 UTF-8 字节。缺失、格式错误或验证失败 MUST 拒绝更新且不下载/替换 artifact。未配置公钥时 MUST 保持既有 SHA-256 行为，并在输出中标记未验证签名。

#### Scenario: [packaging/update-signature] 签名有效才更新

- **WHEN** 配置公钥且 manifest 带有效 Ed25519 签名
- **THEN** 更新继续执行 SHA-256 校验与原子替换

#### Scenario: [packaging/update-signature-invalid] 拒绝坏签名

- **WHEN** manifest 签名缺失或与公钥不匹配
- **THEN** update 返回签名错误，目标 CLI 与 marker 不变

### Requirement: 嵌入 Node 的 standalone 分发

发布流程 MUST 产出包含 Node 运行时与 fat CLI 的 standalone 分发包（目录与 tar），启动脚本 MUST 使用随包 Node 执行 CLI 且不依赖系统 Node。包内 MUST 保留 CLI 可执行权限，并能在仅解压该包的临时环境启动 Daemon。standalone tar 文件名 MUST 为 `agentgo-<version>-<sha12>[-dirty]-<platform>-<arch>-standalone.tar.gz`，支持平台 MUST 限于 darwin/linux 的 arm64/x64，并在目标平台原生构建（按宿主系统打包）；默认 MUST 同时产出 arm64 与 x64 两个架构的包（可通过 `AGENTGO_STANDALONE_ARCHS` 覆盖）；其他平台 MUST 明确失败并提示。

#### Scenario: [packaging/standalone-node] 无系统 Node 启动

- **WHEN** 在 PATH 中没有 Node 的环境解压 standalone 包并启动 Daemon
- **THEN** 使用包内 Node 启动成功，版本与 fat CLI 一致
