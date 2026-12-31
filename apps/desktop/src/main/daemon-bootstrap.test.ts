import { writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureDaemon,
  probeDaemonEndpoint,
  readEndpointAt,
  stopDaemonProcess,
  type DaemonChild,
  type SpawnDaemon,
} from './daemon-bootstrap.js';

const homes: string[] = [];

const TOKEN = 'tok-012345678901234567890123456789';
const OLD_TOKEN = 'old-012345678901234567890123456789';
const NEW_TOKEN = 'new-012345678901234567890123456789';

function endpointFile(port: number, token: string): string {
  return JSON.stringify({
    version: '1.0.0',
    buildId: 'build-1',
    pid: 1234,
    port,
    token,
    startedAt: '2026-01-01T00:00:00Z',
  });
}

function writeEndpointSync(home: string, port: number, token: string): void {
  writeFileSync(join(home, 'endpoint.json'), endpointFile(port, token));
}

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-desktop-bootstrap-'));
  homes.push(home);
  return home;
}

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

interface FakeChildOptions {
  exitCode?: number | null;
  stderr?: string;
  error?: Error;
  /** Emit this exit code as soon as an exit listener is attached. */
  autoExit?: number | null;
}

function fakeChild(options: FakeChildOptions = {}): {
  child: DaemonChild;
  exit(code: number | null): void;
} {
  const exitListeners: Array<(code: number | null) => void> = [];
  const errorListeners: Array<(error: Error) => void> = [];
  const fake = {
    exitCode: options.exitCode ?? null,
    stderr: {
      setEncoding() {},
      on(_event: string, listener: (chunk: string) => void) {
        if (options.stderr !== undefined) listener(options.stderr);
        return undefined;
      },
    },
    kill: vi.fn(),
    on(event: string, listener: (...args: unknown[]) => void) {
      if (event === 'error') {
        const errorListener = listener as unknown as (error: Error) => void;
        errorListeners.push(errorListener);
        if (options.error !== undefined) errorListener(options.error);
      } else if (event === 'exit') {
        const exitListener = listener as unknown as (code: number | null) => void;
        exitListeners.push(exitListener);
        if (options.autoExit !== undefined) {
          fake.exitCode = options.autoExit;
          exitListener(options.autoExit);
        }
      }
      return undefined;
    },
  };
  return {
    child: fake as unknown as DaemonChild,
    exit(code: number | null) {
      fake.exitCode = code;
      for (const listener of exitListeners) listener(code);
    },
  };
}

describe('[desktop-shell/daemon-bootstrap] Daemon 启动引导', () => {
  it('读取已有 endpoint', async () => {
    const home = await tempHome();
    await writeFile(join(home, 'endpoint.json'), endpointFile(4343, TOKEN));
    expect(await readEndpointAt(home)).toEqual({ port: 4343, token: TOKEN });
    expect(await readEndpointAt(await tempHome())).toBeNull();
  });

  it('CLI 成功退出后返回 endpoint', async () => {
    const home = await tempHome();
    const spawnDaemon: SpawnDaemon = () => {
      writeEndpointSync(home, 5000, TOKEN);
      return fakeChild({ exitCode: 0 }).child;
    };
    await expect(ensureDaemon({ home, cliPath: '/cli.js', spawnDaemon })).resolves.toEqual({
      port: 5000,
      token: TOKEN,
    });
  });

  it('已有旧 endpoint 时不在 CLI 退出前返回', async () => {
    const home = await tempHome();
    await writeFile(join(home, 'endpoint.json'), endpointFile(4343, OLD_TOKEN));
    const fake = fakeChild();
    const spawnDaemon = vi.fn<SpawnDaemon>(() => fake.child);
    const pending = ensureDaemon({
      home,
      cliPath: '/cli.js',
      spawnDaemon,
      timeout: 1_000,
    });
    const settled = await Promise.race([
      pending.then(() => 'settled'),
      Promise.resolve('pending'),
    ]);
    expect(settled).toBe('pending');
    expect(spawnDaemon).toHaveBeenCalledTimes(1);
    writeEndpointSync(home, 5000, NEW_TOKEN);
    fake.exit(0);
    await expect(pending).resolves.toEqual({ port: 5000, token: NEW_TOKEN });
  });

  it('默认使用 Electron 内置 Node 运行时启动 CLI ensure', async () => {
    const home = await tempHome();
    const spawnDaemon = vi.fn<SpawnDaemon>((command, args, env) => {
      expect(command).toBe(process.execPath);
      expect(args).toEqual(['/cli.js', 'daemon', 'ensure']);
      expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
      writeEndpointSync(home, 5100, TOKEN);
      return fakeChild({ exitCode: 0 }).child;
    });
    await expect(ensureDaemon({ home, cliPath: '/cli.js', spawnDaemon })).resolves.toEqual({
      port: 5100,
      token: TOKEN,
    });
    expect(spawnDaemon).toHaveBeenCalledTimes(1);
  });

  it('spawn 失败转为可诊断错误而非未捕获异常', async () => {
    const home = await tempHome();
    const spawnDaemon: SpawnDaemon = () =>
      fakeChild({ error: Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }) }).child;
    await expect(ensureDaemon({ home, cliPath: '/cli.js', spawnDaemon, timeout: 500 })).rejects.toThrow(
      /Daemon failed to start: spawn node ENOENT/,
    );
  });

  it('CLI 退出输出可诊断错误', async () => {
    const home = await tempHome();
    const spawnDaemon: SpawnDaemon = () => fakeChild({ exitCode: 2, stderr: 'boom' }).child;
    await expect(ensureDaemon({ home, cliPath: '/cli.js', spawnDaemon, timeout: 500 })).rejects.toThrow(
      /Daemon failed to start: boom/,
    );
  });

  it('超时输出可诊断错误并清理子进程', async () => {
    const home = await tempHome();
    const fake = fakeChild({ stderr: 'still starting' });
    const spawnDaemon: SpawnDaemon = () => fake.child;
    await expect(ensureDaemon({ home, cliPath: '/cli.js', spawnDaemon, timeout: 20 })).rejects.toThrow(
      /Daemon did not become ready: still starting/,
    );
  });

  it('CLI 成功但 endpoint 缺失或探测失败时报错', async () => {
    const home = await tempHome();
    const missing: SpawnDaemon = () => fakeChild({ exitCode: 0 }).child;
    await expect(ensureDaemon({ home, cliPath: '/cli.js', spawnDaemon: missing })).rejects.toThrow(
      /Daemon did not become ready: endpoint missing/,
    );
    await writeFile(join(home, 'endpoint.json'), endpointFile(4343, TOKEN));
    const probeEndpoint = vi.fn(async () => false);
    await expect(
      ensureDaemon({ home, cliPath: '/cli.js', spawnDaemon: missing, probeEndpoint }),
    ).rejects.toThrow(/Daemon did not become ready: endpoint probe failed/);
    expect(probeEndpoint).toHaveBeenCalledWith({ port: 4343, token: TOKEN });
  });
});

describe('[desktop-shell/daemon-recover] Daemon 存活探测与恢复', () => {
  it('GetDaemonInfo 200 视为存活并携带 Bearer', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true }) as Response);
    await expect(
      probeDaemonEndpoint({ port: 4343, token: 'tok' }, 200, fetchImpl as unknown as typeof fetch),
    ).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:4343/daemon.DaemonService/GetDaemonInfo',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer tok',
          'connect-protocol-version': '1',
        }),
        body: '{}',
      }),
    );
  });

  it('401 或连接失败视为不可用', async () => {
    const unauthorized = vi.fn(async () => ({ ok: false, status: 401 }) as Response);
    await expect(
      probeDaemonEndpoint({ port: 4343, token: 'tok' }, 200, unauthorized as unknown as typeof fetch),
    ).resolves.toBe(false);
    const refused = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    await expect(
      probeDaemonEndpoint({ port: 4343, token: 'tok' }, 200, refused as unknown as typeof fetch),
    ).resolves.toBe(false);
  });

  it('恢复时经随包 CLI ensure 并读取新 endpoint', async () => {
    const home = await tempHome();
    await writeFile(join(home, 'endpoint.json'), endpointFile(4343, OLD_TOKEN));
    const spawnDaemon = vi.fn<SpawnDaemon>(() => {
      writeEndpointSync(home, 5000, NEW_TOKEN);
      return fakeChild({ exitCode: 0 }).child;
    });
    const probeEndpoint = vi.fn(async (endpoint: { token: string }) => endpoint.token === NEW_TOKEN);
    await expect(
      ensureDaemon({ home, cliPath: '/cli.js', spawnDaemon, probeEndpoint, timeout: 500 }),
    ).resolves.toEqual({ port: 5000, token: NEW_TOKEN });
    expect(spawnDaemon).toHaveBeenCalledTimes(1);
    expect(probeEndpoint).toHaveBeenCalledWith({ port: 5000, token: NEW_TOKEN });
  });
});

describe('Daemon 更新前停止', () => {
  it('调用随包 CLI daemon stop 并等待退出', async () => {
    const home = await tempHome();
    const spawnDaemon = vi.fn<SpawnDaemon>((_command, args, env) => {
      expect(args).toEqual(['/cli.js', 'daemon', 'stop']);
      expect(env.AGENTGO_HOME).toBe(home);
      return fakeChild({ exitCode: 0 }).child;
    });
    await expect(
      stopDaemonProcess({ home, cliPath: '/cli.js', spawnDaemon }),
    ).resolves.toBeUndefined();
    expect(spawnDaemon).toHaveBeenCalledTimes(1);
  });

  it('停止失败或超时抛出可诊断错误', async () => {
    const home = await tempHome();
    const failed: SpawnDaemon = () => fakeChild({ exitCode: 1, stderr: 'still running' }).child;
    await expect(
      stopDaemonProcess({ home, cliPath: '/cli.js', spawnDaemon: failed }),
    ).rejects.toThrow(/Daemon stop failed: still running/);
    const hung: SpawnDaemon = () => fakeChild({ stderr: 'waiting' }).child;
    await expect(
      stopDaemonProcess({ home, cliPath: '/cli.js', spawnDaemon: hung, timeout: 20 }),
    ).rejects.toThrow(/Daemon stop did not complete: waiting/);
  });
});
