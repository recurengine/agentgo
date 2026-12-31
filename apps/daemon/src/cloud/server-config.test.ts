import { describe, expect, it, vi } from 'vitest';
import type { ServerClients } from '@agentgo/client/server';
import type { CloudSessionStore } from './session.js';
import { ServerConfigStore } from './server-config.js';

interface FakeConfigReply {
  config?: { fileStorage?: { maxPlaintextBytes: bigint } };
}

function fakeCloud(
  getConfig: () => Promise<FakeConfigReply>,
  state: { serverUrl?: string; loggedIn?: boolean } = {},
): CloudSessionStore {
  return {
    view: () => ({
      loggedIn: state.loggedIn ?? true,
      offline: false,
      serverUrl: state.serverUrl ?? 'http://localhost',
    }),
    withSession: async <T>(operation: (clients: ServerClients) => Promise<T>) =>
      operation({ config: { getConfig } } as unknown as ServerClients),
  } as unknown as CloudSessionStore;
}

function reply(maxPlaintextBytes: bigint): FakeConfigReply {
  return { config: { fileStorage: { maxPlaintextBytes } } };
}

describe('ServerConfigStore', () => {
  it('拉取服务端配置并在 TTL 内复用缓存', async () => {
    const getConfig = vi.fn(async () => reply(64n * 1024n));
    const store = new ServerConfigStore({ cloud: fakeCloud(getConfig), now: () => 1000 });

    expect(await store.fileMaxPlaintextBytes()).toBe(64 * 1024);
    expect(await store.fileMaxPlaintextBytes()).toBe(64 * 1024);
    expect(getConfig).toHaveBeenCalledTimes(1);
  });

  it('TTL 过期后重新拉取', async () => {
    let now = 0;
    const getConfig = vi.fn(async () => reply(1024n));
    const store = new ServerConfigStore({
      cloud: fakeCloud(getConfig),
      now: () => now,
      ttl: 100,
    });

    await store.config();
    now = 99;
    await store.config();
    expect(getConfig).toHaveBeenCalledTimes(1);
    now = 100;
    await store.config();
    expect(getConfig).toHaveBeenCalledTimes(2);
  });

  it('并发读取只拉取一次', async () => {
    let resolve: (value: FakeConfigReply) => void = () => undefined;
    const getConfig = vi.fn(
      () => new Promise<FakeConfigReply>((done) => (resolve = done)),
    );
    const store = new ServerConfigStore({ cloud: fakeCloud(getConfig) });

    const first = store.config();
    const second = store.config();
    resolve(reply(2048n));
    await expect(Promise.all([first, second])).resolves.toEqual([
      { fileStorage: { maxPlaintextBytes: 2048 } },
      { fileStorage: { maxPlaintextBytes: 2048 } },
    ]);
    expect(getConfig).toHaveBeenCalledTimes(1);
  });

  it('拉取失败时回退同一服务端的上次配置', async () => {
    let fail = false;
    const getConfig = vi.fn(async () => {
      if (fail) throw new Error('unavailable');
      return reply(4096n);
    });
    const store = new ServerConfigStore({
      cloud: fakeCloud(getConfig),
      now: (() => {
        let now = 0;
        return () => (now += 1000);
      })(),
      ttl: 500,
    });

    expect(await store.fileMaxPlaintextBytes()).toBe(4096);
    fail = true;
    expect(await store.fileMaxPlaintextBytes()).toBe(4096);
    expect(getConfig).toHaveBeenCalledTimes(2);
  });

  it('拉取失败且无缓存时返回 undefined', async () => {
    const getConfig = vi.fn(async () => {
      throw new Error('unavailable');
    });
    const store = new ServerConfigStore({ cloud: fakeCloud(getConfig) });
    expect(await store.config()).toBeUndefined();
  });

  it('按服务端地址隔离缓存', async () => {
    const state = { serverUrl: 'http://a.example' };
    const getConfig = vi.fn(async () =>
      reply(state.serverUrl === 'http://a.example' ? 10n : 20n),
    );
    const store = new ServerConfigStore({ cloud: fakeCloud(getConfig, state) });

    expect(await store.fileMaxPlaintextBytes()).toBe(10);
    state.serverUrl = 'http://b.example';
    expect(await store.fileMaxPlaintextBytes()).toBe(20);
    expect(getConfig).toHaveBeenCalledTimes(2);
  });

  it('invalidate 后重新拉取', async () => {
    const getConfig = vi.fn(async () => reply(1024n));
    const store = new ServerConfigStore({ cloud: fakeCloud(getConfig) });

    await store.config();
    store.invalidate();
    await store.config();
    expect(getConfig).toHaveBeenCalledTimes(2);
  });

  it('未登录时不请求服务端', async () => {
    const getConfig = vi.fn(async () => reply(1024n));
    const store = new ServerConfigStore({
      cloud: fakeCloud(getConfig, { loggedIn: false }),
    });
    expect(await store.config()).toBeUndefined();
    expect(getConfig).not.toHaveBeenCalled();
  });
});
