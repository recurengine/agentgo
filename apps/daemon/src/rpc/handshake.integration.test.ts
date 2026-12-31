import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Code, ConnectError } from '@connectrpc/connect';
import { createDaemonClient } from '@agentgo/client/daemon';
import manifest from '../../package.json';
import { startDaemon, type DaemonHandle } from '../process/index.js';

const scriptPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/fake-agent-cli/index.mjs',
);

const dirs: string[] = [];
const handles: DaemonHandle[] = [];

async function daemon(): Promise<DaemonHandle> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-handshake-'));
  dirs.push(home);
  const handle = await startDaemon({
    home,
    env: { ...process.env, AGENTGO_FAKE_AGENT: scriptPath, FAKE_AGENT_SCENARIO: 'happy' },
    installSignalHandlers: false,
  });
  handles.push(handle);
  return handle;
}

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[daemon/bearer-required] RPC 鉴权与版本握手', () => {
  it('有效 token 返回版本与协议版本', async () => {
    const handle = await daemon();
    const client = createDaemonClient({
      baseUrl: `http://127.0.0.1:${handle.endpoint.port}`,
      token: handle.endpoint.token,
    });
    const info = await client.getDaemonInfo({});
    expect(info.version).toBe(manifest.version);
    expect(info.protocolVersion).toBe(1);
    expect(info.buildId).toBe(handle.endpoint.buildId);
    expect(typeof info.buildId).toBe('string');
  });

  it('缺失或错误 token 返回未认证', async () => {
    const handle = await daemon();
    const missing = createDaemonClient({
      baseUrl: `http://127.0.0.1:${handle.endpoint.port}`,
      token: '',
    });
    const wrong = createDaemonClient({
      baseUrl: `http://127.0.0.1:${handle.endpoint.port}`,
      token: 'z'.repeat(64),
    });
    for (const client of [missing, wrong]) {
      let error: unknown;
      try {
        await client.getDaemonInfo({});
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConnectError);
      expect((error as ConnectError).code).toBe(Code.Unauthenticated);
    }
  });
});
