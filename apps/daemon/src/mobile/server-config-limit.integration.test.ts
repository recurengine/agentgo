import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalCiphertextSize, generateSecretKey } from '@agentgo/crypto';
import type { ServerClients } from '@agentgo/client/server';
import type { MobileRequest } from '@agentgo/core/mobile';
import type { CloudSessionStore } from '../cloud/session.js';
import type { SessionManager } from '../sessions/index.js';
import { SettingsRepository } from '../store/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { MobileRelayService } from './service.js';

const daemons: TestDaemon[] = [];
const dirs: string[] = [];
const services: MobileRelayService[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) service.close();
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-server-config-limit-'));
  dirs.push(dir);
  return dir;
}

function request(method: MobileRequest['method'], params: Record<string, unknown>): MobileRequest {
  return { kind: 'request', id: `req-${method}`, method, params };
}

async function createService(
  repo: string,
  maxBytes: number,
  existing: { sha256: string; size: number },
): Promise<MobileRelayService> {
  const testDaemon = await startTestDaemon('happy');
  daemons.push(testDaemon);
  new SettingsRepository(testDaemon.handle.db).set('mobile.identity', {
    computerId: '42',
    deviceId: 'device-id',
    pairingKey: generateSecretKey(),
  });
  const clients = {
    config: {
      getConfig: vi.fn(async () => ({
        config: { fileStorage: { maxPlaintextBytes: BigInt(maxBytes) } },
      })),
    },
    file: {
      statFile: vi.fn(async (request: { sha256: string }) => ({
        exists: request.sha256 === existing.sha256,
        ciphertextSize: BigInt(
          canonicalCiphertextSize(
            request.sha256 === existing.sha256 ? existing.size : 0,
          ),
        ),
      })),
    },
  } as unknown as ServerClients;
  const cloud = {
    view: () => ({
      loggedIn: true,
      offline: false,
      serverUrl: 'http://localhost',
    }),
    getServerUrl: () => 'http://localhost',
    withSession: async <T>(operation: (clients: ServerClients) => Promise<T>) =>
      operation(clients),
  } as unknown as CloudSessionStore;
  const manager = {
    getSession: () => ({}),
    workspacePathFor: () => repo,
    observeCatalog: () => () => undefined,
  } as unknown as SessionManager;
  const service = new MobileRelayService({
    manager,
    db: testDaemon.handle.db,
    cloud,
  });
  services.push(service);
  return service;
}

describe('移动中继使用服务端配置的传输上限', () => {
  it('按服务端上限判断可中转并拒绝超限文件', async () => {
    const repo = await workspace();
    const limit = 350 * 1024;
    const allowed = 'a'.repeat(300 * 1024);
    const over = 'b'.repeat(400 * 1024);
    await writeFile(join(repo, 'allowed.txt'), allowed);
    await writeFile(join(repo, 'over.txt'), over);
    const allowedSha256 = createHash('sha256').update(allowed).digest('hex');
    const service = await createService(repo, limit, {
      sha256: allowedSha256,
      size: Buffer.byteLength(allowed),
    });

    const allowedView = (await service.dispatch(
      'phone-1',
      request('read_workspace_file', { sessionId: 's1', path: 'allowed.txt' }),
    )) as { transfer?: boolean; transferMaxBytes?: number; sha256?: string };
    expect(allowedView.transfer).toBe(true);
    expect(allowedView.transferMaxBytes).toBe(limit);
    expect(allowedView.sha256).toBe(allowedSha256);

    const overView = (await service.dispatch(
      'phone-1',
      request('read_workspace_file', { sessionId: 's1', path: 'over.txt' }),
    )) as { transfer?: boolean; transferMaxBytes?: number; sha256?: string };
    expect(overView.transfer).toBe(false);
    expect(overView.transferMaxBytes).toBe(limit);
    expect(overView.sha256).toBe('');

    const rejected = (await service.dispatch(
      'phone-1',
      request('stage_workspace_content', {
        sessionId: 's1',
        kind: 'file',
        path: 'over.txt',
      }),
    )) as { error?: string };
    expect(rejected.error).toMatch(/exceeds transfer limit/);

    const staged = (await service.dispatch(
      'phone-1',
      request('stage_workspace_content', {
        sessionId: 's1',
        kind: 'file',
        path: 'allowed.txt',
      }),
    )) as { error?: string; uploaded?: boolean };
    expect(staged.error ?? '').toBe('');
    expect(staged.uploaded).toBe(false);
  });
});
