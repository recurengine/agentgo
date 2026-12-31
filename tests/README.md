# tests

根级跨进程/跨应用测试。`tests/` 不是 pnpm workspace 包，也没有自己的 `package.json`；由根 `package.json` 的 `test:e2e` 驱动。

## 目录

| 目录 | 用途 |
|---|---|
| `harness/` | 进程编排、临时 `AGENTGO_HOME`、随机端口、`waitFor`、artifacts 脱敏、事件收集；`desktop.ts` 启动构建后的 Electron 与 Playwright 页面，`mobile.ts` 启动模拟器/安装 APK/运行 Maestro |
| `cases/cli-daemon/` | fat CLI → Daemon → fake Agent/上游 → 事件流、模型切换、自定义提供商路由、网关安全、项目/worktree、Agent 管理的跨进程用例 |
| `cases/desktop-daemon/` | Playwright `_electron.launch`：`app://`/Origin、渲染进程直连 Daemon、会话流式/权限/中断、模型下一轮、登录边界与启动失败诊断 |
| `cases/packaging/` | fat CLI、owner/update/doctor、HTTP/file manifest、SHA-256/Ed25519、宿主 Node 无关的 standalone、安装包清单验证 |
| `cases/mobile-daemon/` | Android 模拟器 + Maestro：扫码 / 登录凭证登录 → 自动配对 → 会话继续/断线重连、五导航项目 worktree 会话；需构建 release APK |
| `fixtures/fake-agent-cli/` | 确定性 fake Agent CLI；`FAKE_AGENT_SCENARIO=happy|permission|crash|slow|very-slow|mobile-slow|flood|orphan` |
| `fixtures/fake-upstream-provider/` | Anthropic Messages / OpenAI Chat / OpenAI Responses 的确定性 SSE 上游，记录请求供断言 |
| `fixtures/fake-codex-app-server/` | Codex app-server JSON-RPC fake：thread/turn、delta、usage、审批、interrupt |
| `fixtures/transcripts/` | 归一化事件 transcript，只含 `{turn, seq, type, payload}` |

当前已覆盖 `model-switch`、`provider-routing`、`gateway-security`、`daemon-server`（auth/设备目录/手机中继 presence 与不重放）、`desktop-daemon`（Electron 外壳/会话/权限/登录边界）、`mobile-daemon`（手机扫码 / 凭证登录与自动配对、继续对话/重连、移动项目页），项目/worktree、Agent 检测/安装，以及 packaging（fat CLI 哈希/内嵌 seed/owner/update/doctor/online manifest）。`daemon-server` 需要 MySQL：设置 `AGENTGO_TEST_MYSQL_DSN`，否则 harness 启动 Docker `mysql:8.4`。桌面 GUI 与 Android Maestro 用例默认 CI 排除：`.slow.e2e.ts`、`desktop-daemon/` 与 `mobile-daemon/` 由 `pnpm test:e2e:slow` 运行。packaging 用例已纳入默认 E2E。

## 运行

```bash
pnpm build            # 构建 Daemon seed 与 CLI（E2E 只针对构建产物）
pnpm test:unit        # 单测 + 桌面组件测试（jsdom/RTL）+ tests/harness 自测
pnpm test:integration # 进程内集测（真实 SQLite/loopback/子进程）
pnpm test:contract    # provider conformance + buf lint
pnpm test:e2e         # 默认跨进程/端测组（cli-daemon + daemon-server 本地组；不含 GUI）
pnpm test:mobile      # 移动端 Jest/RNTL
pnpm --filter @agentgo/mobile prebuild && pnpm --filter @agentgo/mobile build:android  # 生成 release APK
pnpm test:e2e:slow    # desktop-daemon 与 mobile-daemon（Electron/Android）慢速组
pnpm smoke:real -- --agent claude  # 手工真实 Claude/Codex 冒烟（非 CI）
```

## 隔离规则

- 每个 case 使用 `createTempHome()` 生成临时 `AGENTGO_HOME`，绝不读写真实 `~/.agentgo`。
- Daemon 端口由 `endpoint.json` 暴露，禁止固定端口与“先找空闲端口再启动”的 TOCTOU 写法。
- 等待条件使用 `waitFor(condition, { timeout, interval })` 或事件 promise；禁止 `sleep`。
- 默认 CI 不调用真实 LLM 或真实 Agent CLI；真实 Agent 冒烟只手动执行。
- 失败时 `captureArtifacts()` 把临时 home 复制到 `test-results/<case>/<timestamp>/`，并只保留脱敏 endpoint；成功时清理临时目录。
- 测试代码通过包 `exports` 导入 `@agentgo/*`，禁止深导入 `@agentgo/*/src/...`。

## Scenario 锚点

测试标题使用 `[capability/scenario-slug]` 锚点，对应 `openspec/changes/<change>/specs/**` 中的 Scenario，例如：

```ts
describe('[session-chat/running-turn-blocks-agent-switch] 运行中禁止切换 Agent', () => { ... })
```

不要在测试标题中复制 spec 的 WHEN/THEN 原文。
