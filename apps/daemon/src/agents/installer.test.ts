import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_INSTALL_TIMEOUT_MS, NpmAgentInstaller } from './installer.js';

const paths: string[] = [];

afterEach(async () => {
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fakeNpm(script: string): Promise<{ npm: string; env: NodeJS.ProcessEnv }> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-agent-npm-'));
  paths.push(dir);
  const npm = join(dir, 'npm');
  await writeFile(npm, script, { mode: 0o755 });
  return { npm, env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` } };
}

describe('[agents-management/install-timeout] 安装超时', () => {
  it('默认安装超时不少于 10 分钟，覆盖大包冷缓存安装', () => {
    expect(DEFAULT_INSTALL_TIMEOUT_MS).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it('安装命令按配置的超时终止，避免无限挂起', async () => {
    const { npm, env } = await fakeNpm('#!/bin/sh\nexec sleep 5\n');
    const installer = new NpmAgentInstaller(env, npm, 100);
    await expect(installer.install('@example/agent')).rejects.toThrow();
  });

  it('未超时的安装正常完成', async () => {
    const { npm, env } = await fakeNpm('#!/bin/sh\necho ok\n');
    const installer = new NpmAgentInstaller(env, npm, 5_000);
    await expect(installer.install('@example/agent')).resolves.toBeUndefined();
  });
});
