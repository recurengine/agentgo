import { afterEach, describe, expect, it } from 'vitest';
import type { ServerClients } from '@agentgo/client/server';
import { isMobilePairingKey } from '@agentgo/core/mobile-login';
import type { CloudSessionStore } from '../cloud/session.js';
import { MobileRelayService } from './service.js';
import { SettingsRepository } from '../store/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

class FakeSocket {
  readyState = 1;
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? [];
    set.push(listener);
    this.listeners.set(type, set);
  }

  send(_data: string | ArrayBuffer | ArrayBufferView | Blob): void {}

  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }

  open(): void {
    this.emit('open', {});
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function fakeCloud(loggedIn = true): CloudSessionStore {
  const server = {
    mobile: {
      registerComputer: async () => ({ computerId: 7n }),
    },
  } as unknown as ServerClients;
  return {
    view: () => ({
      loggedIn,
      user: { id: 1n, email: 'me@example.com', name: 'Me' },
      serverUrl: 'http://127.0.0.1:1',
      offline: false,
    }),
    getServerUrl: () => 'http://127.0.0.1:1',
    getAccessToken: async () => (loggedIn ? 'token-1' : null),
    clients: () => server,
    withSession: async (operation: (clients: ServerClients) => Promise<unknown>) =>
      operation(server),
  } as unknown as CloudSessionStore;
}

describe('[daemon/mobile-relay-persist] 手机接入意图持久化', () => {
  it('configure 开启后重启恢复连接；close 不改意图', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const sockets: FakeSocket[] = [];
    const makeService = (cloud = fakeCloud()): MobileRelayService =>
      new MobileRelayService({
        manager: testDaemon.handle.manager,
        db: testDaemon.handle.db,
        cloud,
        webSocketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket as unknown as WebSocket;
        },
      });

    const first = makeService();
    await first.configure({ enabled: true });
    expect(first.info().enabled).toBe(true);
    expect(sockets).toHaveLength(1);
    sockets[0]!.open();
    expect(first.info().connected).toBe(true);

    first.close();
    expect(first.info().enabled).toBe(false);

    const second = makeService();
    await second.restore();
    expect(second.info().enabled).toBe(true);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(second.info().connected).toBe(true);
    second.close();
  });

  it('显式禁用后重启不恢复', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const sockets: FakeSocket[] = [];
    const makeService = (): MobileRelayService =>
      new MobileRelayService({
        manager: testDaemon.handle.manager,
        db: testDaemon.handle.db,
        cloud: fakeCloud(),
        webSocketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket as unknown as WebSocket;
        },
      });

    const first = makeService();
    await first.configure({ enabled: true });
    await first.configure({ enabled: false });
    expect(first.info().enabled).toBe(false);

    const second = makeService();
    await second.restore();
    expect(second.info().enabled).toBe(false);
    expect(sockets).toHaveLength(1);
    second.close();
  });

  it('云会话失效保持意图并标记 authLost，不新开连接', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const sockets: FakeSocket[] = [];
    const makeService = (cloud: CloudSessionStore): MobileRelayService =>
      new MobileRelayService({
        manager: testDaemon.handle.manager,
        db: testDaemon.handle.db,
        cloud,
        webSocketFactory: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket as unknown as WebSocket;
        },
      });

    const first = makeService(fakeCloud());
    await first.configure({ enabled: true });
    first.handleAuthLost();
    expect(first.info().enabled).toBe(true);
    expect(first.info().authLost).toBe(true);
    expect(first.info().connected).toBe(false);
    first.close();

    const second = makeService(fakeCloud(false));
    await second.restore();
    expect(second.info().enabled).toBe(true);
    expect(second.info().authLost).toBe(true);
    expect(sockets).toHaveLength(1);
    second.close();
  });
});

describe('[daemon/mobile-relay-identity-persist] 配对密钥与设备标识持久化', () => {
  it('[device-identity/desktop-stable-id] 首次启动生成设备标识并跨实例保持，不保存公私钥对', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const makeService = (): MobileRelayService =>
      new MobileRelayService({
        manager: testDaemon.handle.manager,
        db: testDaemon.handle.db,
      });

    const first = makeService();
    const info = first.info();
    expect(info.computerId).toBe('');
    expect(isMobilePairingKey(info.pairingKey)).toBe(true);
    first.close();

    const stored = new SettingsRepository(testDaemon.handle.db).get<Record<string, unknown>>(
      'mobile.identity',
    );
    expect(typeof stored?.deviceId).toBe('string');
    expect((stored?.deviceId as string).length).toBeGreaterThan(10);

    const second = makeService();
    expect(second.info().computerId).toBe('');
    expect(second.info().pairingKey).toBe(info.pairingKey);
    expect(second.deviceId).toBe(first.deviceId);
    second.close();

    expect(stored).toMatchObject({
      computerId: '',
      pairingKey: info.pairingKey,
    });
    expect(stored).not.toHaveProperty('publicKey');
    expect(stored).not.toHaveProperty('privateKey');
  });

});
