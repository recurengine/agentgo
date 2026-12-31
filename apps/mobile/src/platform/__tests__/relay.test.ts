import type { AppStateStatus } from 'react-native';
import {
  decodeFrame,
  decodeMobileRequest,
  encodeFrame,
  encodeMobilePush,
  encodeMobileResponse,
  encodeNoticeFrame,
  openRelayPayload,
  sealRelayPayload,
} from '@agentgo/client/relay';
import type {
  MobileMethod,
  MobilePush,
  MobileRequest,
  MobileResponse,
} from '@agentgo/core/mobile';
import { MobileRelayClient, type MobileRelayOptions } from '../relay';

const PAIRING_KEY = `${'A'.repeat(43)}=`;

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  binaryType?: string;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: ArrayBuffer[] = [];

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (!(data instanceof ArrayBuffer)) throw new Error('expected ArrayBuffer');
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
}

const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  FakeWebSocket.instances = [];
  (globalThis as unknown as { WebSocket: typeof FakeWebSocket }).WebSocket = FakeWebSocket;
});

afterEach(() => {
  (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = originalWebSocket;
});

function relayOptions(): MobileRelayOptions {
  return {
    serverUrl: 'http://127.0.0.1:8080',
    computerId: 'computer-1',
    getAccessToken: async () => 'token',
    deviceId: 'device-1',
    pairingKey: PAIRING_KEY,
    listenAppState: false,
  };
}

async function waitFor<T>(predicate: () => T | null | undefined, timeout = 2_000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = predicate();
    if (value !== null && value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('waitFor timeout');
}

function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function openRequest(raw: ArrayBuffer, pairingKey: string): MobileRequest {
  const frame = decodeFrame(new Uint8Array(raw));
  return decodeMobileRequest(
    openRelayPayload(pairingKey, frame.sealed, 'computer-1', frame.encoding),
  );
}

function sentRequests(socket: FakeWebSocket, pairingKey: string): MobileRequest[] {
  return socket.sent.map((raw) => openRequest(raw, pairingKey));
}

function requestFrame(socket: FakeWebSocket, pairingKey: string): MobileRequest {
  const frame = sentRequests(socket, pairingKey)
    .filter((request) => request.method !== 'sync_subscriptions')
    .at(-1);
  if (frame === undefined) throw new Error('request frame missing');
  return frame;
}

function deliver(
  socket: FakeWebSocket,
  pairingKey: string,
  frame: MobileResponse | MobilePush,
  method?: MobileMethod,
): void {
  let plain: Uint8Array;
  let kind: 'response' | 'push';
  if (frame.kind === 'response') {
    if (method === undefined) throw new Error('response frame requires a method');
    plain = encodeMobileResponse(method, frame);
    kind = 'response';
  } else {
    plain = encodeMobilePush(frame);
    kind = 'push';
  }
  const sealed = sealRelayPayload(pairingKey, plain, 'computer-1', 'raw');
  socket.onmessage?.({ data: exactBuffer(encodeFrame({ kind }, sealed, 'raw')) });
}

describe('[mobile-relay/request-id-isolation] 同设备多连接请求隔离', () => {
  it('并发客户端的请求 ID 不冲突，且不会消费对方的响应', async () => {
    const a = new MobileRelayClient(relayOptions());
    const b = new MobileRelayClient(relayOptions());
    const connectA = a.connect();
    const connectB = b.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const [socketA, socketB] = FakeWebSocket.instances;
    if (socketA === undefined || socketB === undefined) {
      throw new Error('relay sockets missing');
    }
    socketA.open();
    socketB.open();
    await Promise.all([connectA, connectB]);

    const pendingA = a.request('list_projects', {});
    const pendingB = b.request('list_branches', { projectId: 'project-1' });
    const frameA = requestFrame(socketA, PAIRING_KEY);
    const frameB = requestFrame(socketB, PAIRING_KEY);
    expect(frameA.id).not.toBe(frameB.id);

    const responseForA = {
      kind: 'response' as const,
      id: frameA.id,
      ok: true,
      result: { projects: [] },
    };
    // A 的响应即使广播到 B 的连接，也不能被 B 的请求消费。
    deliver(socketB, PAIRING_KEY, responseForA, 'list_projects');
    const raceResult = await Promise.race([
      pendingB.then(() => 'resolved' as const),
      new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50)),
    ]);
    expect(raceResult).toBe('pending');

    deliver(
      socketB,
      PAIRING_KEY,
      {
        kind: 'response',
        id: frameB.id,
        ok: true,
        result: { branches: [] },
      },
      'list_branches',
    );
    deliver(socketA, PAIRING_KEY, responseForA, 'list_projects');
    await expect(pendingB).resolves.toEqual({ branches: [] });
    await expect(pendingA).resolves.toEqual({ projects: [] });

    a.close();
    b.close();
  });

  it('PUSH 帧中的 Response 载荷不能结算 pending 请求', async () => {
    const client = new MobileRelayClient(relayOptions());
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0];
    if (socket === undefined) throw new Error('relay socket missing');
    socket.open();
    await connected;

    const pending = client.request('list_projects', {});
    const frame = requestFrame(socket, PAIRING_KEY);
    const response = {
      kind: 'response' as const,
      id: frame.id,
      ok: true,
      result: { projects: [] },
    };

    const plain = encodeMobileResponse('list_projects', response);
    const sealed = sealRelayPayload(PAIRING_KEY, plain, 'computer-1', 'raw');
    socket.onmessage?.({ data: exactBuffer(encodeFrame({ kind: 'push' }, sealed, 'raw')) });

    const raceResult = await Promise.race([
      pending.then(() => 'resolved' as const),
      new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50)),
    ]);
    expect(raceResult).toBe('pending');

    deliver(socket, PAIRING_KEY, response, 'list_projects');
    await expect(pending).resolves.toEqual({ projects: [] });
    client.close();
  });
});

describe('[mobile-remote-access/pairing-key-reset-phone] 配对失效检测', () => {
  it('连接前检测到配对失效时停止并回调 onPairingLost', async () => {
    const onPairingLost = jest.fn();
    const client = new MobileRelayClient({
      ...relayOptions(),
      isPaired: async () => false,
      onPairingLost,
    });
    await expect(client.connect()).rejects.toThrow('pairing revoked');
    expect(onPairingLost).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(FakeWebSocket.instances).toHaveLength(0);
    client.close();
  });

  it('无法判断配对状态时继续连接', async () => {
    const client = new MobileRelayClient({
      ...relayOptions(),
      isPaired: async () => null,
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0];
    if (socket === undefined) throw new Error('relay socket missing');
    socket.open();
    await connected;
    expect(client.connected).toBe(true);
    client.close();
  });
});

describe('[mobile-remote-access/relay-token-renewal] relay 重连取 fresh access', () => {
  it('断线重连前重新获取 access token', async () => {
    let token = 'token-1';
    const client = new MobileRelayClient({
      ...relayOptions(),
      getAccessToken: async () => token,
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const first = FakeWebSocket.instances[0];
    if (first === undefined) throw new Error('relay socket missing');
    first.open();
    await connected;
    expect(first.url).toContain('/relay?');
    expect(first.url).toContain('token=token-1');
    expect(
      sentRequests(first, PAIRING_KEY).filter(
        (request) =>
          request.method !== 'sync_subscriptions' && request.method !== 'ping',
      ),
    ).toHaveLength(0);

    token = 'token-2';
    first.close();
    await new Promise((resolve) => setTimeout(resolve, 700));
    const second = FakeWebSocket.instances[1];
    if (second === undefined) throw new Error('relay reconnect missing');
    expect(second.url).toContain('token=token-2');
    second.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    client.close();
  });

  it('刷新被拒绝时拒绝等待中的 connect 且回调 authLost', async () => {
    const onAuthLost = jest.fn();
    const client = new MobileRelayClient({
      ...relayOptions(),
      getAccessToken: async () => null,
      onAuthLost,
    });
    await expect(client.connect()).rejects.toThrow('relay authentication required');
    expect(onAuthLost).toHaveBeenCalledTimes(1);
    client.close();
  });

  it('获取 token 失败时 openWaiters 不悬挂', async () => {
    const client = new MobileRelayClient({
      ...relayOptions(),
      getAccessToken: async () => {
        throw new Error('network down');
      },
    });
    await expect(client.connect()).rejects.toThrow('network down');
    client.close();
  });

  it('关闭后迟到解析的 token 不再建立连接', async () => {
    let resolveToken!: (token: string | null) => void;
    const tokenPromise = new Promise<string | null>((resolve) => {
      resolveToken = resolve;
    });
    const client = new MobileRelayClient({
      ...relayOptions(),
      getAccessToken: () => tokenPromise,
    });
    const pending = client.connect();
    client.close();
    resolveToken('token-late');
    await expect(pending).rejects.toThrow('relay closed');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(FakeWebSocket.instances).toHaveLength(0);
  });
});

describe('[mobile-remote-access/relay-connect-timeout] 连接建立超时恢复', () => {
  it('配对检查挂起时按超时继续连接', async () => {
    const client = new MobileRelayClient({
      ...relayOptions(),
      connectSetupTimeout: 50,
      isPaired: () => new Promise<boolean | null>(() => {}),
    });
    const connected = client.connect();
    const socket = await waitFor(() => FakeWebSocket.instances[0]);
    socket.open();
    await connected;
    expect(client.connected).toBe(true);
    client.close();
  });

  it('获取 token 挂起时失败并按退避重连', async () => {
    let calls = 0;
    const client = new MobileRelayClient({
      ...relayOptions(),
      connectSetupTimeout: 50,
      getAccessToken: () => {
        calls += 1;
        return calls === 1
          ? new Promise<string | null>(() => {})
          : Promise.resolve('token');
      },
    });
    await expect(client.connect()).rejects.toThrow('relay token timeout');
    const socket = await waitFor(() => FakeWebSocket.instances[0], 2_000);
    socket.open();
    await waitFor(() => (client.connected ? true : null), 1_000);
    expect(calls).toBeGreaterThanOrEqual(2);
    client.close();
  });

  it('WebSocket 打开挂起时关闭 socket 并按退避重连', async () => {
    const client = new MobileRelayClient({
      ...relayOptions(),
      connectSetupTimeout: 50,
    });
    await expect(client.connect()).rejects.toThrow('relay connect timed out');
    expect(FakeWebSocket.instances[0]?.readyState).toBe(3);
    const socket = await waitFor(() => FakeWebSocket.instances[1], 2_000);
    socket.open();
    await waitFor(() => (client.connected ? true : null), 1_000);
    client.close();
  });
});

describe('[mobile-remote-access/relay-heartbeat] 移动中继心跳', () => {
  it('[mobile-remote-access/relay-heartbeat] 定期发送 ping，收到 pong 后保持连接并报告在线', async () => {
    const results: boolean[] = [];
    const client = new MobileRelayClient({
      ...relayOptions(),
      heartbeatInterval: 10,
      heartbeatTimeout: 200,
      onHeartbeatResult: (online) => results.push(online),
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0];
    if (socket === undefined) throw new Error('relay socket missing');
    socket.open();
    await connected;

    const ping = await waitFor(
      () => sentRequests(socket, PAIRING_KEY).find((frame) => frame.method === 'ping') ?? null,
    );
    deliver(
      socket,
      PAIRING_KEY,
      {
        kind: 'response',
        id: ping.id,
        ok: true,
        result: { pong: true },
      },
      'ping',
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(client.connected).toBe(true);
    expect(results).toContain(true);
    client.close();
  });

  it('[mobile-remote-access/relay-heartbeat-on-open] 连接建立后立即发送心跳，不等待首个周期', async () => {
    const results: boolean[] = [];
    const client = new MobileRelayClient({
      ...relayOptions(),
      heartbeatInterval: 60_000,
      heartbeatTimeout: 200,
      onHeartbeatResult: (online) => results.push(online),
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0];
    if (socket === undefined) throw new Error('relay socket missing');
    socket.open();
    await connected;

    const ping = await waitFor(
      () => sentRequests(socket, PAIRING_KEY).find((frame) => frame.method === 'ping') ?? null,
      200,
    );
    deliver(
      socket,
      PAIRING_KEY,
      { kind: 'response', id: ping.id, ok: true, result: { pong: true } },
      'ping',
    );
    await waitFor(() => (results.includes(true) ? true : null), 200);
    client.close();
  });

  it('[mobile-remote-access/foreground-stale-heartbeat] 回前台旧 socket 心跳超时按断线重连且不报电脑离线', async () => {
    const listeners: Array<(status: AppStateStatus) => void> = [];
    const appState = {
      addEventListener: (_type: 'change', listener: (status: AppStateStatus) => void) => {
        listeners.push(listener);
        return { remove: jest.fn() };
      },
    };
    const results: boolean[] = [];
    const statuses: boolean[] = [];
    const client = new MobileRelayClient({
      ...relayOptions(),
      heartbeatInterval: 60_000,
      heartbeatTimeout: 50,
      listenAppState: true,
      appState,
      onHeartbeatResult: (online) => results.push(online),
      onDesktopStatus: (online) => statuses.push(online),
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const first = FakeWebSocket.instances[0];
    if (first === undefined) throw new Error('relay socket missing');
    first.open();
    await connected;
    const ping = await waitFor(
      () => sentRequests(first, PAIRING_KEY).find((frame) => frame.method === 'ping') ?? null,
    );
    deliver(
      first,
      PAIRING_KEY,
      { kind: 'response', id: ping.id, ok: true, result: { pong: true } },
      'ping',
    );
    await waitFor(() => (results.includes(true) ? true : null));

    listeners[0]?.('background');
    listeners[0]?.('active');
    const second = await waitFor(() => FakeWebSocket.instances[1] ?? null, 2_000);
    expect(first.readyState).toBe(3);
    expect(results).not.toContain(false);
    expect(statuses).not.toContain(false);

    second.open();
    await waitFor(() => (results.includes(false) ? true : null), 1_000);
    expect(statuses).toContain(false);
    client.close();
  });

  it('[mobile-remote-access/foreground-reconnect] AppState active 在连接建立中不打断 socket', async () => {
    const listeners: Array<(status: AppStateStatus) => void> = [];
    const appState = {
      addEventListener: (_type: 'change', listener: (status: AppStateStatus) => void) => {
        listeners.push(listener);
        return { remove: jest.fn() };
      },
    };
    const client = new MobileRelayClient({
      ...relayOptions(),
      heartbeatInterval: 60_000,
      listenAppState: true,
      appState,
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0];
    if (socket === undefined) throw new Error('relay socket missing');
    listeners[0]?.('active');
    expect(socket.readyState).toBe(0);
    expect(FakeWebSocket.instances).toHaveLength(1);

    socket.open();
    await expect(connected).resolves.toBeUndefined();
    client.close();
  });

  it('[mobile-remote-access/relay-heartbeat] 心跳超时报告桌面端离线', async () => {
    const results: boolean[] = [];
    const client = new MobileRelayClient({
      ...relayOptions(),
      heartbeatInterval: 10,
      heartbeatTimeout: 20,
      onHeartbeatResult: (online) => results.push(online),
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0];
    if (socket === undefined) throw new Error('relay socket missing');
    socket.open();
    await connected;

    await waitFor(() => (results.length > 0 ? results : null));
    expect(results[0]).toBe(false);
    client.close();
  });

  it('socket 断开导致的心跳失败不报告桌面端离线', async () => {
    const results: boolean[] = [];
    const client = new MobileRelayClient({
      ...relayOptions(),
      heartbeatInterval: 10,
      heartbeatTimeout: 200,
      onHeartbeatResult: (online) => results.push(online),
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const socket = FakeWebSocket.instances[0];
    if (socket === undefined) throw new Error('relay socket missing');
    socket.open();
    await connected;

    await waitFor(
      () => sentRequests(socket, PAIRING_KEY).find((frame) => frame.method === 'ping') ?? null,
    );
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(results).toEqual([]);
    client.close();
  });

  it('心跳超时关闭连接并使用 fresh token 重连', async () => {
    let token = 'token-1';
    const client = new MobileRelayClient({
      ...relayOptions(),
      getAccessToken: async () => token,
      heartbeatInterval: 10,
      heartbeatTimeout: 20,
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const first = FakeWebSocket.instances[0];
    if (first === undefined) throw new Error('relay socket missing');
    first.open();
    await connected;

    token = 'token-2';
    const second = await waitFor(() => FakeWebSocket.instances[1] ?? null, 3_000);
    expect(second.url).toContain('token=token-2');
    second.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    client.close();
  });

  it('AppState active 立即重连而不等待退避计时器', async () => {
    const listeners: Array<(status: AppStateStatus) => void> = [];
    const remove = jest.fn();
    const appState = {
      addEventListener: (_type: 'change', listener: (status: AppStateStatus) => void) => {
        listeners.push(listener);
        return { remove };
      },
    };
    const client = new MobileRelayClient({
      ...relayOptions(),
      heartbeatInterval: 60_000,
      heartbeatTimeout: 100,
      listenAppState: true,
      appState,
    });
    const connected = client.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const first = FakeWebSocket.instances[0];
    if (first === undefined) throw new Error('relay socket missing');
    first.open();
    await connected;

    listeners[0]?.('background');
    first.close();
    listeners[0]?.('active');
    const second = await waitFor(() => FakeWebSocket.instances[1] ?? null, 200);
    second.open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    client.close();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

async function openClient(
  options: MobileRelayOptions = relayOptions(),
): Promise<{ client: MobileRelayClient; socket: FakeWebSocket }> {
  const client = new MobileRelayClient(options);
  const connecting = client.connect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const socket = FakeWebSocket.instances.at(-1);
  if (socket === undefined) throw new Error('relay socket missing');
  socket.open();
  await connecting;
  return { client, socket };
}

function ackSubscriptions(
  socket: FakeWebSocket,
  pairingKey: string,
  acked: Set<string>,
): void {
  for (const request of sentRequests(socket, pairingKey)) {
    if (request.method !== 'sync_subscriptions' || acked.has(request.id)) continue;
    acked.add(request.id);
    deliver(
      socket,
      pairingKey,
      { kind: 'response', id: request.id, ok: true, result: { synced: true } },
      'sync_subscriptions',
    );
  }
}

describe('[mobile-remote-access/lease-renewal] session 订阅同步与续期', () => {
  it('onOpen、意图变化与定时器发送 sync_subscriptions', async () => {
    const { client, socket } = await openClient({
      ...relayOptions(),
      subscriptionRenewInterval: 40,
    });
    const acked = new Set<string>();
    await waitFor(() =>
      sentRequests(socket, PAIRING_KEY).some(
        (request) => request.method === 'sync_subscriptions',
      )
        ? true
        : null,
    );
    ackSubscriptions(socket, PAIRING_KEY, acked);

    client.subscribeSession('s1');
    await waitFor(() =>
      sentRequests(socket, PAIRING_KEY).some(
        (request) =>
          request.method === 'sync_subscriptions' &&
          (request.params.sessionIds as string[]).includes('s1'),
      )
        ? true
        : null,
    );
    ackSubscriptions(socket, PAIRING_KEY, acked);

    await waitFor(
      () =>
        sentRequests(socket, PAIRING_KEY).filter(
          (request) =>
            request.method === 'sync_subscriptions' &&
            (request.params.sessionIds as string[]).includes('s1'),
        ).length >= 2
          ? true
          : null,
      1_000,
    );
    client.close();
  });

  it('[mobile-remote-access/resubscribe-after-daemon-reconnect] resubscribe_required 立即重发', async () => {
    const { client, socket } = await openClient();
    const acked = new Set<string>();
    await waitFor(() =>
      sentRequests(socket, PAIRING_KEY).some(
        (request) => request.method === 'sync_subscriptions',
      )
        ? true
        : null,
    );
    ackSubscriptions(socket, PAIRING_KEY, acked);
    client.subscribeSession('s1');
    await waitFor(() =>
      sentRequests(socket, PAIRING_KEY).some(
        (request) =>
          request.method === 'sync_subscriptions' &&
          (request.params.sessionIds as string[]).includes('s1'),
      )
        ? true
        : null,
    );
    ackSubscriptions(socket, PAIRING_KEY, acked);
    socket.sent = [];
    deliver(socket, PAIRING_KEY, { kind: 'resubscribe_required' });
    await waitFor(() =>
      sentRequests(socket, PAIRING_KEY).some(
        (request) =>
          request.method === 'sync_subscriptions' &&
          (request.params.sessionIds as string[]).includes('s1'),
      )
        ? true
        : null,
    );
    client.close();
  });

  it('取消订阅后发送空集合', async () => {
    const { client, socket } = await openClient();
    const acked = new Set<string>();
    await waitFor(() =>
      sentRequests(socket, PAIRING_KEY).some(
        (request) => request.method === 'sync_subscriptions',
      )
        ? true
        : null,
    );
    ackSubscriptions(socket, PAIRING_KEY, acked);
    client.subscribeSession('s1');
    await waitFor(() =>
      sentRequests(socket, PAIRING_KEY).some(
        (request) =>
          request.method === 'sync_subscriptions' &&
          (request.params.sessionIds as string[]).includes('s1'),
      )
        ? true
        : null,
    );
    ackSubscriptions(socket, PAIRING_KEY, acked);
    socket.sent = [];
    client.unsubscribeSession('s1');
    await waitFor(() =>
      sentRequests(socket, PAIRING_KEY).some(
        (request) =>
          request.method === 'sync_subscriptions' &&
          (request.params.sessionIds as string[]).length === 0,
      )
        ? true
        : null,
    );
    client.close();
  });
});

function deliverNotice(socket: FakeWebSocket, kind: 'computer_offline' | 'computer_online'): void {
  socket.onmessage?.({ data: exactBuffer(encodeNoticeFrame(kind)) });
}

describe('[mobile-remote-access/desktop-offline-notice] 桌面离线通知', () => {
  it('[mobile-remote-access/desktop-offline-request-fails-fast] 离线通知立即拒绝进行中与后续请求', async () => {
    const { client, socket } = await openClient();
    const pending = client.request('ping', {});
    await waitFor(
      () =>
        sentRequests(socket, PAIRING_KEY).some((frame) => frame.method === 'ping')
          ? true
          : null,
    );
    const sentBefore = socket.sent.length;
    deliverNotice(socket, 'computer_offline');
    await expect(pending).rejects.toThrow('desktop offline');
    await expect(client.request('ping', {})).rejects.toThrow('desktop offline');
    expect(socket.sent.length).toBe(sentBefore);
    // The notice rejects the in-flight heartbeat too; that must not be mistaken
    // for a ping timeout and close the healthy relay socket.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(socket.readyState).toBe(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
    client.close();
  });

  it('[mobile-remote-access/desktop-offline-recovered] 在线通知恢复请求', async () => {
    const statuses: boolean[] = [];
    const { client, socket } = await openClient({
      ...relayOptions(),
      onDesktopStatus: (online) => statuses.push(online),
    });
    deliverNotice(socket, 'computer_offline');
    await expect(client.request('ping', {})).rejects.toThrow('desktop offline');
    deliverNotice(socket, 'computer_online');
    const pending = client.request('ping', {});
    const frame = await waitFor(
      () =>
        sentRequests(socket, PAIRING_KEY)
          .filter((request) => request.method === 'ping')
          .at(-1) ?? null,
    );
    deliver(
      socket,
      PAIRING_KEY,
      { kind: 'response', id: frame.id, ok: true, result: { pong: true } },
      'ping',
    );
    await expect(pending).resolves.toEqual({ pong: true });
    expect(statuses).toEqual([false, true]);
    client.close();
  });
});

describe('[mobile-remote-access/catalog-incremental] 会话列表广播', () => {
  it('session_events_changed 与 sessions_changed 回调', async () => {
    const onSessionsChanged = jest.fn();
    const onSessionEventsChanged = jest.fn();
    const { client, socket } = await openClient({
      ...relayOptions(),
      onSessionsChanged,
      onSessionEventsChanged,
    });
    deliver(socket, PAIRING_KEY, { kind: 'sessions_changed' });
    deliver(socket, PAIRING_KEY, {
      kind: 'session_events_changed',
      sessionId: 's1',
      lastSeq: 9,
    });
    expect(onSessionsChanged).toHaveBeenCalledTimes(1);
    expect(onSessionEventsChanged).toHaveBeenCalledWith({ sessionId: 's1', lastSeq: 9 });
    client.close();
  });
});

describe('[mobile-remote-access/relay-compressed-payload] 中继载荷压缩', () => {
  it('uses zstd when sending a large request and decodes zstd pushes by frame encoding', async () => {
    const compress = jest.fn(async (data: Uint8Array) => data.slice(0, 64));
    const decompress = jest.fn(async (data: Uint8Array) => data);
    const onSessionsChanged = jest.fn();
    const { client, socket } = await openClient({
      ...relayOptions(),
      payloadCodec: { compress, decompress },
      onSessionsChanged,
    });

    void client
      .request('start_turn', {
        sessionId: 's1',
        clientTurnId: 'turn-1',
        input: 'x'.repeat(2_000),
      })
      .catch(() => undefined);
    const raw = await waitFor(() =>
      socket.sent.find((entry) => {
        const frame = decodeFrame(new Uint8Array(entry));
        return frame.route.kind === 'request' && frame.encoding === 'zstd';
      }),
    );
    expect(compress).toHaveBeenCalledTimes(1);
    const sent = decodeFrame(new Uint8Array(raw!));
    expect(sent.encoding).toBe('zstd');
    expect(sent.sealed.ciphertext.length).toBeGreaterThan(64);

    const plain = encodeMobilePush({ kind: 'sessions_changed' });
    const sealed = sealRelayPayload(PAIRING_KEY, plain, 'computer-1', 'zstd');
    socket.onmessage?.({
      data: exactBuffer(encodeFrame({ kind: 'push' }, sealed, 'zstd')),
    });
    await waitFor(() => (onSessionsChanged.mock.calls.length > 0 ? true : null));
    expect(decompress).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      expect.any(Number),
    );
    expect(onSessionsChanged).toHaveBeenCalledTimes(1);
    client.close();
  });
});

describe('[mobile-remote-access/relay-async-order] 异步解压顺序', () => {
  it('does not let a raw frame overtake a compressed frame on the same connection', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    const { client, socket } = await openClient({
      ...relayOptions(),
      payloadCodec: {
        compress: async (data) => data,
        decompress: async (data) => {
          await gate;
          return data;
        },
      },
      onSessionsChanged: () => order.push('sessions'),
      onSessionEventsChanged: () => order.push('events'),
    });

    const first = sealRelayPayload(
      PAIRING_KEY,
      encodeMobilePush({ kind: 'sessions_changed' }),
      'computer-1',
      'zstd',
    );
    socket.onmessage?.({
      data: exactBuffer(encodeFrame({ kind: 'push' }, first, 'zstd')),
    });
    deliver(socket, PAIRING_KEY, {
      kind: 'session_events_changed',
      sessionId: 's1',
      lastSeq: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual([]);

    release();
    await waitFor(() => (order.length === 2 ? true : null));
    expect(order).toEqual(['sessions', 'events']);
    client.close();
  });
});
