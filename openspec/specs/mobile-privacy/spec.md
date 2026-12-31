# mobile-privacy Specification

## Purpose

面向通过手机操控配对电脑的用户，说明将要向谁提供什么信息，限定 iOS 设备权限、非必要传输和更新行为。

## Requirements

### Requirement: iOS 公开信息
iOS MUST 在登录和设置中提供可读的通过系统浏览器打开的隐私政策、服务条款及支持渠道，中英文相机说明 MUST 覆盖扫码、拍照及其用途，图库说明 MUST 解释图片传输。iOS MUST NOT 经业务渠道检查或强制升级。

#### Scenario: [mobile-privacy/policy] 登录前与配对后
- **WHEN** 用户访问登录或设置界面
- **THEN** 可打开对应语言的公开政策和服务条款，且无业务更新检查或入口

#### Scenario: [mobile-privacy/camera] 系统用途说明
- **WHEN** 系统选择英语或简体中文
- **THEN** 相机及照片说明用相应语言描述真实用途

### Requirement: 接收方与授权
iOS MUST 在首次将任务内容交给第三方模型前明确告知接收方、数据与用途，可拒绝或撤销共享。同意后 MUST 持久记住并在后续会话、重启应用或接收方与端点变化时不再询问；只有撤回后 MUST 在下次外发前重新确认。目标不明确或提交时实际路由与预检不符 MUST 拒绝转发。

#### Scenario: [mobile-privacy/authorize] 首次确认与撤回
- **WHEN** 首次外发，或撤回后再次外发
- **THEN** 未确认不得转发，拒绝不丢草稿且仍可查看历史；同意后持久记住，后续新会话、重启应用或更换接收方都不再确认，撤回后下次外发重新确认

#### Scenario: [mobile-privacy/route] 电脑校验
- **WHEN** 经授权提交时电脑实际解析的模型与提交的接收方不符
- **THEN** 电脑拒绝该次提交且不暴露密钥，允许重试
