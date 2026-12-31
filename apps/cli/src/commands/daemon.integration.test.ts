import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonCommandError, ensureDaemon, statusDaemon, stopDaemon } from './daemon.js';

const dirs: string[] = [];

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-cli-test-'));
  dirs.push(home);
  return home;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[cli-lifecycle/start-failure-diagnostics] 启动失败诊断', () => {
  it('缺少 seed 时以 DaemonCommandError 失败，status 仍为 stopped', async () => {
    const home = await tempHome();
    let error: unknown;
    try {
      await ensureDaemon({ home, seedDir: join(home, 'missing-seed'), timeout: 1_000 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DaemonCommandError);
    expect((error as DaemonCommandError).code).toBe('seed_missing');
    expect((error as DaemonCommandError).message).toMatch(/seed/i);
    const status = await statusDaemon({ home });
    expect(status).toEqual({ status: 'stopped', stale: false });
  });

  it('未运行时 stop 幂等', async () => {
    const home = await tempHome();
    await expect(stopDaemon({ home })).resolves.toEqual({ status: 'stopped', stale: false });
  });
});
