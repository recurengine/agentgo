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

type HydrationPage = { events: Event[]; lastSeq: bigint };

function session(id: string): Session {
  return {
    ...fakeSession,
    id,
    title: id,
    status: SessionStatus.COMPLETED,
    projectId: 'project-1',
    projectPath: '/tmp/demo',
  } as unknown as Session;
}

function userLine(sessionId: string, text: string): Event {
  const uuid = `${sessionId}-u-1`;
  return {
    seq: 1n,
    sessionId,
    turnId: 'turn-1',
    rowKind: 'line',
    type: 'user',
    uuid,
    provider: 'fake',
    payloadJson: JSON.stringify({
      type: 'user',
      uuid,
      message: { role: 'user', content: text },
    }),
    createdAt: 1n,
  } as unknown as Event;
}

function setupDelayedHydration() {
  const target = session('session-1');
  const daemon = createFakeDaemon({ sessions: [target], session: target });
  const hydration: { release: ((page: HydrationPage) => void) | null } = { release: null };
  const listSessionEvents = vi.fn(
    () =>
      new Promise<HydrationPage>((resolve) => {
        hydration.release = resolve;
      }),
  );
  (
    daemon.client as unknown as { listSessionEvents: typeof listSessionEvents }
  ).listSessionEvents = listSessionEvents;
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
  return { daemon, hydration };
}

describe('[desktop-chat/session-initial-loading] 首次打开会话加载状态', () => {
  it('加载历史期间显示 loading 而不是空态，完成后显示内容', async () => {
    const { hydration } = setupDelayedHydration();
    fireEvent.click(await screen.findByTestId('session-session-1'));

    expect(await screen.findByTestId('chat-loading')).toBeTruthy();
    expect(screen.getByText('加载中…')).toBeTruthy();
    expect(screen.queryByText('发送消息开始对话')).toBeNull();
    expect(screen.getByTestId('chat-scroll').getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      hydration.release?.({ events: [userLine('session-1', 'loaded-alpha')], lastSeq: 1n });
    });

    await waitFor(() => expect(screen.queryByTestId('chat-loading')).toBeNull());
    expect(screen.getByText('loaded-alpha')).toBeTruthy();
    expect(screen.queryByText('发送消息开始对话')).toBeNull();
    expect(screen.getByTestId('chat-scroll').getAttribute('aria-busy')).toBe('false');
  });
});

describe('[desktop-chat/session-initial-loading-empty] 空会话加载完成', () => {
  it('加载完成后移除 loading 并显示空态', async () => {
    const { hydration } = setupDelayedHydration();
    fireEvent.click(await screen.findByTestId('session-session-1'));

    expect(await screen.findByTestId('chat-loading')).toBeTruthy();
    expect(screen.queryByText('发送消息开始对话')).toBeNull();

    await act(async () => {
      hydration.release?.({ events: [], lastSeq: 0n });
    });

    await waitFor(() => expect(screen.queryByTestId('chat-loading')).toBeNull());
    expect(screen.getByText('发送消息开始对话')).toBeTruthy();
    expect(screen.getByTestId('chat-scroll').getAttribute('aria-busy')).toBe('false');
  });
});
