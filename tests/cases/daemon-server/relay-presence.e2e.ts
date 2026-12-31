import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LoginProvider, LoginStatus } from '@agentgo/proto/server';
import {
  decodeFrame,
  decodeMobileResponse,
  decodeNoticeFrame,
  encodeFrame,
  openRelayPayload,
  sealRelayPayload,
  encodeMobileRequest,
} from '@agentgo/client/relay';
import {
  createTempHome,
  login,
  startDaemon,
  startServer,
  waitFor,
  type DaemonProcess,
  type ServerProcess,
  type TempHome,
} from '../../harness/index.js';

/** Sealed request a phone can send; ping keeps the daemon side deterministic. */
function sealedRequest(pairingKey: string, computerId: string, id: string): Uint8Array {
  return encodeFrame(
    { kind: 'request' },
    sealRelayPayload(
      pairingKey,
      encodeMobileRequest({ kind: 'request', id, method: 'ping', params: {} }),
      computerId,
      'raw',
    ),
    'raw',
  );
}

function openSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('open', () => resolve(socket), { once: true });
    socket.addEventListener(
      'error',
      () => reject(new Error('relay socket failed to open')),
      { once: true },
    );
  });
}

/** Buffers relay frames so a notice that arrives between assertions is not lost. */
class FrameQueue {
  private readonly frames: Uint8Array[] = [];
  private readonly waiters: Array<{
    resolve(value: Uint8Array): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(socket: WebSocket) {
    socket.addEventListener('message', (event) => {
      const bytes = new Uint8Array(event.data as ArrayBuffer);
      const waiter = this.waiters.shift();
      if (waiter === undefined) {
        this.frames.push(bytes);
        return;
      }
      clearTimeout(waiter.timer);
      waiter.resolve(bytes);
    });
  }

  next(timeout = 10_000): Promise<Uint8Array> {
    const queued = this.frames.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((waiter) => waiter.timer === timer);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error('relay frame timeout'));
      }, timeout);
      this.waiters.push({ resolve, reject, timer });
    });
  }
}

async function expectNotice(
  queue: FrameQueue,
  kind: 'computer_offline' | 'computer_online',
  timeout = 10_000,
): Promise<void> {
  const bytes = await queue.next(timeout);
  expect(decodeNoticeFrame(bytes)).toBe(kind);
}

async function expectNoSealedResponse(
  queue: FrameQueue,
  pairingKey: string,
  computerId: string,
  timeout = 600,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    let bytes: Uint8Array;
    try {
      bytes = await queue.next(deadline - Date.now());
    } catch {
      return;
    }
    if (decodeNoticeFrame(bytes) !== null) continue;
    const frame = decodeFrame(bytes);
    if (frame.route.kind !== 'response') continue;
    const response = decodeMobileResponse(
      openRelayPayload(pairingKey, frame.sealed, computerId, frame.encoding),
    );
    throw new Error(`replayed response: ${response.id}`);
  }
}

async function expectPong(
  queue: FrameQueue,
  requestId: string,
  pairingKey: string,
  computerId: string,
): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const bytes = await queue.next(deadline - Date.now());
    if (decodeNoticeFrame(bytes) !== null) continue;
    const frame = decodeFrame(bytes);
    const response = decodeMobileResponse(
      openRelayPayload(pairingKey, frame.sealed, computerId, frame.encoding),
    );
    if (response.id !== requestId) continue;
    expect(response.ok).toBe(true);
    expect(response.result).toEqual({ pong: true });
    return;
  }
  throw new Error('pong not received');
}

describe('[mobile-remote-access/desktop-offline-no-replay] 桌面中继 presence 端测', () => {
  let server: ServerProcess;
  let daemon: DaemonProcess | null = null;
  let temp: TempHome;
  let socket: WebSocket | null = null;
  let computerId = 0n;
  let computerIdText = '';
  let pairingKey = '';

  beforeAll(async () => {
    server = await startServer();
    temp = await createTempHome('agentgo-relay-presence-');
  }, 240_000);

  afterAll(async () => {
    socket?.close();
    await daemon?.cleanup().catch(() => undefined);
    await temp?.cleanup();
    await server?.stop();
  });

  it('电脑在线可请求；停止后手机即时收到离线通知且不重放；恢复后继续', async () => {
    const email = `relay-presence-${Date.now()}@example.com`;
    const { token } = await login(server, email);
    server.github.useEmail(email);

    const firstDaemon = await startDaemon({ home: temp.home, scenario: 'happy' });
    daemon = firstDaemon;
    await firstDaemon.client.cloud.setServerConfig(server.baseUrl);
    const loginStart = await firstDaemon.client.cloud.startLogin({
      provider: LoginProvider.GITHUB,
    });
    const loginPoll = await firstDaemon.client.cloud.pollLogin({
      loginSessionId: loginStart.loginSessionId,
    });
    expect(loginPoll.status).toBe(LoginStatus.AUTHORIZED);

    await firstDaemon.client.setMobileRelay({ enabled: true });
    const info = await firstDaemon.client.getMobileRelayInfo({});
    computerId = info.computerId;
    computerIdText = computerId.toString();
    pairingKey = info.pairingKey;
    await waitFor(
      async () => ((await firstDaemon.client.getMobileRelayInfo({})).connected ? true : null),
      { timeout: 20_000, description: 'daemon relay connected' },
    );

    const credential = await server
      .client(token)
      .mobile.createLoginCredential({ computerId });
    const redeemed = await server.anonymous.mobile.redeemLoginCredential({
      credential: credential.credential,
      deviceId: 'e2e-phone',
      deviceName: 'E2E Phone',
    });
    const phoneToken = redeemed.tokens?.accessToken ?? '';
    expect(phoneToken.length).toBeGreaterThan(32);

    const wsBase = server.baseUrl.replace(/^http/, 'ws');
    const phoneSocket = await openSocket(
      `${wsBase}/relay?computer_id=${encodeURIComponent(computerIdText)}&token=${encodeURIComponent(
        phoneToken,
      )}&role=mobile&device_id=e2e-phone`,
    );
    socket = phoneSocket;
    const frames = new FrameQueue(phoneSocket);

    // 电脑在线：密封请求得到 daemon 的密封响应。
    phoneSocket.send(sealedRequest(pairingKey, computerIdText, 'online-1'));
    await expectPong(frames, 'online-1', pairingKey, computerIdText);

    // 电脑停止：手机立即收到离线通知（不等待请求超时）。
    await firstDaemon.stop();
    await expectNotice(frames, 'computer_offline', 20_000);

    // 离线期间的请求只会得到离线通知，不产生响应、不排队。
    phoneSocket.send(sealedRequest(pairingKey, computerIdText, 'offline-1'));
    await expectNotice(frames, 'computer_offline');

    // 重启 Daemon：自动重新注册并广播在线，旧的离线请求不会补投。
    const restartedDaemon = await startDaemon({ home: temp.home, scenario: 'happy' });
    daemon = restartedDaemon;
    await waitFor(
      async () => ((await restartedDaemon.client.getMobileRelayInfo({})).connected ? true : null),
      { timeout: 20_000, description: 'daemon relay reconnected' },
    );
    await expectNotice(frames, 'computer_online');
    await expectNoSealedResponse(frames, pairingKey, computerIdText);

    // 恢复后新请求正常完成。
    phoneSocket.send(sealedRequest(pairingKey, computerIdText, 'online-2'));
    await expectPong(frames, 'online-2', pairingKey, computerIdText);

    // 服务端只看到密文：日志不包含配对密钥或手机令牌。
    const logs = server.logs();
    expect(logs).not.toContain(pairingKey);
    expect(logs).not.toContain(phoneToken);
  }, 120_000);
});
