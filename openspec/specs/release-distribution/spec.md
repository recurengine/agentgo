# release-distribution Specification

## Purpose

定义可安装分发产物的构建与验证：桌面 macOS dmg、Windows nsis、Linux AppImage/deb、独立 CLI standalone 包，以及 Android APK（arm64-v8a）的本地发布构建；未签名默认可用，签名/公证通过环境变量钩子接入，产物需产出可核验的 SHA-256。发布包上传不属于本规范。

## Requirements

### Requirement: 桌面安装包目标

桌面打包 MUST 生成 macOS dmg、Windows nsis、Linux AppImage/deb 目标；每个产物 MUST 包含桌面应用与随包 CLI，版本 MUST 与构建输入一致。未配置签名材料时 MUST 仍可构建，并在清单中标记 `signed: false`。

#### Scenario: [release-distribution/installers] 生成平台安装包

- **WHEN** 执行桌面安装包构建
- **THEN** 生成对应平台目标、版本正确，产物清单记录文件名/大小/SHA-256/signed 状态

### Requirement: 签名与公证钩子

打包流程 MUST 支持通过环境变量接入 macOS Developer ID 签名与 notarization、Windows 代码签名；缺少证书时 MUST 跳过签名而不是失败或伪造已签名。配置证书后 MUST 对产物执行签名/公证并在清单中记录真实状态。

#### Scenario: [release-distribution/signing-hook] 有证书时签名

- **WHEN** 构建环境提供签名证书/公证凭据
- **THEN** 构建调用系统签名/公证工具，产物清单标记 signed/notarized 为真

### Requirement: 产物验证

发布 MUST 提供验证命令：检查目标平台安装包存在、版本、SHA-256 与签名状态，并验证随包 CLI 与独立 fat CLI 哈希一致。验证失败 MUST 返回非零并指出缺失/不一致产物。

#### Scenario: [release-distribution/verify] 校验安装包清单

- **WHEN** 用户对构建目录执行发布验证
- **THEN** 所有声明产物与哈希匹配，缺失或哈希不一致返回失败

### Requirement: 本地发布构建流水线

项目 MUST 提供一条本地发布构建命令，可按选择产出 Android APK、macOS dmg、Windows nsis、Linux AppImage/deb、iOS IPA 与独立 CLI standalone 包。未显式选择目标时，macOS 上 MUST 构建全部目标（Android APK、macOS dmg、Windows nsis、Linux AppImage/deb、iOS IPA 与 standalone）；Linux 上 MUST 默认构建 Android APK、Linux AppImage/deb 与 standalone；其他宿主默认 MUST 只构建 Android APK。Windows/Linux 桌面端 MUST 通过 electron-builder 的对应目标构建，允许在 macOS/Linux 宿主交叉构建；standalone MUST 仅在 macOS/Linux 宿主原生构建，并默认同时产出宿主平台的 arm64 与 x64 包。构建 MUST 使用同一份构建元数据（版本、Git 提交、分支、构建时间、未提交标记），并 MUST 将该元数据注入全部产物与发布说明；桌面端每个平台默认 MUST 同时产出 arm64 与 x64 两个架构的安装包（可通过 `AGENTGO_DESKTOP_ARCHS` 覆盖）；桌面端与 standalone 产物名 MUST 采用 `agentgo-<version>-<sha12>[-dirty]-<platform>-<arch>.<ext>` 形式（standalone 带 `-standalone.tar.gz` 后缀）。构建时若工作区存在未提交修改，MUST 在构建标识中体现。Android 构建 MUST 使用主机 Android SDK，MUST NOT 依赖 Docker。

#### Scenario: [release-distribution/default-targets] 默认构建全部产物

- **WHEN** 在 macOS 执行发布构建且未显式选择目标
- **THEN** 生成 Android APK、macOS dmg、Windows nsis、Linux AppImage/deb、iOS IPA 与 standalone 包，产物版本一致且包含可追溯的构建元数据

#### Scenario: [release-distribution/selected-desktop-targets] 按选择构建缺失端

- **WHEN** 在 macOS 或 Linux 执行发布构建并选择 `--windows`、`--linux` 或 `--standalone`
- **THEN** 只构建对应目标，产物纳入 SHA256SUMS 与 assets.txt，单个产物的签名状态逐项记录在 release-manifest.json 中

#### Scenario: [release-distribution/desktop-dual-arch] 桌面端默认双架构

- **WHEN** 执行桌面端发布构建且未覆盖架构设置
- **THEN** 每个被选中的桌面平台都生成 arm64 与 x64 两套安装包，且两者都出现在产物清单与校验和中

#### Scenario: [release-distribution/local-release-pipeline] 构建两端产物

- **WHEN** 在 macOS 执行发布构建并选择 Android 与 macOS
- **THEN** 生成 Android APK 与 macOS dmg，产物版本一致且包含可追溯的构建元数据

#### Scenario: [release-distribution/build-metadata] 构建元数据

- **WHEN** 执行发布构建
- **THEN** 版本、Git 提交、分支、构建时间与未提交标记只计算一次，并用于三端产物、产物命名与发布说明

#### Scenario: [release-distribution/dirty-build-guard] 未提交修改标记

- **WHEN** 工作区存在未提交修改
- **THEN** 构建标识带 dirty 标记

### Requirement: iOS 发布包构建

发布构建 MUST 能按选择生成可安装到已注册设备的 iOS IPA，构建使用 Release 配置并按 development 方法导出。IPA 文件名 MUST 与其他产物一致地包含版本、短提交与未提交标记：`agentgo-<version>-<sha12>[-dirty]-ios.ipa`。签名材料 MUST 通过环境变量接入（团队 ID 必填，描述文件/签名身份/导出方法有默认值）；构建前 MUST 校验签名身份与描述文件可用，缺失时 MUST 失败并给出可操作提示，MUST NOT 产出未签名或伪造签名的 IPA。IPA MUST 与其他产物一起计算 SHA-256。

#### Scenario: [release-distribution/ios-release-pipeline] 构建 iOS 发布包

- **WHEN** 在 macOS 执行发布构建并选择 iOS
- **THEN** 生成 signing 有效的 IPA，文件名包含本次版本与短提交，JS 内嵌与其他产物相同的构建元数据

#### Scenario: [release-distribution/ios-signing-missing] 缺少 iOS 签名材料

- **WHEN** 构建环境缺少可用的签名身份或描述文件
- **THEN** iOS 构建在构建前失败并提示安装证书/描述文件，不生成 IPA

#### Scenario: [release-distribution/ios-macos-only] 非 macOS 选择 iOS

- **WHEN** 在非 macOS 环境选择构建 iOS
- **THEN** 命令在构建前失败并提示 iOS 发布包只能在 macOS 上构建

### Requirement: Android 发布 ABI 范围

Android 发布构建 MUST 仅包含 `arm64-v8a` ABI，MUST NOT 包含 `armeabi-v7a`、`x86` 或 `x86_64` 原生库。发布构建 MUST 使用主机 Android SDK，MUST NOT 依赖 Docker 构建 Android 产物。

#### Scenario: [release-distribution/android-abi-arm64] 仅构建 arm64 APK

- **WHEN** 执行 Android 发布构建
- **THEN** 生成的 APK 只包含 arm64-v8a 原生库，构建使用主机 Android SDK
