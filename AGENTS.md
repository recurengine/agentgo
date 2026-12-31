# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex, etc.) when working with code in this repository.

## 文档位置

**权威与优先级（摘要）**

- 系统行为需求（可验收的 WHAT）以 `openspec/specs/` 为唯一权威；`docs/` 是产品意图、架构、技术选型、测试标准与设计依据，不是行为验收契约。
- 行为表述冲突时以 specs 为准并修正 docs；新增或改变行为必须先建 OpenSpec change，完成后同步到 specs。
- 测试实践以 `docs/testing.md` 为规范；Scenario 锚点、Test Mapping 与分层测试任务规则见其 §9。

- `README.md` — 项目简介与顶层仓库结构。
- `docs/testing.md` — 规范性测试规格：测试分层、目录与命名、测试替身、隔离与确定性、工具链、覆盖率与 CI 门禁、OpenSpec 追溯（§9）。
- 内部 E2E 环境说明（含凭据/地址）不在本仓库维护。
- `openspec/` — OpenSpec 工作区：`openspec/specs/` 是系统行为需求唯一权威；新能力放 `openspec/changes/<name>/`，完成后同步到 `openspec/specs/<capability>/spec.md`；`openspec/config.yaml` 为配置。
- `.agents/skills/` — OpenSpec skills 源文件；`.claude/skills/` 是指向它们的符号链接。

## 部署与本地调试

- 服务端本地调试统一使用 `deploy/compose.yaml` 的 Docker Compose 环境（Go 服务端 + MySQL 8.4），不要另起宿主机服务端/MySQL 作为默认调试环境。
- 一键部署/重建：`./deploy-server.sh`；停止：`./deploy-server.sh down`；日志：`./deploy-server.sh logs`；状态：`./deploy-server.sh ps`。
- **规则**：任何 `apps/server` 代码变更后，必须先重新执行 `./deploy-server.sh`，再做联调或验证；`docker compose restart` 不会重新编译代码。
- 默认地址：服务端容器内监听 `8080`，默认发布到宿主机 `0.0.0.0:10000`（本机 `http://127.0.0.1:10000`，局域网 `http://<LAN IP>:10000`；`/healthz`）；MySQL 容器内 `3306`，不发布宿主机端口（仅 Compose 网络内 `mysql:3306` 可达）；Android 模拟器使用 `10.0.2.2:10000`。`./dev-desktop.sh` 默认使用检测到的局域网地址。登录使用 GitHub OAuth App Device Flow，必须配置 `AGENTGO_GITHUB_CLIENT_ID`；服务端监听局域网，仅限可信网络。
- 服务端环境变量契约以 `deploy/.env.example` 为准；`deploy/.env` 由 `./deploy-server.sh` 首次运行时从模板复制生成，仅存于本机、不入库。
- 本地数据隔离：正式包使用 `~/.agentgo` 与默认桌面 userData/日志；`./dev-desktop.sh` 使用独立的 `~/.agentgo-dev`（可用 `AGENTGO_DEV_HOME` 覆盖），其 daemon、桌面 userData（`desktop-user-data`）与日志（`desktop-logs`）都在该目录下，两边可同时运行。

## 开发说明

### 真实 Agent 冒烟与供应商 API Key

- 单元、集成与 E2E 测试默认使用 fake Agent/provider，不访问外网，不需要 API Key。
- 需要真实模型供应商时使用环境变量 `DEEPSEEK_API_KEY`（DeepSeek API Key）：`DEEPSEEK_API_KEY=... pnpm smoke:real -- --agent deepseek`。`pnpm smoke:real -- --agent deepseek` 会自动读取它；也可以显式传 `--api-key` 或使用 `AGENTGO_SMOKE_API_KEY`，优先级为 `--api-key` > `AGENTGO_SMOKE_API_KEY` > `DEEPSEEK_API_KEY`。
- 多供应商测试：如需测试 opencode 等其他供应商，可使用 `OPENCODE_API_KEY`（opencode Zen/Go API Key）；本机已写入 `~/.zprofile` 的 `# agentgo 本地调试` 段，`OPENCODE_ZEN_API_KEY` 为兼容别名。
- 密钥只通过 shell 环境注入，不要写入仓库、提交到 git 或输出到日志。

### Daemon SQLite schema

- 迁移目录和编写规则见 [`docs/database-schema.md`](docs/database-schema.md)。SQLite 迁移放在 `apps/daemon/schema/`，启动时自动发现并按编号应用；每份迁移在一个事务中执行。
- 改变既有数据结构时 MUST 在迁移内完成数据迁移，MUST NOT 要求用户删除本地数据库重建。
- 本地调试需要全新数据库时，可删除默认路径 `~/.agentgo/daemon/state.db`（配置了 `AGENTGO_HOME` 时为 `$AGENTGO_HOME/daemon/state.db`）及 `state.db-wal`、`state.db-shm` 后重启重建。
- 同版本但 seed 内容变化（`buildId` 不同）时，`daemon ensure` 会原子刷新 `~/.agentgo/daemon/versions/<version>`；若 `current` 指向更高版本，按永不降级规则需删除 `~/.agentgo/daemon/versions/<version>`（或整个 `versions` 目录）。
- 通过 `./dev-desktop.sh` 自动重置本地库前，会先把原库备份为 `$AGENTGO_HOME/daemon/state.db.bak-<YYYYMMDD-HHMMSS>`；`--clear-data` 不备份。

### 服务端 MySQL schema

- 迁移目录和编写规则见 [`docs/database-schema.md`](docs/database-schema.md)。SQL 放在 `apps/server/schema/` 并与加载代码同目录嵌入；默认 `AGENTGO_SERVER_DB_AUTO_MIGRATE=true`，启动时在开始监听前自动执行迁移并对已执行文件做摘要校验。
- 设置 `AGENTGO_SERVER_DB_AUTO_MIGRATE=false` 后，启动不自动建库、不执行迁移，也不校验迁移状态；需在升级服务前人工执行 `apps/server/schema/` 中未应用的 SQL 并维护 `_migration` 记录。
- 除初始文件外，一份迁移只写一条 SQL（一个 `ALTER` 中的多个子句算一条）。MySQL DDL 不能回滚，自动执行前会记为 `running`；失败后须确认数据库状态再处理 `_migration` 记录。

## 公开仓库与敏感信息

本仓库对外公开，代码、测试、文档（含 openspec、注释、fixture 与示例）中的任何内容都会被看到。

- 不要写入或提交真实凭据：API Key、访问令牌、密码、私钥、证书、签名密钥；只通过环境变量注入，配置示例留空或使用占位符。
- 不要暴露个人或内部信息：开发者本机用户名与主目录路径、个人邮箱、内部项目/公司名称、内网地址与内网域名、未公开环境（测试/预发/生产内部）的主机名、真实局域网 IP、设备 UDID、真实会话或日志内容。
- 测试与文档示例一律使用占位值，例如 `/Users/alex`、`projects/acme/demo-app`、`api.example.com`、`192.0.2.x` / `198.51.100.x` 等保留地址。
- 仅已公开的产品标识（如官方域名 `agentgo.club`、`dev@agentgo.club`、`com.recurrengine.agentgo` 包名）可以写入；不确定是否可公开时先按不可公开处理并询问。
- 提交前用 `git diff` / `git status` 自查；不要用打包本地目录的方式发布，被忽略的本地文件（`data/`、`release/`、`~/.agentgo`、`.claude/settings.local.json` 等）不应进入公开产物。

## 提交说明
- 默认开发完不要自动提交，除非特别说明
- 如果没有特别说明，默认提交到当前分支
- 不要添加AI署名
- 提交信息使用以下格式：首行为 `<type>(<scope>): <摘要>`（Conventional Commits），空一行后用 `-` 列表说明具体改动要点；文档或配置类改动可省略 scope。

  示例：
  ```
  feat(module): 简要描述本次改动

  - 改动要点一
  - 改动要点二
  ```
