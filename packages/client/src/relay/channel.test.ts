import { describe, expect, it, vi } from 'vitest';
import { RelayChannel, type RelayChannelOptions } from './channel.js';

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0;
  binaryType?: string;
  sent: ArrayBuffer[] = [];
  closed = false;
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (!(data instanceof ArrayBuffer)) throw new Error('expected ArrayBuffer');
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close', {});
  }

  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }

  message(data: unknown): void {
    this.emit('message', { data });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function waitFor<T>(predicate: () => T | null | undefined, timeout = 2_000): Promise<T> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      const value = predicate();
      if (value !== null && value !== undefined) {
        resolve(value);
        return;
      }
      if (Date.now() - started > timeout) {
        reject(new Error('waitFor timeout'));
        return;
      }
      setTimeout(tick, 5);
    };
    tick();
  });
}

function options(overrides: Partial<RelayChannelOptions> = {}): RelayChannelOptions {
  return {
    buildUrl: (token) => `ws://relay?token=${token}`,
    getToken: async () => 'token-1',
    onRaw: () => undefined,
    createSocket: (url) => new FakeSocket(url) as unknown as WebSocket,
    reconnectMin: 5,
    reconnectMax: 10,
    ...overrides,
  };
}

async function openChannel(
  overrides: Partial<RelayChannelOptions> = {},
): Promise<{ channel: RelayChannel; socket: FakeSocket }> {
  FakeSocket.instances = [];
  const channel = new RelayChannel(options(overrides));
  const connecting = channel.connect();
  await waitFor(() => FakeSocket.instances[0]);
  const socket = FakeSocket.instances[0];
  if (socket === undefined) throw new Error('socket missing');
  socket.open();
  await connecting;
  return { channel, socket };
}

describe('relay channel binary transport', () => {
  it('sends raw binary frames and sets binaryType', async () => {
    const { channel, socket } = await openChannel();
    expect(socket.binaryType).toBe('arraybuffer');
    const payload = new Uint8Array([1, 2, 3]);
    expect(channel.sendRaw(payload)).toBe(true);
    expect(new Uint8Array(socket.sent[0] ?? new ArrayBuffer(0))).toEqual(payload);
    await channel.close();
  });

  it('passes incoming binary frames to onRaw and ignores text frames', async () => {
    const onRaw = vi.fn();
    const { channel, socket } = await openChannel({ onRaw });
    socket.message('{"type":"ping"}');
    expect(onRaw).not.toHaveBeenCalled();
    const payload = new Uint8Array([4, 5]);
    socket.message(payload.buffer);
    expect(onRaw).toHaveBeenCalledWith(payload);
    await channel.close();
  });

  it('reconnects with a fresh token after close', async () => {
    let token = 1;
    const { channel, socket } = await openChannel({
      getToken: async () => `token-${token++}`,
    });
    expect(socket.url).toContain('token=token-1');
    socket.close();
    const next = await waitFor(() => FakeSocket.instances[1]);
    expect(next.url).toContain('token=token-2');
    await channel.close();
  });

  it('reconnectNow does not abort a CONNECTING socket', async () => {
    FakeSocket.instances = [];
    const channel = new RelayChannel(options());
    const connecting = channel.connect();
    const socket = await waitFor(() => FakeSocket.instances[0]);
    expect(socket.readyState).toBe(0);

    channel.reconnectNow();
    expect(socket.readyState).toBe(0);
    expect(FakeSocket.instances).toHaveLength(1);

    socket.open();
    await expect(connecting).resolves.toBeUndefined();
    await channel.close();
  });

  it('reconnectNow closes an OPEN socket and reconnects', async () => {
    const { channel, socket } = await openChannel();
    channel.reconnectNow();
    expect(socket.readyState).toBe(3);
    const next = await waitFor(() => FakeSocket.instances[1]);
    next.open();
    await channel.close();
  });

  it('reports scheduled reconnect attempts and resets after open', async () => {
    const attempts: number[] = [];
    const { channel, socket } = await openChannel({
      onReconnectAttempt: (attempt) => attempts.push(attempt),
    });
    socket.close();
    await waitFor(() => (attempts.length === 1 ? true : null));
    expect(attempts).toEqual([1]);

    const retry = await waitFor(() => FakeSocket.instances[1]);
    retry.close();
    await waitFor(() => (attempts.length === 2 ? true : null));
    expect(attempts).toEqual([1, 2]);

    const next = await waitFor(() => FakeSocket.instances[2]);
    next.open();
    await waitFor(() => (next.readyState === 1 ? true : null));
    next.close();
    await waitFor(() => (attempts.length === 3 ? true : null));
    expect(attempts[2]).toBe(1);
    await channel.close();
  });

  it('reports auth loss when no token is available', async () => {
    const onAuthLost = vi.fn();
    const channel = new RelayChannel(options({ getToken: async () => null, onAuthLost }));
    await expect(channel.connect()).rejects.toThrow('relay authentication required');
    expect(onAuthLost).toHaveBeenCalled();
    await channel.close();
  });
});
