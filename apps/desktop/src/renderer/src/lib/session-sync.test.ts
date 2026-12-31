import { describe, expect, it, vi } from 'vitest';
import { Code, ConnectError } from '@connectrpc/connect';
import type { Event, LiveEvent, Session } from '@agentgo/client/daemon';
import { startSessionSync, type SessionSyncClient } from './session-sync.js';

const session = {
  id: 's1',
  agentId: 'agent-1',
  status: 0,
  createdAt: 0n,
  updatedAt: 0n,
} as unknown as Session;

function event(seq: bigint): Event {
  return {
    seq,
    sessionId: 's1',
    turnId: 't1',
    rowKind: 'line',
    type: 'user',
    payloadJson: '{}',
    createdAt: seq,
  } as unknown as Event;
}

class FakeSyncClient implements SessionSyncClient {
  sessionMissing = false;
  getSessionError: unknown = null;
  getSessionCalls = 0;
  listFailures = 0;
  listCalls: Array<{ afterSeq: bigint; limit: number }> = [];
  subscribeCalls: bigint[] = [];
  liveSubscribes = 0;
  liveFailures = 0;
  pages: Array<{ events: Event[]; lastSeq: bigint }> = [];
  defaultLastSeq = 0n;
  durableEnds = 0;
  durableEvents: Event[] = [];

  async getSession(): Promise<{ session?: Session }> {
    this.getSessionCalls += 1;
    if (this.getSessionError !== null) throw this.getSessionError;
    return this.sessionMissing ? {} : { session };
  }

  async listSessionEvents(request: {
    sessionId: string;
    afterSeq: bigint;
    limit: number;
  }): Promise<{ events: Event[]; lastSeq: bigint }> {
    this.listCalls.push({ afterSeq: request.afterSeq, limit: request.limit });
    if (this.listFailures > 0) {
      this.listFailures -= 1;
      throw new Error('history unavailable');
    }
    return this.pages.shift() ?? { events: [], lastSeq: this.defaultLastSeq };
  }

  subscribeEvents(
    request: { sessionId: string; afterSeq: bigint },
    options: { signal: AbortSignal },
  ): AsyncIterable<{ event?: Event }> {
    this.subscribeCalls.push(request.afterSeq);
    const ends = this.durableEnds > 0;
    if (ends) this.durableEnds -= 1;
    return this.stream(this.durableEvents, options.signal, ends);
  }

  subscribeLive(
    _request: { sessionId: string },
    options: { signal: AbortSignal },
  ): AsyncIterable<{ event?: LiveEvent }> {
    this.liveSubscribes += 1;
    if (this.liveFailures > 0) {
      this.liveFailures -= 1;
      return {
        [Symbol.asyncIterator](): AsyncIterator<{ event?: LiveEvent }> {
          return {
            async next(): Promise<IteratorResult<{ event?: LiveEvent }>> {
              throw new ConnectError('live subscription fell behind', Code.ResourceExhausted);
            },
          };
        },
      };
    }
    return this.stream([], options.signal, false) as AsyncIterable<{ event?: LiveEvent }>;
  }

  private async *stream(
    events: Event[],
    signal: AbortSignal,
    endAfterYield: boolean,
  ): AsyncIterable<{ event?: Event }> {
    for (const item of events) yield { event: item };
    if (endAfterYield) return;
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
  }
}

async function waitFor(
  predicate: () => boolean,
  timeout = 2_000,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('waitFor timeout');
}

function callbacks() {
  return {
    onSession: vi.fn(),
    toRow: (item: Event) => ({
      type: item.type,
      payload: {},
      seq: Number(item.seq),
      rowKind: 'line' as const,
      createdAt: Number(item.createdAt),
    }),
    onHydrate: vi.fn(),
    onDurable: vi.fn(),
    onLive: vi.fn(),
    onStatus: vi.fn(),
    onDaemonUnavailable: vi.fn(),
    onNotFound: vi.fn(),
  };
}

describe('[desktop-chat/hydrate-failure-retry] 桌面端双流同步', () => {
  it('首次水合一次并从最新游标订阅', async () => {
    const client = new FakeSyncClient();
    client.pages = [
      { events: [event(1n), event(2n)], lastSeq: 2n },
      { events: [], lastSeq: 2n },
    ];
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 0n,
      retryDelay: () => 1,
      ...cb,
    });
    await waitFor(() => client.subscribeCalls.length === 1);
    expect(cb.onHydrate).toHaveBeenCalledTimes(1);
    expect(cb.onHydrate.mock.calls[0]?.[2]).toBe(2n);
    expect(client.subscribeCalls).toEqual([2n]);
    expect(client.liveSubscribes).toBe(1);
    stop();
  });
});

describe('[events/live-reconnect-independent] live 断流独立重连', () => {
  it('live 流失败时只重连 live，不中断 durable', async () => {
    const client = new FakeSyncClient();
    client.pages = [{ events: [], lastSeq: 0n }];
    client.liveFailures = 1;
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 0n,
      retryDelay: () => 1,
      ...cb,
    });
    await waitFor(() => client.liveSubscribes >= 2);
    expect(client.subscribeCalls).toEqual([0n]);
    expect(client.getSessionCalls).toBe(1);
    expect(cb.onStatus).not.toHaveBeenCalledWith('offline', expect.anything());
    stop();
  });
});

describe('[desktop-chat/stream-reconnect] 断流按游标续订', () => {
  it('durable 流结束后从游标重订阅且不重复水合', async () => {
    const client = new FakeSyncClient();
    client.pages = [
      { events: [event(1n), event(2n)], lastSeq: 2n },
      { events: [], lastSeq: 2n },
    ];
    client.defaultLastSeq = 2n;
    client.durableEnds = 1;
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 0n,
      retryDelay: () => 1,
      ...cb,
    });
    await waitFor(() => client.subscribeCalls.length >= 2);
    expect(cb.onHydrate).toHaveBeenCalledTimes(1);
    expect(client.subscribeCalls.slice(0, 2)).toEqual([2n, 2n]);
    expect(
      client.listCalls.some((call) => call.afterSeq === 2n && call.limit === 1),
    ).toBe(true);
    stop();
  });

  it('水合失败不订阅，重试成功后订阅', async () => {
    const client = new FakeSyncClient();
    client.listFailures = 1;
    client.pages = [{ events: [], lastSeq: 2n }];
    client.defaultLastSeq = 2n;
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 0n,
      retryDelay: () => 1,
      ...cb,
    });
    await waitFor(() => cb.onHydrate.mock.calls.length === 1);
    expect(client.subscribeCalls).toEqual([2n]);
    expect(cb.onStatus).toHaveBeenCalledWith('offline', expect.anything());
    stop();
  });
});

describe('[desktop-chat/daemon-restart-resubscribe] Daemon 不可用', () => {
  it('不可用错误触发 onDaemonUnavailable 并重试', async () => {
    const client = new FakeSyncClient();
    client.getSessionError = new ConnectError('daemon down', Code.Unavailable);
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 0n,
      retryDelay: () => 1_000,
      ...cb,
    });
    await waitFor(() => cb.onDaemonUnavailable.mock.calls.length >= 1);
    expect(cb.onStatus).toHaveBeenCalledWith('offline', expect.anything());
    stop();
  });

  it('会话不存在时停止重试并回调 onNotFound', async () => {
    const client = new FakeSyncClient();
    client.sessionMissing = true;
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 0n,
      retryDelay: () => 1,
      ...cb,
    });
    await waitFor(() => cb.onNotFound.mock.calls.length === 1);
    const calls = client.getSessionCalls;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.getSessionCalls).toBe(calls);
    stop();
  });

  it('清理后停止重试', async () => {
    const client = new FakeSyncClient();
    client.getSessionError = new ConnectError('daemon down', Code.Unavailable);
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 0n,
      retryDelay: () => 100,
      ...cb,
    });
    await waitFor(() => client.getSessionCalls >= 1);
    stop();
    const calls = client.getSessionCalls;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.getSessionCalls).toBe(calls);
  });
});

describe('[desktop-chat/session-switch-cache-restore] 已水合游标恢复', () => {
  it('从缓存游标继续订阅时不重新全量水合，并增量补齐 backlog', async () => {
    const client = new FakeSyncClient();
    client.defaultLastSeq = 4n;
    client.durableEvents = [event(3n), event(4n)];
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 2n,
      initiallyHydrated: true,
      retryDelay: () => 1,
      ...cb,
    });
    await waitFor(() => cb.onDurable.mock.calls.length === 2);
    expect(cb.onHydrate).not.toHaveBeenCalled();
    expect(client.listCalls).toEqual([{ afterSeq: 2n, limit: 1 }]);
    expect(client.subscribeCalls).toEqual([2n]);
    expect(cb.onDurable.mock.calls.map((call) => call[0])).toEqual([event(3n), event(4n)]);
    stop();
  });
});

describe('[desktop-chat/session-switch-cache-invalidate] 服务端游标回退', () => {
  it('探测到游标小于缓存游标时重新全量水合并从新游标订阅', async () => {
    const client = new FakeSyncClient();
    client.pages = [
      { events: [], lastSeq: 2n },
      { events: [event(1n), event(2n)], lastSeq: 2n },
    ];
    const cb = callbacks();
    const stop = startSessionSync({
      client,
      sessionId: 's1',
      getCursor: () => 5n,
      initiallyHydrated: true,
      retryDelay: () => 1,
      ...cb,
    });
    await waitFor(() => client.subscribeCalls.length === 1);
    expect(cb.onHydrate).toHaveBeenCalledTimes(1);
    expect(cb.onHydrate.mock.calls[0]?.[2]).toBe(2n);
    expect(client.listCalls).toEqual([
      { afterSeq: 5n, limit: 1 },
      { afterSeq: 0n, limit: 500 },
    ]);
    expect(client.subscribeCalls).toEqual([2n]);
    stop();
  });
});
