import { afterEach, describe, expect, it } from 'vitest';
import { create, toBinary } from '@bufbuild/protobuf';
import type { GenMessage } from '@bufbuild/protobuf/codegenv2';
import {
  LoginStatus,
  LogoutReplySchema,
  RefreshReplySchema,
  SessionTokensSchema,
} from '@agentgo/proto/server';
import type { ServerClients } from '@agentgo/client/server';
import { CloudGateway } from './gateway.js';
import { CloudSessionStore } from './session.js';
import { SettingsRepository } from '../store/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

interface FakeServer {
  clients: ServerClients;
  calls: string[];
  user: { id: bigint; email: string; name: string };
}

function sessionTokens(access: string, refresh: string) {
  return {
    accessToken: access,
    refreshToken: refresh,
    accessExpiresAt: BigInt(Date.now() + 15 * 60_000),
    refreshExpiresAt: BigInt(Date.now() + 30 * 24 * 60 * 60_000),
  };
}

function fakeServer(): FakeServer {
  const calls: string[] = [];
  const user = { id: 1n, email: 'me@example.com', name: 'Me' };
  const clients = {
    auth: {
      login: async () => {
        calls.push('login');
        return {
          loginSessionId: 'login-1',
          userCode: 'CODE',
          verificationUri: 'https://github.com/login/device',
          expiresAt: 0n,
          intervalSeconds: 1,
        };
      },
      pollLogin: async () => {
        calls.push('pollLogin');
        return {
          status: LoginStatus.AUTHORIZED,
          user,
          tokens: sessionTokens('token-1', 'refresh-1'),
          intervalSeconds: 1,
        };
      },
      logout: async () => {
        calls.push('logout');
        return {};
      },
      getUser: async () => {
        calls.push('getUser');
        return { user };
      },
    },
    org: {
      listOrgs: async () => ({ orgs: [] }),
    },
    environment: {},
    mobile: {},
    llm: {
      getProviderPresets: async () => ({ version: 'v1', presets: [] }),
    },
  } as unknown as ServerClients;
  return { clients, calls, user };
}

function envelope(flags: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + data.length);
  out[0] = flags;
  new DataView(out.buffer).setUint32(1, data.length);
  out.set(data, 5);
  return out;
}

function unary<T extends { $typeName: string }>(
  schema: GenMessage<T>,
  message: T,
): Response {
  const text = new TextEncoder();
  const messageFrame = envelope(0, toBinary(schema as never, message as never));
  const trailer = envelope(0x80, text.encode('grpc-status: 0\r\n'));
  const body = new Uint8Array(messageFrame.length + trailer.length);
  body.set(messageFrame);
  body.set(trailer, messageFrame.length);
  return new Response(body as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': 'application/grpc-web+proto' },
  });
}

function fakeAuthFetch(access: string, refresh: string): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/healthz')) return new Response('ok', { status: 200 });
    if (url.endsWith('/Logout')) {
      return unary(LogoutReplySchema, create(LogoutReplySchema, {}));
    }
    if (url.endsWith('/Refresh')) {
      return unary(
        RefreshReplySchema,
        create(RefreshReplySchema, { tokens: create(SessionTokensSchema, sessionTokens(access, refresh)) }),
      );
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof globalThis.fetch;
}

function createStore(
  testDaemon: TestDaemon,
  fake: FakeServer,
  onCleared?: (reason: string) => void,
  fetchImpl: typeof globalThis.fetch = fakeAuthFetch('token-2', 'refresh-2'),
) {
  return new CloudSessionStore({
    db: testDaemon.handle.db,
    vault: testDaemon.vault,
    createServer: () => fake.clients,
    fetch: fetchImpl,
    ...(onCleared === undefined ? {} : { onCleared: (reason) => onCleared(reason) }),
  });
}

describe('[daemon/cloud-session] 云会话', () => {
  it('登录令牌只进 vault，本地会话不返回 token', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();
    const store = createStore(testDaemon, fake);

    const start = await store.startLogin({ provider: 1 } as never);
    expect(start.loginSessionId).toBe('login-1');
    const poll = await store.pollLogin('login-1');
    expect(poll.status).toBe(LoginStatus.AUTHORIZED);
    expect(poll.user).toMatchObject(fake.user);
    const view = store.view();
    expect(view.loggedIn).toBe(true);
    expect(view.user).toMatchObject(fake.user);
    expect(view).not.toHaveProperty('token');
    await expect(store.getAccessToken()).resolves.toBe('token-1');
    const stored = new SettingsRepository(testDaemon.handle.db).get<{
      tokenRef: string;
      refreshExpiresAt: number;
    }>('cloud.session');
    expect(stored?.tokenRef).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain('token-1');
    await expect(testDaemon.vault.get(stored?.tokenRef ?? '')).resolves.toBe('refresh-1');

    await store.logout();
    expect(store.view().loggedIn).toBe(false);
    await expect(store.getAccessToken()).resolves.toBeNull();
  });

  it('登出清除会话前执行 beforeLogout 钩子', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();
    const store = createStore(testDaemon, fake);
    await store.pollLogin('login-1');
    const order: string[] = [];
    const gateway = new CloudGateway(store, {
      beforeLogout: async () => {
        order.push(`before:${store.view().loggedIn}`);
      },
    });

    await gateway.logout({} as never);
    order.push(`after:${store.view().loggedIn}`);
    expect(order).toEqual(['before:true', 'after:false']);
  });

  it('重启后从 vault 恢复会话并刷新 access；网络错误不清会话', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();
    const first = createStore(testDaemon, fake);
    await first.pollLogin('login-1');

    const second = createStore(testDaemon, fake);
    await second.restore();
    expect(second.view().loggedIn).toBe(true);
    expect(second.view().user).toMatchObject(fake.user);
    expect(second.view().offline).toBe(false);
    await expect(second.getAccessToken()).resolves.toBe('token-2');

    const failing = new CloudSessionStore({
      db: testDaemon.handle.db,
      vault: testDaemon.vault,
      createServer: () =>
        ({
          auth: {
            getUser: async () => {
              throw new Error('network down');
            },
          },
        }) as unknown as ServerClients,
      fetch: (async () => {
        throw new TypeError('network down');
      }) as typeof globalThis.fetch,
    });
    await failing.restore();
    expect(failing.view().loggedIn).toBe(true);
    expect(failing.view().offline).toBe(true);
    await expect(failing.getAccessToken()).rejects.toThrow('network down');
  });

  it('更换服务器地址清空会话并通知调用方', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();
    const reasons: string[] = [];
    const store = createStore(testDaemon, fake, (reason) => reasons.push(reason));
    await store.pollLogin('login-1');
    expect(store.view().loggedIn).toBe(true);

    const result = await store.setServerUrl('http://127.0.0.1:2');
    expect(result.serverUrl).toBe('http://127.0.0.1:2');
    expect(result.online).toBe(true);
    expect(store.view().loggedIn).toBe(false);
    expect(reasons).toContain('server-change');
  });
});

describe('[daemon/cloud-server-preference-save] 服务器地址偏好', () => {
  it('显式保存同时写入偏好与运行时，并在地址变化时清会话', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();
    const reasons: string[] = [];
    const store = createStore(testDaemon, fake, (reason) => reasons.push(reason));
    await store.pollLogin('login-1');
    expect(store.view().loggedIn).toBe(true);

    const result = await store.setServerUrl('http://127.0.0.1:9', {
      savePreference: true,
    });
    expect(result.serverUrl).toBe('http://127.0.0.1:9');
    const view = store.view();
    expect(view.loggedIn).toBe(false);
    expect(view.serverUrl).toBe('http://127.0.0.1:9');
    expect(view.hasServerUrlPreference).toBe(true);
    expect(view.preferenceServerUrl).toBe('http://127.0.0.1:9');
    expect(reasons).toContain('server-change');

    const settings = new SettingsRepository(testDaemon.handle.db);
    expect(settings.get<string>('cloud.serverUrl')).toBe('http://127.0.0.1:9');
    expect(settings.get<string>('cloud.serverUrlPreference')).toBe('http://127.0.0.1:9');
  });

  it('相同地址显式保存只写偏好，不清会话', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();
    const reasons: string[] = [];
    const store = createStore(testDaemon, fake, (reason) => reasons.push(reason));
    await store.pollLogin('login-1');
    const current = store.getServerUrl();

    const result = await store.setServerUrl(current, { savePreference: true });
    expect(result.serverUrl).toBe(current);
    expect(store.view().loggedIn).toBe(true);
    expect(store.view().hasServerUrlPreference).toBe(true);
    expect(store.view().preferenceServerUrl).toBe(current);
    expect(reasons).not.toContain('server-change');
  });

  it('RPC 暴露偏好字段并保持运行时推送语义', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);

    const before = await testDaemon.client.cloud.getCloudSession();
    expect(before.hasServerUrlPreference).toBe(false);
    expect(before.preferenceServerUrl).toBe('');

    await testDaemon.client.cloud.setServerConfig('http://127.0.0.1:9', {
      savePreference: true,
    });
    const afterSave = await testDaemon.client.cloud.getCloudSession();
    expect(afterSave.serverUrl).toBe('http://127.0.0.1:9');
    expect(afterSave.hasServerUrlPreference).toBe(true);
    expect(afterSave.preferenceServerUrl).toBe('http://127.0.0.1:9');

    await testDaemon.client.cloud.setServerConfig('http://127.0.0.1:10');
    const afterRuntime = await testDaemon.client.cloud.getCloudSession();
    expect(afterRuntime.serverUrl).toBe('http://127.0.0.1:10');
    expect(afterRuntime.preferenceServerUrl).toBe('http://127.0.0.1:9');
  });
});

describe('[daemon/cloud-server-runtime-only] 运行时推送不改偏好', () => {
  it('偏好存在时运行时推送只切换运行时', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();
    const store = createStore(testDaemon, fake);

    await store.setServerUrl('http://127.0.0.1:9', { savePreference: true });
    await store.setServerUrl('http://127.0.0.1:10');
    const view = store.view();
    expect(view.serverUrl).toBe('http://127.0.0.1:10');
    expect(view.hasServerUrlPreference).toBe(true);
    expect(view.preferenceServerUrl).toBe('http://127.0.0.1:9');
  });
});

describe('[daemon/cloud-server-preference-absent] 无服务器地址偏好', () => {
  it('未显式保存时偏好为空且可区分', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const store = createStore(testDaemon, fakeServer());

    const view = store.view();
    expect(view.hasServerUrlPreference).toBe(false);
    expect(view.preferenceServerUrl).toBe('');
    expect(view.serverUrl).toBe('http://127.0.0.1:10000');
  });
});

describe('[daemon/cloud-server-preference-restart] 偏好跨重启保留', () => {
  it('偏好与运行时独立持久化', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();

    const first = createStore(testDaemon, fake);
    await first.setServerUrl('http://127.0.0.1:9', { savePreference: true });

    const second = createStore(testDaemon, fake);
    expect(second.view().serverUrl).toBe('http://127.0.0.1:9');
    expect(second.view().preferenceServerUrl).toBe('http://127.0.0.1:9');

    await second.setServerUrl('http://127.0.0.1:10');
    const third = createStore(testDaemon, fake);
    expect(third.view().serverUrl).toBe('http://127.0.0.1:10');
    expect(third.view().preferenceServerUrl).toBe('http://127.0.0.1:9');
    expect(third.view().hasServerUrlPreference).toBe(true);
  });
});

describe('[daemon/cloud-gateway] 云网关代理', () => {
  it('代理组织/模型目录，暴露登录态但不暴露 token', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const fake = fakeServer();
    const store = createStore(testDaemon, fake);
    const gateway = new CloudGateway(store);
    await store.pollLogin('login-1');

    const session = gateway.getCloudSession({} as never);
    expect(session.loggedIn).toBe(true);
    expect(session.hasServerUrlPreference).toBe(false);
    expect(session.preferenceServerUrl).toBe('');
    expect(session).not.toHaveProperty('token');

    const current = store.getServerUrl();
    const config = await gateway.setServerConfig({
      serverUrl: current,
      savePreference: true,
    } as never);
    expect(config.serverUrl).toBe(current);
    expect(gateway.getCloudSession({} as never).preferenceServerUrl).toBe(current);

    const catalog = await gateway.getProviderPresets({ request: {} } as never);
    expect(catalog.reply?.version).toBe('v1');
  });
});
