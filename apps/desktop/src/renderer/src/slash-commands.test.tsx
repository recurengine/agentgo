import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CommandListState, type AgentCommandInfo, type AgentInfo } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createSessionViaNewChat,
  desktopSettings,
  daemonEvent,
  fakeAgent,
  fakeSession,
  type FakeDaemon,
} from './test-utils.js';

const commands = [
  {
    name: 'review',
    description: 'Review changes',
    argumentHint: '<path>',
    aliases: [],
    builtin: false,
    source: 'fake',
  },
  {
    name: 'test',
    description: 'Run tests',
    argumentHint: '',
    aliases: [],
    builtin: false,
    source: 'fake',
  },
] as unknown as AgentCommandInfo[];

async function renderSession(daemon: FakeDaemon): Promise<void> {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
  await createSessionViaNewChat();
  await waitFor(() => expect(daemon.client.getSession).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
}

function input(): HTMLTextAreaElement {
  return screen.getByTestId('chat-input') as HTMLTextAreaElement;
}

function type(value: string): void {
  fireEvent.change(input(), { target: { value } });
}

describe('[desktop-chat/slash-trigger] 命令菜单触发与过滤', () => {
  it('opens on a leading slash, filters, and inserts with Enter without sending', async () => {
    const daemon = createFakeDaemon({ commands });
    await renderSession(daemon);

    type('/');
    await screen.findByTestId('command-menu');
    await screen.findByTestId('command-item-review');

    type('/rev');
    expect(screen.queryByTestId('command-item-test')).toBeNull();
    fireEvent.keyDown(input(), { key: 'Enter' });

    expect(input().value).toBe('/review ');
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
  });

  it('closes once arguments are typed and for ordinary slash paths', async () => {
    const daemon = createFakeDaemon({ commands });
    await renderSession(daemon);

    type('/');
    await screen.findByTestId('command-item-review');
    type('/review src');
    expect(screen.queryByTestId('command-menu')).toBeNull();

    type('/usr/bin is missing');
    expect(screen.queryByTestId('command-menu')).toBeNull();
  });

  it('supports arrow navigation, Escape and mouse selection', async () => {
    const daemon = createFakeDaemon({ commands });
    await renderSession(daemon);

    type('/');
    await screen.findByTestId('command-item-test');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input().value).toBe('/test');

    type('/re');
    await screen.findByTestId('command-menu');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByTestId('command-menu')).toBeNull();
    expect(input().value).toBe('/re');

    type('/');
    await screen.findByTestId('command-item-test');
    fireEvent.click(screen.getByTestId('command-item-test'));
    expect(input().value).toBe('/test');
  });

  it('does not intercept Enter while the IME is composing', async () => {
    const daemon = createFakeDaemon({ commands });
    await renderSession(daemon);

    type('/rev');
    await screen.findByTestId('command-item-review');
    fireEvent.compositionStart(input());
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input().value).toBe('/rev');
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input());
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input().value).toBe('/review ');
  });
});

describe('[desktop-chat/slash-states] 命令菜单状态', () => {
  it('shows the unsupported state without blocking normal input', async () => {
    const daemon = createFakeDaemon();
    await renderSession(daemon);
    type('/');
    expect(await screen.findByText('该 Agent 不支持斜杠命令')).toBeTruthy();
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
  });

  it('shows the empty state for an explicitly empty catalog', async () => {
    const daemon = createFakeDaemon({ commands: [] });
    await renderSession(daemon);
    type('/');
    expect(await screen.findByText('当前 Agent 未提供斜杠命令')).toBeTruthy();
  });

  it('shows errors with a retry action', async () => {
    const daemon = createFakeDaemon({
      commands: [],
      commandState: CommandListState.ERROR,
      commandCode: 'probe_failed',
      commandDetail: 'boom',
    });
    await renderSession(daemon);
    type('/');
    expect(await screen.findByText('命令列表获取失败')).toBeTruthy();
    expect(screen.getByText('boom')).toBeTruthy();
    fireEvent.click(screen.getByTestId('command-retry'));
    await waitFor(() => expect(daemon.calls.listSessionCommands).toHaveBeenCalledTimes(2));
  });

  it('[desktop-chat/slash-reason-codes] shows the gateway reason', async () => {
    const daemon = createFakeDaemon({
      commandState: CommandListState.UNAVAILABLE,
      commandCode: 'probe_requires_turn',
    });
    await renderSession(daemon);
    type('/');
    expect(await screen.findByText('发送一条普通消息后可用')).toBeTruthy();
    expect(screen.queryByTestId('command-retry')).toBeNull();
  });

  it('[desktop-chat/slash-reason-codes] shows the login reason', async () => {
    const daemon = createFakeDaemon({
      commandState: CommandListState.ERROR,
      commandCode: 'unauthenticated',
      commandDetail: 'login required',
    });
    await renderSession(daemon);
    type('/');
    expect(await screen.findByText('请先登录该 Agent')).toBeTruthy();
    expect(screen.getByTestId('command-retry')).toBeTruthy();
  });

  it('[desktop-chat/slash-reason-codes] offers retry for recoverable unavailable reasons', async () => {
    const daemon = createFakeDaemon({
      commandState: CommandListState.UNAVAILABLE,
      commandCode: 'commands_not_announced',
    });
    await renderSession(daemon);
    type('/');
    expect(await screen.findByText('该 Agent 尚未上报命令')).toBeTruthy();
    expect(screen.getByTestId('command-retry')).toBeTruthy();
  });
});

describe('[desktop-chat/slash-refresh-after-turn] turn 结束后刷新', () => {
  it('invalidates the catalog and refetches on the next open', async () => {
    const daemon = createFakeDaemon({ commands });
    await renderSession(daemon);
    type('/');
    await screen.findByTestId('command-item-review');
    expect(daemon.calls.listSessionCommands).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input(), { key: 'Escape' });
    type('');

    await act(async () => {
      daemon.queue.push(daemonEvent('session.status.changed', { status: 'running' }));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));
    await act(async () => {
      daemon.queue.push(daemonEvent('session.status.changed', { status: 'completed' }));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('completed'));
    // Lazy invalidation: no background probe while the menu is closed.
    expect(daemon.calls.listSessionCommands).toHaveBeenCalledTimes(1);

    type('/');
    await screen.findByTestId('command-item-review');
    await waitFor(() =>
      expect(daemon.calls.listSessionCommands).toHaveBeenCalledTimes(2),
    );
  });
});

describe('[desktop-chat/mode-shortcut-menu] 菜单打开时 Shift+Tab 优先切模式', () => {
  it('切换模式但保持菜单与输入，不插入命令', async () => {
    const daemon = createFakeDaemon({ commands });
    await renderSession(daemon);

    type('/');
    await screen.findByTestId('command-item-review');

    expect(fireEvent.keyDown(input(), { key: 'Tab', shiftKey: true })).toBe(false);
    await waitFor(() =>
      expect(daemon.calls.setSessionMode).toHaveBeenCalledWith({
        sessionId: 'session-1',
        mode: 'plan',
      }),
    );
    expect(input().value).toBe('/');
    expect(screen.getByTestId('command-menu')).toBeTruthy();

    fireEvent.keyDown(input(), { key: 'Tab' });
    expect(input().value).toBe('/review ');
  });

  it('无模式 Agent 时 Shift+Tab 不插入命令', async () => {
    const noModes = {
      ...fakeAgent,
      id: 'no-modes',
      name: 'No Modes',
      modes: [],
    } as unknown as AgentInfo;
    const daemon = createFakeDaemon({
      commands,
      agents: [noModes],
      session: {
        ...fakeSession,
        agentId: 'no-modes',
        desiredMode: '',
      } as unknown as Session,
    });
    await renderSession(daemon);

    type('/');
    await screen.findByTestId('command-item-review');
    expect(fireEvent.keyDown(input(), { key: 'Tab', shiftKey: true })).toBe(true);
    expect(input().value).toBe('/');
    expect(daemon.calls.setSessionMode).not.toHaveBeenCalled();
    expect(screen.getByTestId('command-menu')).toBeTruthy();
  });
});

describe('[desktop-chat/slash-running] 运行中阻止发送命令', () => {
  it('keeps the input and shows a notice instead of sending', async () => {
    const daemon = createFakeDaemon({
      commands,
      agents: [{ ...fakeAgent, steering: true } as unknown as AgentInfo],
    });
    await renderSession(daemon);
    await act(async () => {
      daemon.queue.push(daemonEvent('turn.started', { turnId: 't1' }));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('session-status').textContent).toBe('running'));
    expect(screen.queryByTestId('send')).toBeNull();
    expect(screen.getByTestId('interrupt')).toBeTruthy();

    type('/review');
    await screen.findByTestId('command-item-review');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(input().value).toBe('/review ');

    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(daemon.calls.startTurn).not.toHaveBeenCalled();
    expect(daemon.calls.steerTurn).not.toHaveBeenCalled();
    expect(input().value).toBe('/review ');
    expect(await screen.findByText('本轮结束后才能发送命令')).toBeTruthy();
  });
});
