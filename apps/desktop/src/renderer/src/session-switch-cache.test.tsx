import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { Event, Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeSession,
} from './test-utils.js';

function session(id: string, title: string): Session {
  return {
    ...fakeSession,
    id,
    title,
    status: SessionStatus.COMPLETED,
    projectId: 'project-1',
    projectPath: '/tmp/demo',
  } as unknown as Session;
}

function userLine(sessionId: string, seq: number, text: string): Event {
  const uuid = `${sessionId}-u-${seq}`;
  return {
    seq: BigInt(seq),
    sessionId,
    turnId: `turn-${seq}`,
    rowKind: 'line',
    type: 'user',
    uuid,
    provider: 'fake',
    payloadJson: JSON.stringify({
      type: 'user',
      uuid,
      message: { role: 'user', content: text },
    }),
    createdAt: BigInt(seq),
  } as unknown as Event;
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

describe('[desktop-chat/session-switch-cache-restore] 切换会话复用缓存', () => {
  it('切回已加载会话立即显示缓存并增量补齐离开期间事件，不重新全量读取历史', async () => {
    const sessionA = session('session-1', 'Alpha');
    const sessionB = session('session-2', 'Beta');
    const daemon = createFakeDaemon({ sessions: [sessionA, sessionB], session: sessionA });
    const durable = new Map<string, Event[]>([
      ['session-1', [userLine('session-1', 1, 'alpha')]],
      ['session-2', [userLine('session-2', 1, 'beta')]],
    ]);

    let holdSessionA = false;
    let releaseSessionA: (() => void) | null = null;
    const getSession = vi.fn(async (request: { sessionId: string }) => {
      const target = request.sessionId === 'session-2' ? sessionB : sessionA;
      if (request.sessionId === 'session-1' && holdSessionA) {
        await new Promise<void>((resolve) => {
          releaseSessionA = resolve;
        });
      }
      return { session: target };
    });
    const listSessionEvents = vi.fn(
      async (request: { sessionId: string; afterSeq: bigint; limit: number }) => {
        const events = durable.get(request.sessionId) ?? [];
        const lastSeq = events.at(-1)?.seq ?? 0n;
        return {
          events: events.filter((event) => event.seq > request.afterSeq).slice(0, request.limit),
          lastSeq,
        };
      },
    );
    const subscribeCalls: Array<{ sessionId: string; afterSeq: bigint }> = [];
    const subscribeEvents = vi.fn(
      (
        request: { sessionId: string; afterSeq: bigint },
        options: { signal: AbortSignal },
      ) => {
        subscribeCalls.push({ sessionId: request.sessionId, afterSeq: request.afterSeq });
        const backlog = (durable.get(request.sessionId) ?? []).filter(
          (event) => event.seq > request.afterSeq,
        );
        return (async function* () {
          for (const event of backlog) yield { event };
          await waitForAbort(options.signal);
        })();
      },
    );
    const subscribeLive = vi.fn((_request: unknown, options: { signal: AbortSignal }) =>
      (async function* () {
        await waitForAbort(options.signal);
        yield* [];
      })(),
    );
    const client = daemon.client as unknown as {
      getSession: typeof getSession;
      listSessionEvents: typeof listSessionEvents;
      subscribeEvents: typeof subscribeEvents;
      subscribeLive: typeof subscribeLive;
    };
    client.getSession = getSession;
    client.listSessionEvents = listSessionEvents;
    client.subscribeEvents = subscribeEvents;
    client.subscribeLive = subscribeLive;

    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );

    fireEvent.click(await screen.findByTestId('session-session-1'));
    expect(await screen.findByText('alpha')).toBeTruthy();
    fireEvent.click(screen.getByTestId('session-session-2'));
    expect(await screen.findByText('beta')).toBeTruthy();

    durable.get('session-1')?.push(userLine('session-1', 2, 'alpha-away'));
    const callsBeforeReturn = listSessionEvents.mock.calls.length;
    holdSessionA = true;
    fireEvent.click(screen.getByTestId('session-session-1'));

    await waitFor(() => expect(screen.getByText('alpha')).toBeTruthy());
    expect(screen.queryByTestId('chat-loading')).toBeNull();
    expect(releaseSessionA).not.toBeNull();
    expect(listSessionEvents.mock.calls.length).toBe(callsBeforeReturn);

    await act(async () => {
      releaseSessionA?.();
    });

    expect(await screen.findByText('alpha-away')).toBeTruthy();
    expect(
      listSessionEvents.mock.calls.filter(
        ([request]) =>
          request.sessionId === 'session-1' &&
          request.afterSeq === 0n &&
          request.limit === 500,
      ),
    ).toHaveLength(1);
    expect(
      subscribeCalls.filter((call) => call.sessionId === 'session-1').at(-1)?.afterSeq,
    ).toBe(1n);
  });
});
