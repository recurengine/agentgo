import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeProviderOptions, createProviderRegistry } from './index.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function binDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-claude-bin-'));
  dirs.push(dir);
  return dir;
}

describe('[provider-adapters/real-conformance] Daemon 注册真实适配器', () => {
  it('无 fake 脚本时注册 claude 与 codex', async () => {
    const registry = await createProviderRegistry({
      fakeAgentScript: undefined,
      fakeAgentScenario: undefined,
      home: '/tmp/agentgo-registry',
      baseEnv: { PATH: process.env.PATH },
    });
    const ids = registry.list().map((descriptor) => descriptor.id);
    expect(ids).toEqual(expect.arrayContaining(['claude', 'codex']));
    expect(registry.describe('claude').inboundProtocol).toBe('anthropic_messages');
    expect(registry.describe('codex').inboundProtocol).toBe('openai_responses');
  });

  it('有 fake 脚本时保持 fake 注册表', async () => {
    const registry = await createProviderRegistry({
      fakeAgentScript: '/tmp/fake-agent-cli.mjs',
      fakeAgentScenario: 'happy',
      home: '/tmp/agentgo-registry',
      baseEnv: {},
    });
    const ids = registry.list().map((descriptor) => descriptor.id);
    expect(ids).toContain('fake-agent');
    expect(ids).not.toContain('claude');
  });

  it('AGENTGO_REAL_AGENTS=0 时禁用真实适配器', async () => {
    const registry = await createProviderRegistry({
      fakeAgentScript: undefined,
      fakeAgentScenario: undefined,
      home: '/tmp/agentgo-registry',
      baseEnv: { AGENTGO_REAL_AGENTS: '0' },
    });
    expect(registry.list()).toEqual([]);
  });
});

describe('[agents-management/detect] Claude 适配器使用本机 CLI', () => {
  it('把 PATH 中找到的 claude 传给适配器', async () => {
    const dir = await binDir();
    await writeFile(join(dir, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    const options = claudeProviderOptions({
      fakeAgentScript: undefined,
      fakeAgentScenario: undefined,
      home: '/tmp/agentgo-registry',
      baseEnv: { PATH: dir },
    });
    expect(options.claudeExecutable).toBe(join(dir, 'claude'));
  });

  it('未安装时不传可执行文件，保留 SDK 兜底', async () => {
    const dir = await binDir();
    const options = claudeProviderOptions({
      fakeAgentScript: undefined,
      fakeAgentScenario: undefined,
      home: '/tmp/agentgo-registry',
      baseEnv: { PATH: dir },
    });
    expect(options).not.toHaveProperty('claudeExecutable');
  });
});
