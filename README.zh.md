[English](README.md) | 中文

# agentgo

在一个地方使用和管理多个 AI 编程 Agent —— 桌面端与移动端。

agentgo 把 Claude Code、Codex、Gemini、opencode、Qwen、Kimi、DeepSeek 等 Agent 放进同一个工作区。你可以在电脑上管理项目和会话，在对话中随时切换模型，也能在手机上接着做同一件事。

## 产品特性

- **一个工作区，统一使用多个 Agent** — 通过同一个界面使用 Claude Code、Codex、Gemini CLI、opencode、Qwen Code、Kimi CLI 和 DeepSeek Harness，支持流式输出、权限确认、中断和计划审批。
- **在会话中切换 Agent CLI** — 无需新建对话，就能从 Claude Code 切换到 Codex 或其他已安装的 Agent。对话历史会保留，上下文会带入新 Agent；如果当前模型不被支持，会自动选用可用模型。
- **按会话切换模型** — 可以在下一轮对话前更换模型与思考强度，而不丢失上下文。支持添加自定义供应商，并由内嵌模型网关在 Anthropic、OpenAI 与 Gemini 协议之间转换。
- **项目、分支与 worktree** — 登记本地项目，创建和使用 Git 分支或 worktree，让每个会话与项目保持关联。在对话旁查看文件变更和 Git 状态。
- **桌面端与手机端，同一条工作流** — 使用 Electron 桌面端或 iOS、Android 应用。手机可以通过扫码或登录凭证完成配对，在多台电脑之间切换，并在断线后继续会话。中继只转发密文，配对密钥不会离开你的设备。
- **Agent 与供应商管理** — 检测、安装、升级 Agent CLI 并设置默认版本。管理模型供应商，查看 token 用量与回合统计。
- **可自托管，也可直接分发** — 运行自己的 Go + MySQL 服务端，使用 GitHub 登录（可选限制为组织成员）。提供桌面端与移动端安装包，以及带完整性校验的在线更新。

## 反馈与贡献

如果你有产品建议，或在使用中遇到了 Bug，欢迎通过 Issue 向我们反馈。我们始终虚心接受社区的意见，也会认真对待每一份建议和问题。如果你愿意参与改进，欢迎提交 Pull Request，期待与你一起把 agentgo 做得更好。

也欢迎扫描下方二维码加入讨论群，与开发者和其他用户交流：

<img src="assets/discussion-group.jpg" alt="讨论群二维码" width="200">

## 自部署服务端

你也可以在自己的服务器或本机上运行 agentgo 服务端（Go + MySQL），需要 Docker Engine 与 Docker Compose v2.17+。

1. **创建 GitHub OAuth App**：在 GitHub **Settings → Developer settings → OAuth Apps** 新建应用并勾选 **Enable Device Flow**，记下 Client ID（不需要 Client secret，回调地址不参与登录）。
2. **配置服务端**：`deploy/.env` 不入库，执行 `cp deploy/.env.example deploy/.env`（或直接运行 `./deploy-server.sh` 自动生成）后编辑 `deploy/.env`，填写 `AGENTGO_GITHUB_CLIENT_ID`；对外部署时设置 `AGENTGO_SERVER_PRODUCTION=1`，用 `openssl rand -hex 32` 生成并配置 `AGENTGO_SERVER_JWT_SECRET`，并修改 MySQL 口令。包括组织登录限制、绑定地址、升级检查、COS 文件存储在内的所有变量说明见 [`deploy/.env.example`](deploy/.env.example)。
3. **启动**：在仓库根目录执行 `./deploy-server.sh`，会构建镜像并启动服务端与 MySQL；用 `./deploy-server.sh ps|logs|down` 管理，更新代码后重新执行该脚本即可升级，默认在服务启动时自动执行数据库迁移，无需手工执行 SQL（迁移失败时服务不会启动，按日志提示处理后再重启）。如需人工执行迁移，可在 `deploy/.env` 设置 `AGENTGO_SERVER_DB_AUTO_MIGRATE=false`，按 [`docs/database-schema.md`](docs/database-schema.md) 的手动步骤先执行 SQL 再升级；服务默认监听 `http://<主机>:10000`（健康检查 `/healthz`）。
4. **连接客户端**：桌面端在 **设置 → 服务器** 填写服务端地址并登录 GitHub；手机端在桌面端 **设置 → 移动端访问** 扫码或粘贴登录凭证即可，凭证会自动携带服务器地址。

## 开发

前置条件：Node.js 24（见 `.nvmrc`）、pnpm，以及用于本地服务端的 Docker。构建 Android 和 iOS 还需要对应的平台工具链。

首次安装依赖：

```bash
nvm use
pnpm install
```

首次启动服务端前，复制 `deploy/.env.example` 为 `deploy/.env`（或直接运行 `./deploy-server.sh` 自动生成）并填写 `AGENTGO_GITHUB_CLIENT_ID`。

### 脚本

- `./deploy-server.sh` — 构建并启动本地 Go 服务端与 MySQL；用 `ps`、`logs`、`down` 查看状态或停止。
- `./dev-desktop.sh` — 构建本地 Daemon 并以开发模式启动桌面端；`--clear-data` 清空本地 Daemon 数据。
- `./dev-android.sh` — 在模拟器或已连接真机上构建并启动 Android 应用；支持 `--release`、`--device <serial>`、`--clear-data`。
- `./dev-ios.sh` — 在模拟器或真机上构建并启动 iOS 应用；支持 `--device`、`--clear-data`，`./dev-ios-sim.sh` 为模拟器快捷方式。
- `./build-release.sh` — 构建发布产物：Android APK、macOS dmg、iOS IPA，以及 Windows 与 Linux 桌面安装包；用 `--android`、`--macos`、`--ios` 或 `--all` 选择目标。
- `./install-tart-vm.sh`、`./dev-tart-vm.sh` — 将桌面端安装到 Tart macOS 虚拟机，并在开发过程中快速刷新。

完整参数见各脚本顶部注释（支持 `--help` 的脚本也可查看）。测试规范见 [`docs/testing.md`](docs/testing.md)，行为规格见 [`openspec/specs/`](openspec/specs/)。

## 隐私说明

### 端到端加密

桌面端与移动端之间中继的会话内容采用端到端加密。配对密钥只保存在你的设备上，中继只转发密文。

## 开源协议

MIT，详见 [LICENSE](LICENSE)。
