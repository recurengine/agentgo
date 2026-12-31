import { Code, ConnectError } from '@connectrpc/connect';
import { backoffDelay, DEFAULT_SYNC_BACKOFF } from '@agentgo/core/retry';
import type { TranscriptRow } from '@agentgo/core/transcript';
import type { Event, LiveEvent, Session } from '@agentgo/client/daemon';

export interface SessionSyncClient {
  getSession(
    request: { sessionId: string },
    options?: { signal?: AbortSignal },
  ): Promise<{ session?: Session | undefined }>;
  listSessionEvents(
    request: { sessionId: string; afterSeq: bigint; limit: number },
    options?: { signal?: AbortSignal },
  ): Promise<{ events: Event[]; lastSeq: bigint }>;
  subscribeEvents(
    request: { sessionId: string; afterSeq: bigint },
    options: { signal: AbortSignal },
  ): AsyncIterable<{ event?: Event | undefined }>;
  subscribeLive(
    request: { sessionId: string },
    options: { signal: AbortSignal },
  ): AsyncIterable<{ event?: LiveEvent | undefined }>;
}

export interface SessionSyncOptions {
  client: SessionSyncClient;
  sessionId: string;
  getCursor(): bigint;
  /**
   * True when the caller already holds a cached projection at `getCursor()`.
   * The first attempt probes the server cursor and resumes incrementally
   * instead of re-reading the full history from seq 0.
   */
  initiallyHydrated?: boolean;
  /** Convert one wire event to the canonical transcript row. */
  toRow(event: Event): TranscriptRow;
  onSession(session: Session): void;
  onHydrate(
    session: Session,
    rows: TranscriptRow[],
    lastSeq: bigint,
    signal: AbortSignal,
  ): void | Promise<void>;
  onDurable(event: Event): void;
  onLive(event: LiveEvent): void;
  onStatus(state: 'connecting' | 'online' | 'offline', error?: unknown): void;
  onDaemonUnavailable?(error: unknown): void;
  onNotFound?(): void;
  retryDelay?(attempt: number): number;
}

class SessionNotFoundError extends Error {}

function retryDelay(attempt: number): number {
  return backoffDelay(attempt, DEFAULT_SYNC_BACKOFF);
}

function isDaemonUnavailable(error: unknown): boolean {
  if (error instanceof ConnectError) {
    return (
      error.code === Code.Unavailable ||
      error.code === Code.Unauthenticated ||
      error.code === Code.DeadlineExceeded
    );
  }
  return error instanceof TypeError;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Keeps a desktop session hydrated and subscribed. Hydration runs once per
 * start unless the caller resumes from a cached projection; reconnects
 * re-subscribe durable from the last applied cursor and re-subscribe live
 * without resetting rendered history.
 */
export function startSessionSync(options: SessionSyncOptions): () => void {
  const root = new AbortController();
  const delayFor = options.retryDelay ?? retryDelay;
  let stopped = false;
  let hydrated = options.initiallyHydrated === true;
  let attempt = 0;
  let appliedCursor = options.getCursor();

  const isStopped = (): boolean => stopped || root.signal.aborted;

  const hydrateAll = async (
    signal: AbortSignal,
  ): Promise<{ rows: TranscriptRow[]; lastSeq: bigint }> => {
    const rows: TranscriptRow[] = [];
    let afterSeq = 0n;
    let lastSeq = 0n;
    const yieldEvery = 2000;
    let sinceYield = 0;
    for (;;) {
      const page = await options.client.listSessionEvents(
        { sessionId: options.sessionId, afterSeq, limit: 500 },
        { signal },
      );
      // Convert page-by-page and drop the wire events immediately: a large
      // history otherwise keeps both the protobuf strings and parsed rows.
      for (const event of page.events) rows.push(options.toRow(event));
      sinceYield += page.events.length;
      lastSeq = page.lastSeq;
      if (page.events.length === 0) break;
      afterSeq = page.events[page.events.length - 1]?.seq ?? afterSeq;
      if (afterSeq >= lastSeq) break;
      if (sinceYield >= yieldEvery) {
        sinceYield = 0;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (signal.aborted) return { rows, lastSeq };
      }
    }
    return { rows, lastSeq };
  };

  const pumpDurable = async (signal: AbortSignal, afterSeq: bigint): Promise<void> => {
    for await (const update of options.client.subscribeEvents(
      { sessionId: options.sessionId, afterSeq },
      { signal },
    )) {
      if (signal.aborted) return;
      const event = update.event;
      if (event === undefined || event.seq <= appliedCursor) continue;
      appliedCursor = event.seq;
      options.onDurable(event);
    }
  };

  const pumpLive = async (signal: AbortSignal): Promise<void> => {
    let liveAttempt = 0;
    while (!signal.aborted) {
      let iterator: AsyncIterator<{ event?: LiveEvent | undefined }> | undefined;
      try {
        const stream = options.client.subscribeLive(
          { sessionId: options.sessionId },
          { signal },
        );
        iterator = stream[Symbol.asyncIterator]();
        while (!signal.aborted) {
          let next: IteratorResult<{ event?: LiveEvent | undefined }>;
          try {
            next = await iterator.next();
          } catch {
            if (signal.aborted) return;
            break;
          }
          if (next.done === true) break;
          liveAttempt = 0;
          if (next.value.event !== undefined) options.onLive(next.value.event);
        }
      } finally {
        if (iterator?.return !== undefined) {
          await iterator.return().catch(() => undefined);
        }
      }
      if (signal.aborted) return;
      liveAttempt += 1;
      await sleep(delayFor(liveAttempt), signal);
    }
  };

  const rehydrate = async (session: Session, signal: AbortSignal): Promise<boolean> => {
    const result = await hydrateAll(signal);
    if (isStopped()) return false;
    await options.onHydrate(session, result.rows, result.lastSeq, signal);
    if (isStopped()) return false;
    appliedCursor = result.lastSeq;
    return true;
  };

  const runAttempt = async (attemptController: AbortController): Promise<void> => {
    const signal = attemptController.signal;
    options.onStatus('connecting');
    const reply = await options.client.getSession(
      { sessionId: options.sessionId },
      { signal },
    );
    if (isStopped()) return;
    const session = reply.session;
    if (session === undefined) throw new SessionNotFoundError();

    if (!hydrated) {
      if (!(await rehydrate(session, signal))) return;
      hydrated = true;
    } else {
      const probe = await options.client.listSessionEvents(
        { sessionId: options.sessionId, afterSeq: appliedCursor, limit: 1 },
        { signal },
      );
      if (isStopped()) return;
      if (probe.lastSeq < appliedCursor) {
        if (!(await rehydrate(session, signal))) return;
      }
    }
    if (isStopped()) return;
    options.onSession(session);
    attempt = 0;
    options.onStatus('online');

    const liveController = new AbortController();
    const abortLive = (): void => liveController.abort();
    signal.addEventListener('abort', abortLive, { once: true });
    let liveFailure: unknown;
    let liveFailed = false;
    const liveTask = pumpLive(liveController.signal).catch((error: unknown) => {
      liveFailed = true;
      liveFailure = error;
      attemptController.abort();
    });
    try {
      await pumpDurable(signal, appliedCursor);
      if (!signal.aborted) throw new Error('session stream ended');
    } catch (error) {
      if (liveFailed) throw liveFailure;
      throw error;
    } finally {
      signal.removeEventListener('abort', abortLive);
      liveController.abort();
      await liveTask;
    }
  };

  void (async () => {
    while (!isStopped()) {
      const attemptController = new AbortController();
      const abortAttempt = (): void => attemptController.abort();
      root.signal.addEventListener('abort', abortAttempt, { once: true });
      let terminal = false;
      let nextDelay = 0;
      try {
        await runAttempt(attemptController);
      } catch (error) {
        if (isStopped()) break;
        if (error instanceof SessionNotFoundError) {
          terminal = true;
          options.onStatus('offline', error);
          options.onNotFound?.();
        } else {
          options.onStatus('offline', error);
          if (isDaemonUnavailable(error)) options.onDaemonUnavailable?.(error);
          attempt += 1;
          nextDelay = delayFor(attempt);
        }
      } finally {
        attemptController.abort();
        root.signal.removeEventListener('abort', abortAttempt);
      }
      if (terminal || isStopped()) break;
      await sleep(nextDelay, root.signal);
    }
  })();

  return () => {
    stopped = true;
    root.abort();
  };
}
