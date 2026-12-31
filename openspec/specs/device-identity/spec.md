# device-identity Specification

## Purpose

定义桌面端与移动端安装级设备标识的生成、持久化与使用，确保同一安装在重装或清除数据前保持同一标识。

## Requirements

### Requirement: 安装级设备标识

桌面端和移动端 MUST 在安装后首次运行时生成不可预测的随机设备标识并在本机持久化。该标识 MUST 独立于账号登录状态、服务器地址和移动端的当前电脑选择，MUST 在重启、应用升级、退出登录、切换账号或切换服务器后保持不变。只有重装应用或清除应用数据才 MAY 产生新标识。桌面端向服务端注册电脑、移动端配对与中继 MUST 使用该标识。

#### Scenario: [device-identity/desktop-stable-id] 桌面安装标识稳定
- **WHEN** 桌面端首次运行得到设备标识，之后重启、退出登录或切换服务器
- **THEN** 再次注册时使用同一个设备标识

#### Scenario: [device-identity/mobile-stable-id] 移动安装标识稳定
- **WHEN** 移动端首次运行得到设备标识，之后退出登录、切换账号或重建本地登录状态
- **THEN** 配对与中继仍使用同一个设备标识
