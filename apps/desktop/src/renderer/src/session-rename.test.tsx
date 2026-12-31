import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeProject,
  fakeSession,
} from './test-utils.js';

function sessionFixture(overrides: Record<string, unknown>): Session {
  return { ...fakeSession, ...overrides } as unknown as Session;
}

function renderApp(daemon: ReturnType<typeof createFakeDaemon>): void {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
}

async function openMenu(sessionId: string): Promise<HTMLElement> {
  await screen.findByTestId(`session-${sessionId}`);
  fireEvent.click(screen.getByTestId(`session-more-actions-${sessionId}`));
  return screen.findByTestId('session-action-menu');
}

async function openRenameDialog(sessionId: string): Promise<HTMLElement> {
  await openMenu(sessionId);
  fireEvent.click(await screen.findByTestId('session-rename'));
  return screen.findByTestId('session-rename-dialog');
}

function headerTitle(): string {
  return document.querySelector('.session-title-row h2')?.textContent ?? '';
}

describe('[desktop-chat/session-rename-menu] 会话行菜单入口', () => {
  it('菜单提供修改名称，running 与 pending 时不随删除项禁用，对话框预填原始名称', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [
        sessionFixture({
          id: 'running',
          title: '  Running   Session  ',
          status: SessionStatus.RUNNING,
        }),
        sessionFixture({ id: 'pending', status: SessionStatus.PENDING }),
      ],
    });
    renderApp(daemon);

    for (const sessionId of ['running', 'pending']) {
      await openMenu(sessionId);
      const rename = screen.getByTestId('session-rename');
      expect(rename.textContent).toContain('修改名称');
      expect(rename.getAttribute('aria-disabled')).toBeNull();
      expect(screen.getByTestId('session-delete').getAttribute('aria-disabled')).toBe('true');
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByTestId('session-action-menu')).toBeNull());
    }

    const dialog = await openRenameDialog('running');
    const input = within(dialog).getByTestId('session-rename-input') as HTMLInputElement;
    expect(input.value).toBe('  Running   Session  ');
  });
});

describe('[desktop-chat/session-rename-updates] 保存后立即更新', () => {
  it('未选中行与当前会话头部都从响应即时更新', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [
        sessionFixture({ id: 'session-1', title: 'First' }),
        sessionFixture({ id: 'session-2', title: 'Second' }),
      ],
      session: sessionFixture({ id: 'session-2', title: 'Second' }),
    });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('session-session-2'));
    await waitFor(() => expect(screen.getByTestId('session-status')).toBeTruthy());
    expect(headerTitle()).toBe('Second');

    let dialog = await openRenameDialog('session-1');
    let input = within(dialog).getByTestId('session-rename-input');
    fireEvent.change(input, { target: { value: 'Renamed First' } });
    fireEvent.click(within(dialog).getByTestId('session-rename-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('session-session-1').textContent).toContain(
        'Renamed First',
      ),
    );
    expect(daemon.calls.setSessionTitle).toHaveBeenCalledWith({
      sessionId: 'session-1',
      title: 'Renamed First',
    });
    expect(headerTitle()).toBe('Second');
    expect(screen.queryByTestId('session-rename-dialog')).toBeNull();

    dialog = await openRenameDialog('session-2');
    input = within(dialog).getByTestId('session-rename-input');
    fireEvent.change(input, { target: { value: 'Renamed Second' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(headerTitle()).toBe('Renamed Second'));
    expect(screen.getByTestId('session-session-2').textContent).toContain(
      'Renamed Second',
    );
  });
});

describe('[desktop-chat/session-rename-empty] 空名称禁用保存', () => {
  it('空或纯空白输入不能提交', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [sessionFixture({ id: 'session-1', title: 'First' })],
    });
    renderApp(daemon);

    const dialog = await openRenameDialog('session-1');
    const input = within(dialog).getByTestId('session-rename-input');
    const confirm = within(dialog).getByTestId('session-rename-confirm');

    fireEvent.change(input, { target: { value: '' } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirm);
    fireEvent.change(input, { target: { value: '   ' } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(daemon.calls.setSessionTitle).not.toHaveBeenCalled();
    expect(screen.getByTestId('session-rename-dialog')).toBeTruthy();
  });
});

describe('[desktop-chat/session-rename-error] 失败保留对话框', () => {
  it('显示错误、保留输入与列表名称', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [sessionFixture({ id: 'session-1', title: 'First' })],
    });
    (
      daemon.calls.setSessionTitle as unknown as {
        mockRejectedValueOnce(error: unknown): void;
      }
    ).mockRejectedValueOnce(new Error('session title must not be empty'));
    renderApp(daemon);

    const dialog = await openRenameDialog('session-1');
    const input = within(dialog).getByTestId('session-rename-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'New Name' } });
    fireEvent.click(within(dialog).getByTestId('session-rename-confirm'));

    expect((await screen.findByTestId('session-rename-error')).textContent).toBe(
      '操作失败，请重试',
    );
    fireEvent.click(screen.getByTestId('session-rename-error-details'));
    expect(screen.getByTestId('session-rename-error-detail').textContent).toContain(
      'must not be empty',
    );
    expect(screen.getByTestId('session-rename-dialog')).toBeTruthy();
    expect(input.value).toBe('New Name');
    expect(screen.getByTestId('session-session-1').textContent).toContain('First');
  });
});
