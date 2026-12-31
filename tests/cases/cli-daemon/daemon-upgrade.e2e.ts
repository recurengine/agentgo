import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { daemonCurrentLink } from '@agentgo/config/paths';
import { buildFatCli, repoRoot, runFatCli } from '../../harness/index.js';

const dirs: string[] = [];
const active: Array<{ cli: string; env: NodeJS.ProcessEnv }> = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function upgradeEnv(home: string): NodeJS.ProcessEnv {
  return {
    AGENTGO_HOME: home,
    AGENTGO_DAEMON_SEED: '',
    AGENTGO_FAKE_AGENT: join(repoRoot, 'tests', 'fixtures', 'fake-agent-cli', 'index.mjs'),
    FAKE_AGENT_SCENARIO: 'happy',
    AGENTGO_LOGIN_PROBE: 'off',
    AGENTGO_MODEL_PROBE: 'off',
  };
}

interface EnsureOutput {
  status: string;
  reused: boolean;
  version: string;
  endpoint: { pid: number; port: number };
}

afterEach(async () => {
  for (const { cli, env } of active.splice(0)) {
    await runFatCli(cli, ['daemon', 'stop'], env).catch(() => undefined);
  }
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[cli-lifecycle/ensure-upgrades-older] fat CLI 升级切换 Daemon', () => {
  it('新版本 fat CLI ensure 替换旧进程，旧版本 ensure 不降级', async () => {
    const dir = await tempDir('agentgo-daemon-upgrade-cli-');
    const firstCli = join(dir, 'agentgo-v1.js');
    const secondCli = join(dir, 'agentgo-v2.js');
    expect((await buildFatCli({ outfile: firstCli, version: '0.1.0' })).code).toBe(0);
    expect((await buildFatCli({ outfile: secondCli, version: '0.2.0' })).code).toBe(0);

    const home = await tempDir('agentgo-daemon-upgrade-home-');
    const env = upgradeEnv(home);
    active.push({ cli: secondCli, env });

    const started = await runFatCli(firstCli, ['daemon', 'ensure'], env);
    expect(started.code, started.stderr).toBe(0);
    const first = JSON.parse(started.stdout.trim()) as EnsureOutput;
    expect(first).toMatchObject({ status: 'running', reused: false, version: '0.1.0' });
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('0.1.0');
    const firstBuildId = (
      JSON.parse(await readFile(join(home, 'endpoint.json'), 'utf8')) as { buildId?: string }
    ).buildId;
    expect(firstBuildId).toBeTruthy();

    const upgraded = await runFatCli(secondCli, ['daemon', 'ensure'], env);
    expect(upgraded.code, upgraded.stderr).toBe(0);
    const second = JSON.parse(upgraded.stdout.trim()) as EnsureOutput;
    expect(second).toMatchObject({ status: 'running', reused: false, version: '0.2.0' });
    expect(second.endpoint.pid).not.toBe(first.endpoint.pid);
    expect(isAlive(first.endpoint.pid)).toBe(false);
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('0.2.0');

    const status = await runFatCli(secondCli, ['daemon', 'status'], env);
    expect(JSON.parse(status.stdout.trim())).toMatchObject({
      status: 'running',
      version: '0.2.0',
      endpoint: { pid: second.endpoint.pid },
    });

    const downgraded = await runFatCli(firstCli, ['daemon', 'ensure'], env);
    expect(downgraded.code, downgraded.stderr).toBe(0);
    const reused = JSON.parse(downgraded.stdout.trim()) as EnsureOutput;
    expect(reused).toMatchObject({ status: 'running', reused: true, version: '0.2.0' });
    expect(reused.endpoint.pid).toBe(second.endpoint.pid);
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('0.2.0');
  }, 180_000);
});
