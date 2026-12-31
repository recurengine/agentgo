# @agentgo/mobile

Expo React Native 手机端：扫码 / 登录凭证登录、自动电脑配对、远程会话与游标重连。

## 开发

```bash
pnpm install
pnpm --filter @agentgo/mobile typecheck
pnpm --filter @agentgo/mobile test
```

## Android 构建

```bash
pnpm --filter @agentgo/mobile prebuild
pnpm --filter @agentgo/mobile build:android
# 产物：android/app/build/outputs/apk/release/app-release.apk
```

`android/`、`ios/` 为 prebuild 生成物，不入库；需要 JDK 17 与 Android SDK（compileSdk 由 Expo SDK 58 决定）。

正式发布签名通过环境变量注入，仓库内不保存 keystore 与密码（`plugins/withAndroidReleaseSigning.js` 在 prebuild 时生成 release signingConfig）：

- `AGENTGO_ANDROID_KEYSTORE_FILE`：keystore 绝对路径
- `AGENTGO_ANDROID_KEYSTORE_PASSWORD`
- `AGENTGO_ANDROID_KEY_ALIAS`
- `AGENTGO_ANDROID_KEY_PASSWORD`

四个变量齐全时 `assembleRelease` 使用 release 签名；未设置时回退到 Expo 模板的 debug keystore（仅用于本地构建/内部分发，不能用于 APP 备案或正式分发）。正式签名材料由发布方自行保管，不纳入本仓库。
本地模拟器运行：

```bash
$ANDROID_HOME/emulator/emulator -avd Pixel_10_Pro
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

从仓库根一键构建并部署（复用/启动模拟器，默认 debug + Metro）：

```bash
./dev-android.sh                     # debug APK + Metro
./dev-android.sh --release           # release APK（不依赖 Metro）
./dev-android.sh --device <serial>   # 安装到 adb 真机
./dev-android.sh --clear-data        # 清除 App 所有数据再启动（真机卸载后重装）
```

首次运行前确保已执行 `pnpm install`；`./dev-android.sh --help` 查看完整参数。

## iOS 构建与真机调试

`ios/` 同样由 prebuild 生成，不入库。真机调试使用开发证书 + 描述文件手动签名：

- Bundle ID：`com.recurrengine.agentgo`
- Team ID 通过 `AGENTGO_IOS_TEAM_ID` 提供（`app.json` 不再存放 `ios.appleTeamId`）
- 描述文件名通过 `AGENTGO_IOS_PROVISIONING_PROFILE` 提供（脚本默认 `agentgo-dev`）
- 签名证书、描述文件与 Team 信息由发布方自行保管，不纳入本仓库

```bash
pnpm --filter @agentgo/mobile prebuild:ios
cd apps/mobile/ios && pod install
```

重新生成工程后，在 Xcode 的 Signing & Capabilities 中确认目标为手动签名，并选择你的 Team 与描述文件。

真机运行（手机与 Mac 处于同一局域网，Metro 默认 8081）：

```bash
pnpm --filter @agentgo/mobile start
cd apps/mobile/ios
xcodebuild -workspace agentgo.xcworkspace -scheme agentgo -configuration Debug \
  -destination 'id=<设备UDID>' -derivedDataPath build build
xcrun devicectl device install app --device <设备UDID> build/Build/Products/Debug-iphoneos/agentgo.app
xcrun devicectl device process launch --device <设备UDID> com.recurrengine.agentgo
```

Debug 构建会把 Metro 所在 Mac 的局域网 IP 写入 App 包内的 `ip.txt`，App 启动时据此连接 Metro 实现热更新；iOS 首次会请求「本地网络」权限，需要允许。`app.json` 已为 iOS 放开 ATS 明文 HTTP 和本地网络访问（`NSAppTransportSecurity`、`NSLocalNetworkUsageDescription`）。

发布包构建（Release archive；默认按 development 导出，正式发布使用 App Store 导出与发布证书）：

```bash
./build-release.sh --ios
# 产物：release/ios/agentgo-<version>-<sha12>[-dirty]-ios.ipa
```

可选环境变量：`AGENTGO_IOS_TEAM_ID`（必填，需显式提供）、`AGENTGO_IOS_CONFIGURATION`（默认 `Release`；可选 `Debug`/`Release`）、`AGENTGO_IOS_PROVISIONING_PROFILE`（默认 `agentgo-dev`）、`AGENTGO_IOS_SIGNING_IDENTITY`（默认 `Apple Development`）、`AGENTGO_IOS_EXPORT_METHOD`（默认 `development`）。`--all` 会同时构建 Android、macOS 与 iOS；无参数时在 macOS 上构建三端，非 macOS 上只构建 Android。

中继需要服务端与 Daemon；`tests/cases/mobile-daemon` 的慢速 Maestro 用例会自动启动它们，生成一次性登录凭证并通过 `adb reverse` 交给模拟器。开发时 `./dev-desktop.sh` 默认把桌面端 `serverUrl` 指向本机局域网地址，真机与桌面在同一 Wi-Fi 且未开启 AP 隔离时可直接扫码登录。

## 接收分享与打开文档

已登录后可通过会话列表右上角「处理文件」打开手机收件箱。来自其他应用的文件先保存在手机，电脑离线时也能填写要求。点击「开始处理」后，所选电脑会自动创建或复用「文件处理」项目。可在手机和桌面端的项目列表中找到这些会话。每个新会话使用独立目录 `~/AgentGo/Inbox/<任务标识>/`，也可从该项目手动新建。若选择已有空闲会话，文件会发到原会话，项目和工作目录保持不变。文档按工作区路径交给 Agent，结果建议写入 `output/` 并返回链接；预览时可通过分享按钮导出。二进制文件需要电脑端可用的文件中转能力。

每次最多 4 件，每件不超过 100 MiB，使用 256 KiB 分块上传。支持以下文件。

- PDF、DOCX、XLSX、PPTX。
- UTF-8 文本与数据文件，包括 TXT、MD、Markdown、MDX、CSV、TSV、LOG、JSON、XML、YAML、YML、SQL。
- UTF-8 网页和源码文件，包括 HTML、HTM、CSS、JS、MJS、JSX、TS、TSX、SVG、Vue、Svelte 和 PY。导入时只接收本地文件，不自动抓取网页、加载资源或执行脚本。
- PNG、JPG、JPEG、GIF、WebP。HEIC 和 HEIF 会在手机转为 JPEG。超过 10 MiB 的图片以文件卡片展示。

能否解析扫描件或转换格式取决于电脑端工具和权限。聊天内「+ → 选择文件」与图片选择一样，选定后即在配对电脑上暂存。

原生入口由 `plugins/withFileIntake.js` 和本地 Expo 模块 `modules/file-intake` 提供。更新这些文件或分享扩展后需要重新 prebuild，iOS 还要执行 `pod install`。Expo Go 无法验证该入口。

- Android 通过系统分享、打开方式或文件选择器接收 `content://`，不需要整盘读取权限。若来源只报告通用的 `application/octet-stream`，仍可选择 AgentGo，导入时按扩展名白名单过滤，电脑端再校验内容。
- iOS 的「用 AgentGo 打开」进入主应用。分享面板的 AgentGo 扩展把文件保存到 App Group，显示提示后回到来源应用。用户下次打开 AgentGo 时才读入待处理队列。
- iOS 真机为主应用和 `com.recurrengine.agentgo.ShareExtension` 都启用 App Group `group.com.recurrengine.agentgo`，重新生成并安装两个描述文件。手动签名脚本分别读取 `AGENTGO_IOS_PROVISIONING_PROFILE` 和 `AGENTGO_IOS_SHARE_PROVISIONING_PROFILE`（开发默认 `agentgo-dev`、`agentgo-share-dev`），对应 Xcode 自定义构建设置 `AGENTGO_APP_PROFILE` 和 `AGENTGO_SHARE_PROFILE`。

### 跨 App 验证

1. 使已配对的电脑离线，冷启动前从系统文件管理器分享一个 PDF，检查待处理队列和文件名，确认没有发送。iOS 从共享面板返回后手动打开 AgentGo。
2. 再通过其他应用「打开方式」导入同名文件，切换前后台后确认两份文件各出现一次，重启后仍可分别丢弃或提交。
3. 从系统文件选择器取消，确认不产生新任务。通过多选导入 HTML、文档和图片，验证 100 MiB 边界，再用 5 个文件、超出 1 字节的文件和不支持的格式分别验证错误提示。
4. 配对电脑上线后确认处理，查看输出文件，再分享到系统面板。用具体来源应用（例如微信）复测其确实提供原始文件，只有链接的分享不会被自动下载。
