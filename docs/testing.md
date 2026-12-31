# agentgo 测试技术规格

> 状态：草案（v1.0.0 前期）
> 适用范围：`packages/*`、`apps/*`、`tests/*`、`scripts/*` 及后续新增模块

本文定义 agentgo 的测试分层、目录与命名、测试替身策略、隔离规则、工具链、覆盖率与 CI 门禁。文中 **MUST / MUST NOT / SHOULD** 为规范性要求；与本文冲突的测试写法以本文为准。

---

## 1. 目的与范围

agentgo 是"多进程 + 多协议 + 本地权威数据 + 打包分发"的系统。测试的首要目标不是追求覆盖率数字，而是用最低成本证明以下高风险行为：

1. 会话/轮次状态机与切换规则；
2. 事件信封、游标与断线续传；
3. 多进程生命周期与协议帧；
4. 本地 SQLite 与远端 MySQL 的持久化语义；
5. 租约/fencing、中继密文、多租户隔离；
6. 打包产物归属、升级与哈希一致性。

本文适用于所有新增与修改代码。初始化阶段先落骨架，再按纵向切片生长。

---

## 2. 术语与分层模型

### 2.1 层级定义

| 层 | 定义 | 允许的真实依赖 | 时间预算 |
|---|---|---|---|
| **单测** | 单进程内、单模块的纯逻辑或单对象行为；端口全部用内存 fake，时钟注入 | 内存、纯函数、fake port、fake clock | 单例 <10ms，文件 <2s |
| **进程内集测** | 单进程内，至少一个边界是真实的：真 SQLite、真 MySQL、真 loopback、真子进程、真临时文件系统 | 上述真实适配器之一；只启动一个产品进程 | 单例 0.1–2s，文件 <10s |
| **契约测试** | 同一 port 或 wire 契约的所有实现必须一致；归入集测阶段执行 | 真实 wire、假第三方协议端点 | 单适配器 <10s |
| **跨进程集测** | 多个真实构建产物经真实 socket 通信，验证协议链路 | fat CLI、Daemon seed、server 二进制、fake Agent CLI | 单 case <120s |
| **端测** | 用户旅程与打包验证：CLI 安装/启动 Daemon、Desktop 启动、移动端配对、安装包归属 | 构建产物 + 真实协议 + 临时 `AGENTGO_HOME` | 单 case <120s |

术语说明：

- 根级 `tests/` 称为"跨进程/跨应用集成测试"，由根 `test:e2e` 驱动。本文保留该脚本名，但把其中**协议链路级**用例归为"跨进程集测"，把**用户旅程/打包级**用例归为"端测"。
- "集测"不是"缩小版端测"。集测的职责是"一个进程 + 一个真实边界"。

### 2.2 判定规则

**MUST** 按以下顺序选择最低足够层：

```
单测 → 进程内集测 → 契约测试 → 跨进程集测 → 端测
```

- 能在单测证明的行为，MUST NOT 下沉到集测。
- 能用一个真实边界证明的行为，MUST NOT 拉起整条链路。
- 只有跨真实进程、或必须验证构建产物时才写 `*.e2e.ts`。
- 端测只覆盖关键用户旅程与打包不变量，MUST NOT 穷举 UI 状态或错误分支。

### 2.3 各层禁止事项

| 层 | MUST NOT |
|---|---|
| 单测 | 网络、子进程、SQLite/MySQL、Docker、Electron、真实 `~/.agentgo`、真实定时器 |
| 进程内集测 | 同时拉起 Daemon + Server + CLI + Desktop；GUI；打包产物 |
| 契约测试 | 为生成代码写业务断言；只测适配器专属逻辑 |
| 跨进程集测 | 穷举 UI 状态；断言 LLM 文本；压测 |
| 端测 | 每个权限组合、每个表单校验、视觉细节、LLM 输出内容 |

---

## 3. 目录结构与命名

### 3.1 放置规则

| 内容 | 位置 | 命名 |
|---|---|---|
| 单测 | 与被测代码同目录 | `*.test.ts`；Go 同包 `*_test.go` |
| 进程内集测 | 与被测代码同目录 | `*.integration.test.ts` |
| 契约 / 一致性 | 各包 `conformance/` | `*.test.ts` 或 `*.conformance.test.ts` |
| 跨进程集测 / 端测 | 根 `tests/cases/<链路>/` | `*.e2e.ts` |
| 公共编排 | 根 `tests/harness/` | — |
| 测试夹具 | 根 `tests/fixtures/` | — |
| Go 服务端测试 | `apps/server` 被测包内 | `*_test.go` |

规则：

- **MUST** 把单测放在被测代码旁；**MUST NOT** 在根 `tests/` 放单元测试。
- 根 `tests/` **MUST NOT** 成为 pnpm workspace 包，**MUST NOT** 有自己的 `package.json`；由根 `package.json` 的 `test:e2e` 驱动。
- 测试代码 **MUST** 通过包 `exports` 导入，**MUST NOT** 深导入 `@agentgo/*/src/...`。
- 生成代码目录（`packages/proto/src/gen`、`apps/server/pkg/gen`）**MUST NOT** 放业务测试。

### 3.2 跨进程用例分组

| 目录 | 覆盖链路 | 默认 CI |
|---|---|---|
| `tests/cases/cli-daemon/` | fat CLI → `daemon ensure/start/stop/status`、`endpoint.json` 与 token | 是 |
| `tests/cases/daemon-server/` | 注册、手机中继只转发密文 | 是 |
| `tests/cases/packaging/` | fat CLI 哈希一致、`install.json` owner、升级归属 | 是 |
| `tests/cases/desktop-daemon/` | 渲染进程 ↔ loopback Connect、`SubscribeEvents` 续传 | nightly |
| `tests/cases/mobile-daemon/` | 登录凭证、事件推送 + 游标拉取、多电脑 | nightly / manual |

---

## 4. 测试替身与依赖策略

### 4.1 核心原则：fake-at-ports

**MUST** 在端口边界使用内存实现替换外部依赖，保持真实调用路径。

**MUST NOT** 使用 `vi.mock('@agentgo/...')`、Jest 模块 mock 或类似手段切断被测模块自身的依赖图。需要替换的行为应通过端口注入。

### 4.2 必须真实，不得 mock

以下边界 **MUST** 使用真实实现：

- 自有协议：Connect、gRPC-Web、WSS。用真实 in-process server、真实 loopback 或真实 WebSocket。
- 数据库：Daemon 用真实 SQLite；Go 用真实 MySQL 容器。
- 加密：真实 `@agentgo/crypto` 实现 + 固定测试向量 + 篡改用例。
- 文件原子写、`rename`、权限：真实临时目录。
- Agent 子进程生命周期：真实 fake CLI 子进程，验证进程树清理。

### 4.3 必须 fake 的边界

| 边界 | 替身 | 放置 |
|---|---|---|
| `SessionWorker` | 脚本化内存实现：事件序列、权限 gate、abort | `packages/core/src/testing/` |
| `EventSink` | 内存追加 + 按游标读 + 可选压缩 | `packages/core/src/testing/` |
| `PermissionBroker` | allow/deny/timeout + requestId 关联 | `packages/core/src/testing/` |
| `VcsClient` | branch/worktree map，可注入失败 | `packages/core/src/testing/` |
| `WorkspaceAllocator` | 确定性路径、碰撞注入 | `packages/core/src/testing/` |
| `ProviderAdapter` | 脚本化 normalized events、崩溃/权限 | `packages/provider/src/testing/` 或 `conformance/` |
| `Transport` / `fetch` | client 单测用 fetch stub；集测用真实 loopback | `packages/client/src/testing/` |
| LLM / 第三方 API | fake SDK transport 或 HTTP stub | 适配器测试 |
| GitHub OAuth/API | 进程内 HTTP fake（设备码、token、/user、/user/emails、组织成员） | server 单测/集测 |
| keychain / 系统服务管理器 | fake port | desktop / cli 单测 |
| 时钟 / 定时器 | 注入 `Clock`；必要时 fake timers | 各包 |

测试替身如需跨包复用，**MAY** 在对应包新增 `/testing` subpath export；该入口与生产入口同等受 `exports`、层序与依赖规则约束。

### 4.4 契约测试

- 所有 `provider-*` **MUST** 通过 `@agentgo/provider/conformance` 的参数化套件。新增适配器只注册 factory，**MUST NOT** 复制测试。
- `@agentgo/client` **MUST** 提供 `/server` 与 `/daemon` 两套 transport conformance。
- 事件信封与游标 **MUST** 做 round-trip 测试。
- proto 变更 **MUST** 通过 `buf lint`、`buf breaking` 与 `./scripts/generate-proto.sh --check`（等价于 `buf generate && git diff --exit-code`，在固定版本 Docker 环境中执行）。
- 建议增加 `tests/fixtures/wire/*.bin`：Go 编码 → TS 解码，反向再跑一次。

### 4.5 Fake Agent CLI 与 LLM fixture

- 统一使用 `tests/fixtures/fake-agent-cli/index.mjs`。
- 场景通过环境变量选择：`FAKE_AGENT_SCENARIO=happy|permission|crash|slow|flood|orphan`。
- 输出 **MUST** 确定性；**MUST** 支持 SIGTERM；**MUST** 写 PID，并在需要时派生孙进程以验证进程树清理。
- 归一化事件 fixture 放 `tests/fixtures/transcripts/*.jsonl`，仅保留 `{turn, seq, type, payload}`；**MUST NOT** 包含时间戳、随机 ID、真实 token。
- 原生 transcript 行 fixture 放 `tests/fixtures/transcripts/claude-lines/*.jsonl`：每行是 `{type, uuid?, parentUuid?, timestamp?, message?, isSidechain?, subpath?}` 等最小行信封；**MUST NOT** 包含真实模型输出、真实 token、可识别用户数据；断言时使用固定 uuid 与固定文本。Claude 原生尾随/播种测试也可在临时目录生成 JSONL，但必须使用固定 uuid 与固定文本。
- 原生上下文测试 **MUST** 覆盖：普通轮不注入文本历史；切换 Agent 只播种一次；切回旧 Agent 只注入 `covered` 之后的 delta；resume/attach 失败回退；播种行不进入 durable/客户端历史；native session id 不出现在 proto/mobile 事件或服务端存储。Fake ACP 与 Codex app-server 分别使用 `tests/fixtures/fake-acp-agent` 与 `tests/fixtures/fake-codex-app-server`。
- 测试 **MUST** 断言归一化事件序列、游标、权限关联；**MUST NOT** 断言 LLM 文本。
- CI **MUST NOT** 调用真实 LLM 或真实 Agent CLI。录制回放仅手动执行，产物脱敏后入库。

### 4.6 允许的 dev-only 例外

`packages/client/conformance` 可使用 `@connectrpc/connect-node` 搭 in-process server，但：

- 仅作为 devDependency；
- dependency-cruiser **MUST** 只允许 `packages/client/conformance/**` 引用；
- 生产代码 **MUST NOT** 引入 `connect-node`、`nice-grpc`、`@grpc/grpc-web` 或 `@connectrpc/connect-web` 之外的传输。

---

## 5. 隔离、确定性与防 flaky

### 5.1 文件系统与 home

- 每个 test/case **MUST** 使用 `fs.mkdtemp(os.tmpdir()/agentgo-test-*)` 创建独立目录，并显式设置 `AGENTGO_HOME`。
- **MUST NOT** 读写真实 `~/.agentgo`。harness 启动后 **MUST** 断言路径位于临时目录内。
- 失败时 **SHOULD** 保留 artifacts；成功时 **MUST** 清理临时目录。

### 5.2 端口与进程

- 服务端 **MUST** 使用 `listen(0)` 后读取实际地址；Daemon 端口 **MUST** 通过 `endpoint.json` 暴露。
- **MUST NOT** 使用"先找空闲端口、关闭、再启动"的 TOCTOU 写法。
- 跨进程 case **MUST** 使用独立进程、独立端口、独立数据库；**MUST NOT** 依赖上一个 case 的进程或状态。
- 进程等待 **MUST** 使用 `waitFor(condition, { timeout, interval })` 或事件 promise；**MUST NOT** 使用 `sleep`。

### 5.3 数据库

| 场景 | 规则 |
|---|---|
| Daemon SQLite | 每测试独立临时文件；执行真实 migrations；覆盖 WAL/重开/崩溃恢复 |
| Go MySQL | 每测试包一个 `mysql:8.4` 容器；每测试唯一 database；`db.Open` 首次调用应用手写 schema；`t.Cleanup` drop |
| 事务回滚 | 可用于普通 repository 测试；唯一约束、并发、多连接、DDL 测试 **MUST** 使用独立 database |
| 禁止 | 用 SQLite 代替 MySQL 验证 Go repository；共享 schema；全局种子数据 |

### 5.4 并行、重试与 quarantine

- 单测文件默认并行；进程内集测 `maxWorkers` 建议 2；E2E workers 建议 1–2。
- 共享全局资源的用例 **MUST** 显式串行，**MUST NOT** 用关闭并行来掩盖隔离缺陷。
- 本地运行 **MUST** 0 重试；CI **MAY** 最多 1 次重试。Go 测试 **MUST NOT** 自动重试。
- flaky 测试 **MUST** 打 `flaky` 标签，并记录 owner 与到期日；默认 CI **MUST** 排除，nightly 单独运行。**MUST NOT** 永久 quarantine。
- 测试 **MUST** 顺序无关；Go 使用 `-shuffle=on` 验证。

### 5.5 失败 artifacts

失败时 **SHOULD** 保留到 `test-results/<case>/<timestamp>/`：

- `home/`（临时 `AGENTGO_HOME`）
- `daemon.log`、`server.log`、容器日志
- `events.ndjson`
- 脱敏后的 `endpoint.json`
- Playwright trace / screenshot / video（桌面端）
- 最后 N 条事件与等待条件诊断

token、密钥、会话内容 **MUST** 在 artifacts 中脱敏。

---

## 6. 模块测试矩阵

### 6.1 共享包

| 模块 | 单测重点 | 集测 / 契约重点 | 最高价值不变量 |
|---|---|---|---|
| `packages/core` | 会话状态机 `completed/running/pending/ended`；running/pending 禁切 Agent；事件信封；游标比较；workspace 路径规范化 | 内存 `EventSink` 追加/按游标读取；状态机 property/model 测试 | 终态不可逆；resume 严格有序、不重不漏；running/pending 时切换被拒；路径不逃逸 workspace 根 |
| `packages/crypto` | seal/open、AAD、nonce 唯一、篡改检测、大 payload、固定向量 | Node WebCrypto 与 RN/WebCrypto 互开；WSS 帧大小 | 明文永不上线；篡改必失败；服务端无私钥 |
| `packages/proto` | 只做编译与类型检查，不写业务断言 | TS↔Go 二进制 golden round-trip；Connect error details；unknown fields | 字段号不复用；`buf breaking` 通过；跨语言 wire 一致 |
| `packages/client` | interceptor 注入 Bearer；错误映射；重试/退避（fake clock）；游标存储 | transport conformance：Connect、gRPC-Web、流取消、续传、CORS expose headers | token 只来自 `endpoint.json` 且不落日志；`connect-web` 只在此包；续传不重不漏 |
| `packages/provider` + `provider-*` | 能力映射；argv/env 构造；事件归一化 | 参数化 conformance：启动、流式事件、权限、取消、崩溃、stderr、退出码、恢复 | 所有适配器通过同一套；原始输出不越过归一化层；取消杀进程树；密钥不进 argv/日志 |
| `packages/agent-runtime` | 事件归一化；权限 requestId 关联；背压；worker 生命周期 | 真子进程 fake CLI：流、权限、abort、崩溃重启、孤进程清理 | 一逻辑会话一常驻 worker；无跨会话事件泄漏；共享包内无 `isDaemon` 分支 |
| `packages/config` | endpoint 校验；`install.json` owner 状态机；路径解析；settings schema | 原子写（临时文件 + rename/fsync）；崩溃恢复；并发写；0600 权限 | 不写 `AGENTGO_HOME` 之外；owner 单值；owner=desktop 时 CLI 禁自更新 |

### 6.2 应用与根级测试

| 模块 | 单测重点 | 集测 / 契约重点 | 端测覆盖 | 最高价值不变量 |
|---|---|---|---|---|
| `apps/daemon` | 会话编排（fake ports）；权限等待；Agent 切换规则 | 真 SQLite + migrations；RPC handler 跑在进程内 Connect server；`SubscribeEvents` 续传；单实例锁；`endpoint.json` 端口 0 + token；workspace 分配 | `cli-daemon`、`daemon-server` | 单实例；每 RPC 校验 Bearer；事件 append-only、游标递增；resume exactly-once；会话内容不出本机 |
| `apps/server` | auth 领域规则；GitHub Device Flow 策略；手机配对 | 真 MySQL + GORM + 手写 schema；唯一约束/事务；connect-go v2 Server（vanguardgrpc 注册）+ CORS；手机中继双端、离线不缓冲 | `daemon-server` | 只存元数据与客户端加密后的文件对象（COS 直连/local 中转，1h TTL）；中继不落盘、不缓冲、只见密文；device code 与 GitHub token 不落日志 |
| `apps/cli` | 命令解析；owner/update 决策；版本比较永不降级；安装脚本渲染 | 假 seed/假构建物跑 `daemon ensure`、handshake、doctor、endpoint 文件 | `cli-daemon`、`packaging` | Daemon 用 seed 内 Node；永不降级；owner=desktop 拒绝自更新；`install.json` 原子；token 不打印 |
| `apps/desktop` | RTL：会话组件、切换按钮 disabled、权限弹窗、登录引导；reducer/hook | renderer 数据层接进程内 Daemon client；`app://` 资源加载；无 IPC RPC | Playwright `_electron`：启动、会话、流式事件、权限、续传、登录边界 | RPC 全在渲染进程；生产不放行 `Origin: null`；token 不进 preload/window |
| `apps/mobile` | RNTL：登录门禁、多电脑切换、登录凭证添加电脑、游标列表、权限确认 | 注入 `expo/fetch` 的 transport 薄适配；共享 client conformance | Maestro（nightly/manual）：登录→配对→查看会话→继续对话→断线重连 | 必须登录；以本地 Daemon 为权威；游标拉取不丢事件；禁止混用传输库 |
| `tests/`（根） | harness 自测：临时 home、随机端口、wait/cleanup、日志脱敏 | 无（cases 即跨进程集测/端测） | 见 §3.2 | 绝不触碰真实 `~/.agentgo`；每 case 独立进程/端口/DB；只用构建产物 |
| `tests/cases/packaging/` | 版本比较/owner 策略单测放在 `cli`/`config` 包内 | 产物内容检查（seed、二进制、签名结构） | fat CLI ↔ 桌面自带 CLI SHA-256 相等；owner 迁移；升级/卸载；Windows `versions/current` | 同一构建产物哈希一致；owner 单写者；永不降级 |

---

## 7. 工具链与配置

### 7.1 TypeScript

- 测试框架：**Vitest**。根 `vitest.config.ts` 使用 `test.projects`：

| project | 范围 | 环境 |
|---|---|---|
| `unit-node` | `packages/*/src/**/*.test.ts`、`apps/{daemon,cli}/src/**/*.test.ts` | `node` |
| `desktop-ui` | `apps/desktop/src/renderer/**/*.test.tsx` | `jsdom` + React Testing Library |
| `integration` | `packages/*/src/**/*.integration.test.ts`、`apps/daemon/src/**/*.integration.test.ts` | `node`，`testTimeout: 10_000`，`maxWorkers: 2` |
| `conformance` | `packages/*/conformance/**/*.test.ts` | `node`，`testTimeout: 20_000` |

- 覆盖率：`@vitest/coverage-v8`。
- 桌面组件：RTL + `user-event`；断言可访问角色与可见行为；**MUST NOT** 对整棵 DOM 做大快照。
- 移动端：`jest-expo` + RNTL，是仓库中**唯一**的 Jest 岛；共享包仍用 Vitest。**MUST NOT** 在移动端使用 Vitest 跑 RN 组件。

### 7.2 桌面端测

- 使用 Playwright `_electron.launch`，只启动**构建后**的 `apps/desktop/out/main/index.js`；**MUST NOT** 在 Playwright 内启动 Vite dev server。
- 环境注入：临时 `AGENTGO_HOME`、`AGENTGO_E2E=1`、`AGENTGO_FAKE_AGENT`。
- `workers: 1`；trace/video 仅失败保留。
- **MUST** 断言：`app://` 资源加载、无 IPC RPC、`Origin` 为登记 origin 而非 `null`。

### 7.3 移动端测

- 优先 Maestro（YAML、跨平台、启动成本低），flow **MUST** 打 `slow` / `manual` 标签。
- 仅在需要原生级 mock 时使用 Detox。
- 本地启动模拟器使用根命令 `pnpm emulator`：
  - `pnpm emulator` 启动默认 AVD（`Pixel_10_Pro`），`--headless` 无窗口，`--app` 启动后安装 release APK 并打开 agentgo；
  - `--avd <name>` 切换 AVD，`--list` 列出可用 AVD，`--stop` 停止运行中的模拟器；
  - 脚本自动定位 Android SDK、复用已运行设备，并等待 `sys.boot_completed=1` 后才返回；完整参数见 `pnpm emulator --help`。
- 可通过 `AGENTGO_ANDROID_AVD` 指定默认 AVD，`AGENTGO_MAESTRO` 指定 Maestro CLI，`AGENTGO_ADB` / `AGENTGO_EMULATOR` 覆盖 SDK 工具路径。
- 未手动启动设备时，E2E harness 会自行以无窗口方式启动 AVD；默认 CI **MUST NOT** 运行模拟器/GUI 用例，nightly/manual 使用 `pnpm test:e2e:slow`。

### 7.4 Go

- 标准 `testing` + 可选 testify；**MUST** 使用 `go test -race -shuffle=on -count=1`。
- 集成测试 **MUST** 用 `//go:build integration` 或 `testing.Short()` 与单测分层。
- MySQL：`testcontainers-go` + `mysql:8.4`；每个测试包一个容器，每个测试唯一 database。
- Schema：`pkg/db` 启动时按序执行 `apps/server/schema/` 中尚未执行的迁移，执行记录在 `_migration` 表；迁移目录和规则见 [`database-schema.md`](database-schema.md)。迁移执行器直接使用 MySQL 测试库验证，相关改动影响 `pkg/db`、`apps/server/schema` 与 `pkg/testutil`。
- gateway：`httptest.NewServer` + connect-go v2 Server（vanguardgrpc 注册）；relay：真实 WebSocket 两端。

### 7.5 Proto / 契约

CI **MUST** 执行：

```bash
buf lint
buf breaking --against '.git#branch=main'   # 需要 fetch-depth: 0
./scripts/generate-proto.sh --check
```

### 7.6 根脚本（建议）

| 脚本 | 内容 |
|---|---|
| `test:unit` | Vitest `unit-node` + `desktop-ui` |
| `test:mobile` | 移动端 Jest/RNTL（`jest-expo`） |
| `test:integration` | Vitest `integration` |
| `test:contract` | Vitest `conformance` + buf 检查 |
| `test:go` | `go test -short ./... -race` |
| `test:go:integration` | `go test -tags=integration ./... -race` |
| `test:e2e` | 根 `tests/cases` 默认四组 |
| `test:e2e:slow` | 桌面/移动/手动用例 |
| `emulator` | 快速启动/复用 Android 模拟器（`--headless`、`--app`、`--stop`） |
| `lint:boundaries` | dependency-cruiser |

---

## 8. 覆盖率与 CI 门禁

### 8.1 覆盖率 Tier

| Tier | 范围 | lines / branches | 是否 gate |
|---|---|---|---|
| A | `core`、`crypto`、agent-runtime 归一化、provider 能力映射 | 90 / 85 | 是 |
| B | `client`、`config`、daemon `sessions/store/rpc`、server `auth/mobile` | 80 / 75 | 是 |
| C | CLI commands、desktop renderer、mobile features | 60 / 不设 | 仅报告 |
| 不 gate | `proto/src/gen`、`apps/server/pkg/gen`、i18n 文案表、design-tokens、Electron main/preload、服务安装脚本 | — | 否 |

- Go：`auth/org/environment` 目标 75%，整体 60%，`pkg/gen/` 不计。
- **MUST NOT** 用全局覆盖率阈值掩盖 Tier C，也 **MUST NOT** 为 adapter glue 写无意义断言凑覆盖率。
- 阈值在 Phase 1 结束后校准一次，之后只允许上调或保持。

### 8.2 CI 阶段

| 阶段 | 内容 | PR 预算 |
|---|---|---|
| 0 静态 | ESLint、typecheck、dependency-cruiser、`buf lint`、`buf breaking`、`scripts/generate-proto.sh --check` 无 diff | 4 min |
| 1 TS 单测 | `vitest run --project unit-node --project desktop-ui`；mobile Jest 单独 job | 5 min |
| 2 Go 单测 | `go test -short ./... -race` | 4 min |
| 3 契约 | provider conformance × 3 适配器、client transport conformance | 4 min |
| 4 进程内集测 | 真 SQLite、in-process Connect、真子进程 fake Agent | 8 min |
| 5 Go 集测 | testcontainers MySQL、手写 schema、connect-go/relay | 10 min |
| 6 构建 | turbo build、fat CLI、Daemon seed | 6 min |
| 7 默认跨进程/端测 | `cli-daemon`、`daemon-server`、`packaging` | 15 min |
| 8 nightly | desktop Playwright、mobile Maestro、macOS/Windows 签名公证、chaos、升级矩阵 | 15–30 min each |

规则：

- 合并队列 required：阶段 0–7。
- nightly **MUST NOT** 阻塞普通 PR。
- 时间预算为初始目标，超出时先拆 shard 或下沉层级，**MUST NOT** 直接放宽超时。
- 缓存：pnpm store、Turbo cache、Go module/build、`mysql:8.4` 预拉、Playwright browser。

### 8.3 标签体系

| 标签 | 含义 | 默认 CI |
|---|---|---|
| `slow` | 超过普通预算的用例 | 排除 |
| `manual` | 需要人工交互/模拟器 | 排除 |
| `flaky` | 已知不稳定，有 owner 与到期日 | 排除 |
| `requires-docker` | 需要 Docker/testcontainers | 按 job |
| `requires-macos` | 需要 macOS 签名/公证 | nightly |
| `requires-simulator` | 需要移动模拟器 | nightly |

---

## 9. OpenSpec 追溯

- 每个 `#### Scenario:` **MUST** 有稳定锚点：`capability/scenario-slug`，例如 `session-switch/running-turn-blocked`。
- 测试标题 **MUST** 引用锚点，**MUST NOT** 复制 WHEN/THEN 原文：

```ts
describe('[session-switch/running-turn-blocked] turn 进行中的切换规则', () => {
  it('running 或 pending 时拒绝切换 Agent', async () => {
    // ...
  })
})
```

- 每个 change 的 `design.md` **MUST** 包含 Test Mapping：

| Scenario | 最低层 | 测试文件 / 锚点 | 不变量 |
|---|---|---|---|
| `session-switch/running-turn-blocked` | unit | `packages/core/src/session/state-machine.test.ts` | running/pending 时不可切 |
| `events/resume-after-disconnect` | integration | `apps/daemon/src/rpc/subscribe.integration.test.ts` | 游标续传连续、无重复 |
| `relay/no-plaintext` | e2e | `tests/cases/daemon-server/relay-ciphertext.e2e.ts` | relay 帧/日志无明文哨兵 |

- `tasks.md` **MUST** 按受影响层列出测试任务；省略某层 **MUST** 写一行理由。
- 一个 scenario **MUST** 对应"最低足够层"；只有跨真实进程才上 E2E。
- 不要一开始构建重型 trace 工具；Phase 2 后如需要，再加 `scripts/check-spec-trace.ts`。

---

## 10. 安全与负向测试

以下行为 **MUST** 有显式负向测试：

1. 生产配置拒绝 `Origin: null`；`app://` origin 在白名单内。
2. GitHub 登录：组织非成员、授权拒绝、设备码过期、服务端未配置均不签发令牌；device code 与 GitHub token 不出现在日志。
3. token 不出现在日志、artifacts、错误消息中；每个 RPC 校验 Bearer。
4. relay 帧与日志不包含明文哨兵；离线不缓冲；服务端数据库无会话内容列。
5. `install.json` owner 规则：owner=desktop 时 CLI 禁自更新；marker 失效提示转 standalone。
6. 桌面自带 CLI 与独立发布 CLI 构建产物 SHA-256 相等。
7. 永不降级 Daemon；协议握手兜底可验证。
8. 登录态与配对隔离：用户 A 不能读用户 B 的会话/文件；手机只能访问已配对电脑。

---

## 11. 完成定义（PR / change）

- [ ] 每个 ADDED/MODIFIED scenario 在 `design.md` Test Mapping 中有锚点、最低层、测试文件、不变量。
- [ ] 在最低足够层有自动化测试；跨进程才加 `*.e2e.ts`；测试中无重复 scenario 文本。
- [ ] 改 provider/transport 时 conformance 通过；改 proto 时 buf 三项通过。
- [ ] 改 DB/schema 时真 SQLite 或真 MySQL 集测通过；Go 跑 `-race`；schema 可重复执行。
- [ ] 改安全不变量时有显式负向测试。
- [ ] 测试使用临时 `AGENTGO_HOME`、随机端口、无 `sleep`、无真实 `~/.agentgo`、无外网。
- [ ] 本地 0 重试通过；CI 最多 1 次重试；新增 flaky 有 owner 和到期日。
- [ ] Tier A/B 覆盖率达到阈值且不下降；未为 Tier C 凑覆盖率。
- [ ] E2E 失败时 artifacts 可上传；成功时清理临时目录。
- [ ] 打包相关改动通过 hash 相等、`install.json` owner、永不降级三项检查。
- [ ] 没有修改生成代码、没有跳过/静默删除失败测试、没有把慢测试放进默认 CI。

---

## 12. 项目专属反模式

1. 测试生成的 proto/ES 代码。
2. mock 自己的 Connect / gRPC-Web / WSS。
3. 断言 LLM 文本。
4. 每个 UI 状态都上 E2E。
5. 共享真实 `~/.agentgo`。
6. 固定端口。
7. 为 UI/adapter glue 凑覆盖率。
8. 整棵 DOM / 大 JSON 快照。
9. Daemon 测试用系统 Node 或 Electron Node。
10. 慢 GUI 测试进默认 CI。
11. `sleep()` 等流或进程。
12. 重试到绿。
13. 用 SQLite 代替 MySQL 测 Go repository。
14. 测试中跨上下文直接查表。
15. 只测 relay "转发成功"，不测密文/不缓冲。
16. GitHub 登录无拒绝/过期/组织限制负向测试。
17. 共享 MySQL schema 或全局种子数据。
18. 把 conformance 写成适配器专属测试。

---

## 14. 待定事项

以下决定**不影响**本规格的分层原则，只影响对应模块的测试实现：

- Daemon 本地存储最终选型（推荐 `node:sqlite`）：只影响 Daemon repository 与迁移测试。
- 移动端路由（expo-router 假设）：只影响 Maestro flow 与 RNTL 挂载方式。
- CI 平台与发布实现：本规格按阶段与预算描述，未绑定具体平台。
