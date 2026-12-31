import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { daemonCurrentLink, daemonLockPath, endpointPath } from '@agentgo/config/paths';
import { readEndpoint } from '@agentgo/config/endpoint';
import { ensureDaemon, statusDaemon, stopDaemon } from './daemon.js';

const dirs: string[] = [];
const homes: string[] = [];

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function tempHome(): Promise<string> {
  const home = await tempDir('agentgo-daemon-upgrade-home-');
  homes.push(home);
  return home;
}

const fakeDaemonSource = (tag: string): string => `// fake daemon ${tag}
import { createServer } from 'node:http';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.AGENTGO_HOME;
const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const lockPath = join(home, 'daemon.lock');
try {
  writeFileSync(lockPath, String(process.pid), { flag: 'wx', mode: 0o600 });
} catch {
  process.exit(1);
}
const endpointPath = join(home, 'endpoint.json');
function varint(value) {
  const bytes = [];
  let remaining = value;
  while (remaining > 0x7f) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining >>>= 7;
  }
  bytes.push(remaining);
  return Buffer.from(bytes);
}
function textField(field, value) {
  const bytes = Buffer.from(value);
  return Buffer.concat([Buffer.from([(field << 3) | 2]), varint(bytes.length), bytes]);
}
const infoReply = Buffer.concat([
  textField(1, manifest.version),
  Buffer.from([0x10, 1]),
  textField(3, manifest.buildId),
]);
const server = createServer((request, response) => {
  if (request.url === '/daemon.DaemonService/GetDaemonInfo') {
    response.writeHead(200, { 'content-type': 'application/proto' });
    response.end(infoReply);
    return;
  }
  response.writeHead(404);
  response.end();
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  const endpoint = {
    version: manifest.version,
    buildId: manifest.buildId,
    pid: process.pid,
    port: address.port,
    token: 't'.repeat(64),
    startedAt: new Date().toISOString(),
  };
  const temporary = endpointPath + '.tmp';
  writeFileSync(temporary, JSON.stringify(endpoint), { mode: 0o600 });
  renameSync(temporary, endpointPath);
});
let closing = false;
const close = () => {
  if (closing) return;
  closing = true;
  try {
    unlinkSync(endpointPath);
  } catch {}
  server.closeAllConnections?.();
  server.close(() => {
    // Mimic the real daemon: endpoint disappears before the DB closes and
    // the single-instance lock is released.
    setTimeout(() => {
      try {
        unlinkSync(lockPath);
      } catch {}
      process.exit(0);
    }, 80);
  });
};
process.once('SIGTERM', close);
`;

async function seed(version: string, tag = version): Promise<string> {
  const dir = await tempDir('agentgo-daemon-seed-');
  await writeFile(join(dir, 'main.js'), fakeDaemonSource(tag));
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'seed', version }));
  return dir;
}

afterEach(async () => {
  for (const home of homes.splice(0)) {
    await stopDaemon({ home, timeout: 2_000 }).catch(() => undefined);
  }
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[cli-lifecycle/ensure-upgrades-older] ensure 版本收敛', () => {
  it('运行中版本更旧时优雅替换进程与 seed', async () => {
    const home = await tempHome();
    const v1 = await ensureDaemon({ home, seedDir: await seed('1.0.0'), timeout: 10_000, stopTimeout: 2_000 });
    const firstPid = v1.endpoint.pid;
    expect(v1).toMatchObject({ status: 'running', reused: false, version: '1.0.0' });

    const v2 = await ensureDaemon({ home, seedDir: await seed('1.1.0'), timeout: 10_000, stopTimeout: 2_000 });
    expect(v2).toMatchObject({ status: 'running', reused: false, version: '1.1.0' });
    expect(v2.endpoint.pid).not.toBe(firstPid);
    expect(isAlive(firstPid)).toBe(false);
    expect(await readFile(daemonLockPath(home), 'utf8')).toBe(String(v2.endpoint.pid));
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('1.1.0');
    const status = await statusDaemon({ home });
    expect(status).toMatchObject({ status: 'running', version: '1.1.0' });
  });

  it('运行中 identity 一致时复用，不替换更高版本', async () => {
    const home = await tempHome();
    const seedV1 = await seed('1.0.0');
    const first = await ensureDaemon({ home, seedDir: seedV1, timeout: 10_000, stopTimeout: 2_000 });
    const reused = await ensureDaemon({ home, seedDir: seedV1, timeout: 10_000, stopTimeout: 2_000 });
    expect(reused).toMatchObject({ status: 'running', reused: true, version: '1.0.0' });
    expect(reused.endpoint.pid).toBe(first.endpoint.pid);
    expect(reused.endpoint.token).toBe(first.endpoint.token);

    const higher = await ensureDaemon({ home, seedDir: await seed('1.2.0'), timeout: 10_000, stopTimeout: 2_000 });
    const lower = await ensureDaemon({ home, seedDir: seedV1, timeout: 10_000, stopTimeout: 2_000 });
    expect(lower).toMatchObject({ status: 'running', reused: true, version: '1.2.0' });
    expect(lower.endpoint.pid).toBe(higher.endpoint.pid);
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('1.2.0');
  });

  it('同版本不同构建也会替换运行中实例', async () => {
    const home = await tempHome();
    const first = await ensureDaemon({
      home,
      seedDir: await seed('1.0.0', 'build-a'),
      timeout: 10_000,
      stopTimeout: 2_000,
    });
    const firstBuildId = (await readEndpoint(endpointPath(home)))?.buildId;
    const refreshed = await ensureDaemon({
      home,
      seedDir: await seed('1.0.0', 'build-b'),
      timeout: 10_000,
      stopTimeout: 2_000,
    });
    expect(refreshed.version).toBe('1.0.0');
    expect(refreshed.endpoint.pid).not.toBe(first.endpoint.pid);
    expect(isAlive(first.endpoint.pid)).toBe(false);
    const refreshedBuildId = (await readEndpoint(endpointPath(home)))?.buildId;
    expect(firstBuildId).toBeTruthy();
    expect(refreshedBuildId).toBeTruthy();
    expect(refreshedBuildId).not.toBe(firstBuildId);
  });
});

describe('[cli-lifecycle/stop-waits-for-exit] stop 等待进程退出', () => {
  it('stop 返回时旧进程已退出且锁已释放，可立即启动新实例', async () => {
    const home = await tempHome();
    const seedDir = await seed('1.0.0');
    const running = await ensureDaemon({ home, seedDir, timeout: 10_000, stopTimeout: 2_000 });
    const stopped = await stopDaemon({ home, timeout: 5_000 });
    expect(stopped).toEqual({ status: 'stopped', stale: false });
    expect(isAlive(running.endpoint.pid)).toBe(false);
    await expect(readFile(daemonLockPath(home), 'utf8')).rejects.toThrow();
    await expect(readFile(endpointPath(home), 'utf8')).rejects.toThrow();

    const restarted = await ensureDaemon({ home, seedDir, timeout: 10_000, stopTimeout: 2_000 });
    expect(restarted).toMatchObject({ status: 'running', reused: false, version: '1.0.0' });
    expect(restarted.endpoint.pid).not.toBe(running.endpoint.pid);
  });
});
