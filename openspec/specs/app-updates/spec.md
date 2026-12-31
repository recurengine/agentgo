# app-updates Specification

## Purpose

定义客户端升级检查与安装的外部行为：由官网决定升级并由应用服务转发、手动升级入口、强制升级门禁、离线与检查失败处理，以及下载完整性与平台安装。

## Requirements

### Requirement: 由官网判断升级并由应用服务转发

客户端 MUST 在应用启动后异步调用应用服务的 `AppUpdateService.CheckForcedUpdate`，启动路径 MUST NOT 等待该检查完成或展示启动检查遮罩；在用户打开设置升级页面时调用 `AppUpdateService.CheckUpdate`；两个接口 MUST 通过应用服务提交平台、架构、安装格式和当前版本，MUST NOT 直接调用官网协议。应用服务 MUST 仅通过 Connect 协议把两个接口转发到官网，MUST NOT 在应用服务内校验版本、比较版本或判断是否强制升级。官网 MUST 使用语义版本比较决定是否有更新以及是否必须升级；只有当前版本低于平台最低支持版本且存在不低于该下限的安装目标时为必须升级。强制升级检查 MUST 仅在必须升级时返回安装目标；检查更新 MUST 返回是否存在可升级版本和最新稳定目标。客户端 MUST NOT 自行根据版本号决定是否强制升级。应用服务关闭检查时 MUST NOT 挂载转发入口，客户端按检查失败处理并允许启动。公开仓库的部署配置 MUST 默认开启升级检查并把官网地址指向官网正式服，MUST 允许通过 `AGENTGO_SERVER_APP_UPDATE_ENABLED=false` 关闭。

#### Scenario: [app-updates/server-decision] 官网决定更新与强制

- **WHEN** 客户端版本低于最低支持版本且存在不低于该下限的安装目标
- **THEN** 官网的强制升级检查返回必须升级和安装目标，应用服务将响应原样转发给客户端

#### Scenario: [app-updates/no-target] 缺少安装目标不强制

- **WHEN** 没有匹配平台、架构和安装格式的目标产物
- **THEN** 官网不返回升级目标，客户端不显示强制升级

#### Scenario: [app-updates/disabled] 关闭检查不转发

- **WHEN** 应用服务未开启升级检查
- **THEN** 应用服务不暴露转发入口，客户端启动检查失败但正常使用

#### Scenario: [app-updates/default-enabled] 公开部署默认开启升级检查

- **WHEN** 使用公开仓库默认部署配置启动应用服务
- **THEN** 升级检查默认开启且官网地址指向官网正式服

#### Scenario: [app-updates/settings-check] 打开设置升级页面检查更新

- **WHEN** 用户打开设置升级页面
- **THEN** 客户端调用检查更新接口，展示最新版本和可用升级目标

### Requirement: 手动升级入口

桌面端和移动端的设置「关于」页 MUST 展示当前版本、最新版本和检查更新入口。检查后发现新版本时 MUST 提供升级操作；已是最新时 MUST 明确展示，检查失败 MUST 展示错误并保留重试入口。

#### Scenario: [app-updates/manual-check] 设置中检查并升级

- **WHEN** 用户在关于页点击检查更新且应用服务返回新版本
- **THEN** 页面展示新版本和升级按钮，点击后开始对应平台的升级流程

### Requirement: 强制升级门禁

应用启动后和回到前台时 MUST 异步检查升级，不得阻塞进入应用。应用服务明确要求强制升级时 MUST 展示覆盖应用内容的弹窗，弹窗 MUST NOT 提供稍后或关闭操作，也不能通过返回键、手势、遮罩或 Esc 绕过；用户只能开始升级或退出应用。

#### Scenario: [app-updates/startup-async] 启动不被升级检查阻塞

- **WHEN** 应用启动后后台检查尚未完成
- **THEN** 应用正常进入并展示主界面，不展示启动检查遮罩

#### Scenario: [app-updates/forced-gate] 旧版本被阻止继续使用

- **WHEN** 启动检查返回必须升级
- **THEN** 应用被不可关闭的升级弹窗阻挡，直到升级完成并以新版本重新检查

### Requirement: 离线与检查失败

启动检查因网络不可达、应用服务或官网异常而失败时，应用 MUST 允许暂时使用并稍后重试，不得把用户锁在应用外。手动检查失败 MUST 展示错误。升级下载或安装失败 MUST 保留旧版本和强制状态，并允许重试。

#### Scenario: [app-updates/offline] 离线不锁死

- **WHEN** 启动时无法连接升级服务
- **THEN** 应用可以进入，并在之后重新检查升级要求

### Requirement: 下载完整性与平台安装

客户端 MUST 只从 HTTPS 地址下载升级包，并在安装前校验大小和 SHA-256；校验失败 MUST NOT 安装。桌面端 MUST 自动下载并交给平台安装流程；在交给平台安装流程或退出桌面端前 MUST best-effort 停止本机 Daemon，停止失败 MUST NOT 阻断安装，下一次桌面端启动由 `agentgo daemon ensure` 恢复或升级 Daemon。Android MUST 校验后通过系统安装器安装；iOS MUST 跳转 App Store，不在应用内安装。

#### Scenario: [app-updates/integrity] 校验失败不安装

- **WHEN** 下载内容的大小或 SHA-256 与服务端返回的目标不一致
- **THEN** 升级失败，旧版本和强制状态保持不变

#### Scenario: [app-updates/stop-daemon-before-install] 安装前停止本机 Daemon

- **WHEN** 桌面端下载升级包且大小与 SHA-256 校验通过，准备交给平台安装流程
- **THEN** 在调用安装器前 best-effort 停止本机 Daemon；下载或校验失败时不停止；停止失败只记录错误并继续安装
