import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NativeAuthStatus } from '@agentgo/llm/model';
import { AgentManager, KNOWN_AGENTS, type AgentInstaller } from './index.js';
import type { NativeAuthProbe } from './login.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];
const paths: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

class FakeInstaller implements AgentInstaller {
  latest = '1.3.0';
  fail = false;
  delay = 0;
  active = 0;
  maxActive = 0;
  installs: string[] = [];
  failPackages = new Set<string>();

  constructor(private readonly binDir: string) {}

  async install(packageName: string): Promise<void> {
    this.installs.push(packageName);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.delay));
      }
      if (this.fail || this.failPackages.has(packageName)) {
        throw new Error('install failed');
      }
      const binary = KNOWN_AGENTS.find((agent) => agent.packageName === packageName)?.binary;
      if (binary === undefined) throw new Error(`unknown package: ${packageName}`);
      await writeFile(
        join(this.binDir, binary),
        '#!/bin/sh\necho 1.2.3\n',
        { mode: 0o755 },
      );
    } finally {
      this.active -= 1;
    }
  }

  async latestVersion(): Promise<string | null> {
    return this.latest;
  }
}

function staticProbe(
  statuses: Record<string, NativeAuthStatus> = {},
): NativeAuthProbe {
  return {
    async statusFor(agentId) {
      return statuses[agentId] ?? 'unknown';
    },
    invalidate() {
      // static probe
    },
  };
}

async function agentSetup(loginProbe?: NativeAuthProbe): Promise<{
  manager: AgentManager;
  installer: FakeInstaller;
  binDir: string;
  db: TestDaemon['handle']['db'];
}> {
  const binDir = await mkdtemp(join(tmpdir(), 'agentgo-agent-bin-'));
  paths.push(binDir);
  const testDaemon = await startTestDaemon('happy');
  daemons.push(testDaemon);
  const installer = new FakeInstaller(binDir);
  const manager = new AgentManager({
    db: testDaemon.handle.db,
    env: { ...process.env, PATH: binDir, AGENTGO_AGENT_BIN_DIR: binDir },
    installer,
    ...(loginProbe === undefined ? {} : { loginProbe }),
  });
  return { manager, installer, binDir, db: testDaemon.handle.db };
}

describe('[agents-management/detect] Agent 检测', () => {
  it('区分已安装/未安装并显示未知登录状态', async () => {
    const { manager } = await agentSetup(staticProbe());
    const agents = await manager.list(false);
    expect(agents.map((agent) => agent.id)).toEqual([
      'claude',
      'codex',
      'gemini',
      'opencode',
      'qwen',
      'kimi',
      'deepseek',
    ]);
    expect(agents.every((agent) => !agent.installed)).toBe(true);
    expect(agents.every((agent) => agent.loginStatus === 'unknown')).toBe(true);
  });

  it('安装后返回探测到的登录态三态', async () => {
    const authenticated = await agentSetup(
      staticProbe({ claude: 'authenticated' }),
    );
    const installed = await authenticated.manager.install('claude');
    expect(installed.installed).toBe(true);
    expect(installed.loginStatus).toBe('authenticated');

    const unauthenticated = await agentSetup(
      staticProbe({ claude: 'unauthenticated' }),
    );
    await unauthenticated.manager.install('claude');
    expect(
      (await unauthenticated.manager.list(false)).find((agent) => agent.id === 'claude')
        ?.loginStatus,
    ).toBe('unauthenticated');

    expect(await unauthenticated.manager.loginStatusFor('codex')).toBe('unknown');
  });
});

describe('[agents-management/detect-latest-uninstalled] 未安装 Agent 最新版本', () => {
  it('未安装 Agent 也查询最新版本且不可升级', async () => {
    const { manager } = await agentSetup(staticProbe());
    const detected = await manager.list(true);
    const codex = detected.find((agent) => agent.id === 'codex');
    expect(codex?.installed).toBe(false);
    expect(codex?.latestVersion).toBe('1.3.0');
    expect(codex?.updateAvailable).toBe(false);
  });
});

describe('[agents-management/detect-version-format] Agent 版本格式', () => {
  it('版本只保留语义化版本号，不包含 CLI 名称', async () => {
    const { manager, binDir } = await agentSetup(staticProbe());
    await writeFile(join(binDir, 'claude'), '#!/bin/sh\necho "2.1.332 (Claude Code)"\n', {
      mode: 0o755,
    });
    const claude = (await manager.list(false)).find((agent) => agent.id === 'claude');
    expect(claude?.version).toBe('2.1.332');
  });
});

describe('[agents-management/install] 安装/升级/默认', () => {
  it('安装成功后检测版本，升级不降级，默认持久化', async () => {
    const { manager, installer, db, binDir } = await agentSetup();
    const installed = await manager.install('claude');
    expect(installed.installed).toBe(true);
    expect(installed.version).toContain('1.2.3');
    expect(installed.executablePath).toContain('claude');

    const detected = await manager.detect();
    const claude = detected.find((agent) => agent.id === 'claude');
    expect(claude?.updateAvailable).toBe(true);
    expect(claude?.latestVersion).toBe('1.3.0');

    installer.installs = [];
    installer.latest = '0.1.0';
    const notDowngraded = await manager.upgrade('claude');
    expect(installer.installs).toHaveLength(0);
    expect(notDowngraded.version).toContain('1.2.3');

    await manager.setDefault('claude');
    expect(manager.defaultAgentId()).toBe('claude');
    const restarted = new AgentManager({
      db,
      env: { ...process.env, PATH: binDir, AGENTGO_AGENT_BIN_DIR: binDir },
      installer,
    });
    expect(restarted.defaultAgentId()).toBe('claude');
    expect((await restarted.list(false)).find((agent) => agent.id === 'claude')?.default).toBe(true);
  });

  it('安装失败不标记已安装，未安装不能设为默认', async () => {
    const { manager, installer } = await agentSetup();
    installer.fail = true;
    await expect(manager.install('codex')).rejects.toThrow('install failed');
    expect((await manager.list(false)).find((agent) => agent.id === 'codex')?.installed).toBe(false);
    await expect(manager.setDefault('codex')).rejects.toThrow(/not installed/);
  });
});

describe('[agents-management/reinstall-unknown-version] 版本未知的已安装 Agent 重装', () => {
  it('对版本为空的已安装 Agent 重新安装并恢复版本', async () => {
    const { manager, installer, binDir } = await agentSetup(staticProbe());
    await writeFile(join(binDir, 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    const before = (await manager.list(true)).find((agent) => agent.id === 'claude');
    expect(before?.installed).toBe(true);
    expect(before?.version).toBe('');
    expect(before?.latestVersion).toBe('1.3.0');
    expect(before?.updateAvailable).toBe(false);

    const after = await manager.install('claude');
    expect(installer.installs).toEqual(['@anthropic-ai/claude-code']);
    expect(after.installed).toBe(true);
    expect(after.version).toBe('1.2.3');
  });
});

describe('[agents-management/install-serialized] 安装串行队列', () => {
  it('并发安装请求逐个执行，不重叠', async () => {
    const { manager, installer } = await agentSetup();
    installer.delay = 20;
    await Promise.all([
      manager.install('claude'),
      manager.install('codex'),
      manager.install('gemini'),
    ]);
    expect(installer.maxActive).toBe(1);
    expect(installer.installs).toEqual([
      '@anthropic-ai/claude-code',
      '@openai/codex',
      '@google/gemini-cli',
    ]);
    const installed = await manager.list(false);
    expect(
      installed.filter((agent) => agent.installed).map((agent) => agent.id),
    ).toEqual(['claude', 'codex', 'gemini']);
  });

  it('前一个安装失败不阻塞后续排队任务', async () => {
    const { manager, installer } = await agentSetup();
    installer.failPackages.add('@anthropic-ai/claude-code');
    const first = manager.install('claude');
    const second = manager.install('codex');
    await expect(first).rejects.toThrow('install failed');
    await expect(second).resolves.toMatchObject({ installed: true });
  });
});

describe('[agents-management/default] 默认 Agent 新会话', () => {
  it('默认 Agent 用于未指定 Agent 的新会话', async () => {
    const binDir = await mkdtemp(join(tmpdir(), 'agentgo-agent-default-'));
    paths.push(binDir);
    await writeFile(join(binDir, 'claude'), '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 });
    const testDaemon = await startTestDaemon({
      env: {
        AGENTGO_FAKE_AGENT: '',
        AGENTGO_AGENT_BIN_DIR: binDir,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      },
    });
    daemons.push(testDaemon);
    await testDaemon.client.setDefaultAgent({ agentId: 'claude' });
    const created = await testDaemon.client.createSession({ agentId: '' });
    expect(created.session?.agentId).toBe('claude');
  });
});

describe('[agents-management/default-clear] 清除默认 Agent', () => {
  it('清除后未指定 Agent 的创建失败，既有会话不受影响', async () => {
    const binDir = await mkdtemp(join(tmpdir(), 'agentgo-agent-clear-'));
    paths.push(binDir);
    await writeFile(join(binDir, 'claude'), '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 });
    const testDaemon = await startTestDaemon({
      env: {
        AGENTGO_FAKE_AGENT: '',
        AGENTGO_AGENT_BIN_DIR: binDir,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      },
    });
    daemons.push(testDaemon);
    await testDaemon.client.setDefaultAgent({ agentId: 'claude' });
    const existing = await testDaemon.client.createSession({ agentId: '' });
    expect(existing.session?.agentId).toBe('claude');

    await testDaemon.client.clearDefaultAgent({});
    const listed = await testDaemon.client.listAgents({});
    expect(listed.agents.every((agent) => !agent.isDefault)).toBe(true);
    await expect(testDaemon.client.createSession({ agentId: '' })).rejects.toThrow(
      /agent is required/,
    );
    const loaded = await testDaemon.client.getSession({
      sessionId: existing.session?.id ?? '',
    });
    expect(loaded.session?.agentId).toBe('claude');
  });
});

describe('[agents-management/default-clear-restart] 清除后跨重启保持', () => {
  it('新管理器从同一数据库读取到空默认', async () => {
    const { manager, installer, db, binDir } = await agentSetup();
    await manager.install('claude');
    await manager.setDefault('claude');
    manager.clearDefault();
    expect(manager.defaultAgentId()).toBeNull();

    const restarted = new AgentManager({
      db,
      env: { ...process.env, PATH: binDir, AGENTGO_AGENT_BIN_DIR: binDir },
      installer,
    });
    expect(restarted.defaultAgentId()).toBeNull();
    expect(
      (await restarted.list(false)).find((agent) => agent.id === 'claude')?.default,
    ).toBe(false);
  });
});

describe('[agents-management/desktop-page] RPC Agent 目录', () => {
  it(
    'ListAgents 返回安装字段并保留 fake-agent',
    async () => {
      const npmDir = await mkdtemp(join(tmpdir(), 'agentgo-agent-npm-'));
      paths.push(npmDir);
      const fakeNpm = join(npmDir, 'npm');
      await writeFile(fakeNpm, '#!/bin/sh\necho 9.9.9\n', { mode: 0o755 });
      const testDaemon = await startTestDaemon({
        scenario: 'happy',
        env: {
          AGENTGO_AGENT_NPM: fakeNpm,
          PATH: `${npmDir}:/usr/bin:/bin`,
        },
      });
      daemons.push(testDaemon);
      const listed = await testDaemon.client.listAgents({});
      const fake = listed.agents.find((agent) => agent.id === 'fake-agent');
      expect(fake?.installed).toBe(true);
      const detected = await testDaemon.client.detectAgents({});
      expect(detected.agents.map((agent) => agent.id)).toContain('claude');
      const claude = detected.agents.find((agent) => agent.id === 'claude');
      expect(claude?.installed).toBe(false);
      expect(claude?.latestVersion).toBe('9.9.9');
      expect(claude?.updateAvailable).toBe(false);
    },
    // Agent detection scans locally installed CLIs and is slower under the
    // full integration suite's parallel load.
    20_000,
  );
});
