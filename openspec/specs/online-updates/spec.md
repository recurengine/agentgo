# online-updates Specification

## Purpose

定义 CLI 在线更新源的外部行为：manifest 地址与格式、HTTPS/本地逃生口边界、artifact 下载与 SHA-256 完整性校验、版本与 owner 决策、原子替换及失败安全。

## Requirements

### Requirement: 更新 manifest 与来源

`update` MUST 支持 `--manifest <url>` 读取 JSON manifest，包含 `version`、`artifactUrl`（可为相对 manifest 的地址）与 `sha256`。manifest 地址 MUST 为 HTTPS；仅 loopback HTTP 与 `file:` 用于本地/离线场景。含凭据的 URL、其他 scheme 或无效 JSON MUST 被拒绝，且不得修改 CLI。

#### Scenario: [online-updates/manifest] 在线 manifest 更新

- **WHEN** standalone CLI 使用 HTTPS manifest（或 loopback 测试源）执行 update
- **THEN** 解析 version/artifactUrl/sha256，下载 artifact 并进入校验与替换流程

#### Scenario: [online-updates/manifest-invalid] 拒绝不安全或无效来源

- **WHEN** manifest 使用非 HTTPS 非 loopback HTTP、含凭据 URL 或缺少必填字段
- **THEN** 更新失败并返回可诊断错误，CLI 文件与 install.json 不变

### Requirement: 完整性与大小校验

下载 artifact 后 MUST 校验其 SHA-256 与 manifest 一致；不匹配、下载失败或超过配置大小上限 MUST 中止更新，保留原 CLI。MUST NOT 在校验通过前替换目标文件。

#### Scenario: [online-updates/integrity] SHA-256 不匹配拒绝

- **WHEN** manifest 的 sha256 与下载内容不一致
- **THEN** update 返回完整性错误，目标 CLI 哈希与 marker 均不变

### Requirement: 在线更新版本与归属

在线更新 MUST 复用既有 owner 策略与永不降级：desktop owner 且 marker 有效时拒绝；目标版本不高于当前版本时 MUST NOT 下载或替换；成功替换后 MUST 同步 install.json 的 CLI 版本。

#### Scenario: [online-updates/owner-downgrade] 归属与降级拦截

- **WHEN** desktop owner 执行在线更新，或 manifest 版本不高于当前
- **THEN** 不下载/不替换，分别返回由桌面管理或已是最新

### Requirement: 原子更新与失败安全

在线更新写入目标 MUST 先写临时文件并在校验通过后原子 rename；下载、解析、校验或写入失败 MUST NOT 破坏现有 CLI，且不得留下临时文件。

#### Scenario: [online-updates/atomic] 失败不破坏现有 CLI

- **WHEN** 下载或校验失败
- **THEN** 现有 CLI 可继续执行，目标文件哈希不变，临时文件被清理
