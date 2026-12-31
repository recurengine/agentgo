# app-branding Specification

## Purpose

定义 agentgo 桌面端与移动端应用图标、桌面系统托盘图标的品牌来源、平台产物格式、透明通道约束与单色 template 适配要求。

## Requirements

### Requirement: 统一品牌图标源

桌面端与移动端的可安装应用图标 MUST 由根目录 `logo.svg` 派生，视觉 MUST 为品牌蓝 `#0159c3` 底板与白色 A 字箭头；MUST NOT 使用 Electron、Expo 或其他框架的默认图标。桌面安装包 MUST 为 macOS、Windows、Linux 提供该图标；移动端 MUST 提供应用图标、Android adaptive foreground/背景色与 Android 13 monochrome 变体。移动端启动图标 MUST 不透明且不含 alpha 通道；adaptive/monochrome 变体 MAY 保留透明背景。生成后的图标资源 MUST 随仓库提交，`logo.svg` 变更后 MUST 重新生成。

#### Scenario: [app-branding/desktop-icons] 桌面安装包使用品牌图标

- **WHEN** 构建 macOS、Windows 或 Linux 桌面安装包
- **THEN** 产物中的应用图标由 `logo.svg` 派生，且不是 Electron 默认图标；窗口/任务栏与安装器使用同一品牌图形

#### Scenario: [app-branding/mobile-icons] 移动端使用品牌启动图标

- **WHEN** 对移动端执行 prebuild 或构建安装包
- **THEN** 应用启动图标、Android adaptive icon 与 monochrome 变体来自品牌资源，背景色为 `#0159c3`，启动图标不含 alpha 通道，且不是 Expo 默认图标

### Requirement: 托盘单色变体

macOS 托盘图标 MUST 使用单色 template 图像并适配浅色/深色菜单栏；Windows/Linux 托盘图标 MUST 使用彩色品牌图像。各平台托盘图标 MUST 与桌面应用图标使用同一 `logo.svg` 字形来源。

#### Scenario: [app-branding/tray-template] 平台托盘图像

- **WHEN** 桌面端在 macOS 或 Windows/Linux 创建托盘图标
- **THEN** macOS 使用单色 template 变体、Windows/Linux 使用彩色变体，二者均来自 `logo.svg` 派生字形

### Requirement: 移动端品牌启动屏

移动端启动屏 MUST 使用由 `logo.svg` 派生的白色 A 字箭头与品牌蓝 `#0159c3` 背景，MUST NOT 使用 Expo 或其他框架的默认占位图。启动屏 MUST 在应用首帧就绪后自动隐藏，MUST NOT 加入固定延时或网络阻塞。

#### Scenario: [app-branding/mobile-splash] 移动端启动屏显示品牌 logo

- **WHEN** 冷启动移动端应用
- **THEN** 启动屏显示品牌蓝背景与白色 agentgo logo，应用就绪后自动隐藏，不出现 Expo 默认占位图
