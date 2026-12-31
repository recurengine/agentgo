import { readFileSync } from 'node:fs';
import { access, readFile, readdir, writeFile } from 'node:fs/promises';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { Code, ConnectError } from '@connectrpc/connect';
import { endpointPath } from '@agentgo/config/paths';
import { createDaemonClient } from '@agentgo/client/daemon';
import {
  cliStatus,
  createTempHome,
  daemonEnv,
  runCli,
  startDaemon,
  type DaemonProcess,
} from '../../harness/index.js';

const productVersion = (
  JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

const daemons: DaemonProcess[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function setup(scenario = 'happy'): Promise<DaemonProcess> {
  const daemon = await startDaemon({ scenario });
  daemons.push(daemon);
  onTestFailed(async () => {
    await daemon.capture();
  });
  return daemon;
}

async function realHomeEntries(): Promise<string[] | null> {
  try {
    return await readdir(join(homedir(), '.agentgo'));
  } catch {
    return null;
  }
}

function nonLoopbackAddress(): string | null {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return null;
}

describe('[daemon] 本地 Daemon 生命周期', () => {
  it('ensure 启动 daemon，status/ensure 幂等，stop 后清理', async () => {
    const realHomeBefore = await realHomeEntries();
    const daemon = await setup();
    const endpointFile = endpointPath(daemon.home);
    await access(endpointFile);
    const endpoint = JSON.parse(await readFile(endpointFile, 'utf8')) as {
      port: number;
      pid: number;
      token: string;
    };
    expect(endpoint.port).toBeGreaterThan(0);
    expect(endpoint.pid).toBe(daemon.endpoint.pid);
    expect(endpoint.token).toHaveLength(64);
    expect(daemon.ensureResult.stdout).not.toContain(endpoint.token);

    const info = await daemon.client.getDaemonInfo({});
    expect(info.version).toBe(productVersion);
    expect(info.protocolVersion).toBe(1);

    const second = await runCli(['daemon', 'ensure'], { env: daemon.env });
    expect(second.code).toBe(0);
    const parsed = JSON.parse(second.stdout.trim()) as {
      reused: boolean;
      endpoint: { pid: number; port: number };
    };
    expect(parsed.reused).toBe(true);
    expect(parsed.endpoint.pid).toBe(endpoint.pid);
    expect(parsed.endpoint.port).toBe(endpoint.port);
    expect(second.stdout).not.toContain(endpoint.token);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const started = await runCli(['daemon', 'start'], { env: daemon.env });
      expect(started.code).toBe(0);
      const startParsed = JSON.parse(started.stdout.trim()) as {
        reused: boolean;
        endpoint: { pid: number };
      };
      expect(startParsed.reused).toBe(true);
      expect(startParsed.endpoint.pid).toBe(endpoint.pid);
      expect(started.stdout).not.toContain(endpoint.token);
    }

    const status = await cliStatus(daemon.env);
    expect(status.code).toBe(0);
    expect(JSON.parse(status.stdout.trim())).toMatchObject({
      status: 'running',
      version: productVersion,
      endpoint: { port: endpoint.port, pid: endpoint.pid },
    });
    expect(status.stdout).not.toContain(endpoint.token);

    await daemon.stop();
    const stopped = await cliStatus(daemon.env);
    expect(JSON.parse(stopped.stdout.trim())).toMatchObject({ status: 'stopped' });
    expect(await realHomeEntries()).toEqual(realHomeBefore);
  });

  it('缺少或错误 Bearer 凭据被拒绝', async () => {
    const daemon = await setup();
    const wrong = createDaemonClient({
      baseUrl: `http://127.0.0.1:${daemon.endpoint.port}`,
      token: 'x'.repeat(64),
    });
    let error: unknown;
    try {
      await wrong.getDaemonInfo({});
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect((error as ConnectError).code).toBe(Code.Unauthenticated);
  });

  it('只监听 loopback', async () => {
    const daemon = await setup();
    const address = nonLoopbackAddress();
    if (address === null) return;
    let reachable = false;
    try {
      await fetch(`http://${address}:${daemon.endpoint.port}/`, {
        signal: AbortSignal.timeout(500),
      });
      reachable = true;
    } catch {
      reachable = false;
    }
    expect(reachable).toBe(false);
  });

  it('优雅停止后可以用同一个 home 重启', async () => {
    const temp = await createTempHome();
    try {
      const first = await startDaemon({ home: temp.home });
      const firstPid = first.endpoint.pid;
      await first.stop();
      const second = await startDaemon({ home: temp.home });
      try {
        expect(second.endpoint.pid).not.toBe(firstPid);
        await expect(second.client.getDaemonInfo({})).resolves.toMatchObject({
          version: productVersion,
        });
      } finally {
        await second.cleanup();
      }
    } finally {
      await temp.cleanup();
    }
  });

  it('过期的 endpoint 不会被误报为运行中', async () => {
    const temp = await createTempHome();
    try {
      const env = daemonEnv(temp.home);
      await writeFile(
        endpointPath(temp.home),
        `${JSON.stringify({
          version: '0.1.0',
          pid: 999_999,
          port: 9,
          token: 't'.repeat(64),
          startedAt: '2026-01-01T00:00:00.000Z',
        })}\n`,
        { mode: 0o600 },
      );
      const status = await cliStatus(env);
      expect(status.code).toBe(0);
      expect(JSON.parse(status.stdout.trim())).toMatchObject({ status: 'stopped', stale: true });
    } finally {
      await temp.cleanup();
    }
  });

  it('启动失败给出诊断且不留下 endpoint', async () => {
    const temp = await createTempHome();
    try {
      const env = {
        ...daemonEnv(temp.home),
        AGENTGO_DAEMON_SEED: join(temp.home, 'missing-seed'),
      };
      const result = await runCli(['daemon', 'ensure'], { env, timeout: 20_000 });
      expect(result.code).not.toBe(0);
      expect(`${result.stderr}${result.stdout}`).toMatch(/seed/i);
      await expect(access(endpointPath(temp.home))).rejects.toThrow();
      const status = await cliStatus(env);
      expect(JSON.parse(status.stdout.trim())).toMatchObject({ status: 'stopped' });
    } finally {
      await temp.cleanup();
    }
  });
});
