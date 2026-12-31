import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findClaudeSettingsOverrides } from './settings.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function workspace(files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-claude-settings-'));
  dirs.push(dir);
  await mkdir(join(dir, '.claude'), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, '.claude', name), JSON.stringify(content), 'utf8');
  }
  return dir;
}

describe('[claude-adapter/native-direct-endpoint] 项目设置守卫', () => {
  it('native 路由检测端点/模型覆盖', async () => {
    const cwd = await workspace({
      'settings.json': {
        env: {
          ANTHROPIC_BASE_URL: 'https://relay.example.com',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'relay-model',
          ANTHROPIC_API_KEY: 'sk-direct',
        },
      },
    });
    const findings = await findClaudeSettingsOverrides({ cwd, route: 'native' });
    expect(findings).toEqual([
      'settings.json:env.ANTHROPIC_BASE_URL',
      'settings.json:env.ANTHROPIC_DEFAULT_OPUS_MODEL',
    ]);
  });

  it('gateway 路由额外检测鉴权绕过', async () => {
    const cwd = await workspace({
      'settings.local.json': {
        apiKeyHelper: '/bin/echo sk-relay',
        env: { ANTHROPIC_API_KEY: 'sk-upstream' },
      },
    });
    const findings = await findClaudeSettingsOverrides({ cwd, route: 'gateway' });
    expect(findings).toContain('settings.local.json:env.ANTHROPIC_API_KEY');
    expect(findings).toContain('settings.local.json:apiKeyHelper');
  });

  it('无覆盖时返回空列表', async () => {
    const cwd = await workspace({
      'settings.json': { permissions: { defaultMode: 'plan' } },
    });
    await expect(
      findClaudeSettingsOverrides({ cwd, route: 'native' }),
    ).resolves.toEqual([]);
  });
});
