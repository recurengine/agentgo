import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Code, ConnectError } from '@connectrpc/connect';
import { createDaemonClient } from '@agentgo/client/daemon';
import { endpointPath } from '@agentgo/config/paths';
import manifest from '../../package.json';
import { DaemonAlreadyRunningError, startDaemon } from './index.js';

const scriptPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/fake-agent-cli/index.mjs',
);

const dirs: string[] = [];

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-daemon-'));
  dirs.push(home);
  return home;
}

function envFor(): NodeJS.ProcessEnv {
  return { ...process.env, AGENTGO_FAKE_AGENT: scriptPath, FAKE_AGENT_SCENARIO: 'happy' };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[daemon/endpoint-*] daemon endpoint 与单实例', () => {
  it('写入 0600 endpoint，单实例复用，版本握手可用', async () => {
    const home = await tempHome();
    const handle = await startDaemon({ home, env: envFor(), installSignalHandlers: false });
    try {
      const file = endpointPath(home);
      const endpoint = JSON.parse(await readFile(file, 'utf8')) as {
        port: number;
        token: string;
        pid: number;
        buildId?: string;
      };
      expect(endpoint.port).toBe(handle.endpoint.port);
      expect(endpoint.token).toHaveLength(64);
      expect(endpoint.pid).toBe(process.pid);
      expect((await stat(file)).mode & 0o777).toBe(0o600);

      const client = createDaemonClient({
        baseUrl: `http://127.0.0.1:${endpoint.port}`,
        token: endpoint.token,
      });
      const info = await client.getDaemonInfo({});
      expect(info).toMatchObject({
        version: manifest.version,
        protocolVersion: 1,
      });
      expect(info.buildId).toBe(endpoint.buildId);

      const wrong = createDaemonClient({
        baseUrl: `http://127.0.0.1:${endpoint.port}`,
        token: 'y'.repeat(64),
      });
      let error: unknown;
      try {
        await wrong.getDaemonInfo({});
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConnectError);
      expect((error as ConnectError).code).toBe(Code.Unauthenticated);

      await expect(
        startDaemon({ home, env: envFor(), installSignalHandlers: false }),
      ).rejects.toBeInstanceOf(DaemonAlreadyRunningError);
    } finally {
      await handle.close();
    }
    await expect(readFile(endpointPath(home), 'utf8')).rejects.toThrow();

    const restarted = await startDaemon({ home, env: envFor(), installSignalHandlers: false });
    try {
      expect(restarted.endpoint.port).toBeGreaterThan(0);
    } finally {
      await restarted.close();
    }
  });
});
