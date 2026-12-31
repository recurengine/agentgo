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

async function openDeleteDialog(sessionId: string): Promise<HTMLElement> {
  await openMenu(sessionId);
  fireEvent.click(await screen.findByTestId('session-delete'));
  return screen.findByTestId('session-delete-dialog');
}

describe('[desktop-chat/session-delete-menu] 行内操作菜单', () => {
  it('打开菜单不选中会话，Escape、外部点击与滚动关闭菜单', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [sessionFixture({ id: 'session-1', title: 'One' })],
    });
    renderApp(daemon);
    await screen.findByTestId('session-session-1');

    const select = screen.getByTestId('session-session-1');
    const more = screen.getByTestId('session-more-actions-session-1');
    expect(select.contains(more)).toBe(false);
    expect(more.closest('.session-select')).toBeNull();
    expect(select.parentElement?.contains(more)).toBe(true);

    await openMenu('session-1');
    expect(screen.getByTestId('session-delete')).toBeTruthy();
    expect(screen.queryByTestId('session-status')).toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('session-action-menu')).toBeNull());

    await openMenu('session-1');
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByTestId('session-action-menu')).toBeNull());

    await openMenu('session-1');
    fireEvent.scroll(window);
    await waitFor(() => expect(screen.queryByTestId('session-action-menu')).toBeNull());
  });
});

describe('[desktop-chat/session-delete-busy] 运行或阻塞会话禁用删除', () => {
  it('运行中与阻塞会话的删除项禁用且不执行删除', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [
        sessionFixture({ id: 'running', status: SessionStatus.RUNNING }),
        sessionFixture({ id: 'blocked', status: SessionStatus.PENDING }),
      ],
    });
    renderApp(daemon);

    for (const sessionId of ['running', 'blocked']) {
      await openMenu(sessionId);
      const item = screen.getByTestId('session-delete');
      expect(item.getAttribute('aria-disabled')).toBe('true');
      expect(item.getAttribute('title')).toContain('请先中断本轮对话');
      fireEvent.click(item);
      expect(screen.queryByTestId('session-delete-dialog')).toBeNull();
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByTestId('session-action-menu')).toBeNull());
    }
    expect(daemon.calls.deleteSession).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/session-delete-confirm] 确认后永久删除', () => {
  it('取消不删除；确认后移除列表项、清除当前选中并提示成功', async () => {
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

    let dialog = await openDeleteDialog('session-1');
    expect(within(dialog).getByTestId('session-delete-warning').textContent).toContain(
      '无法恢复',
    );
    fireEvent.click(within(dialog).getByTestId('cancel-session-delete'));
    await waitFor(() => expect(screen.queryByTestId('session-delete-dialog')).toBeNull());
    expect(daemon.calls.deleteSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('session-session-1')).toBeTruthy();

    dialog = await openDeleteDialog('session-1');
    fireEvent.click(within(dialog).getByTestId('confirm-session-delete'));
    await waitFor(() =>
      expect(daemon.calls.deleteSession).toHaveBeenCalledWith({ sessionId: 'session-1' }),
    );
    await waitFor(() => expect(screen.queryByTestId('session-session-1')).toBeNull());
    expect(screen.getByTestId('session-session-2')).toBeTruthy();
    expect(screen.getByTestId('session-status')).toBeTruthy();
    const toast = await screen.findByTestId('toast');
    expect(toast.textContent).toContain('已删除会话 First');

    dialog = await openDeleteDialog('session-2');
    fireEvent.click(within(dialog).getByTestId('confirm-session-delete'));
    await waitFor(() => expect(screen.queryByTestId('session-session-2')).toBeNull());
    await waitFor(() => expect(screen.queryByTestId('session-status')).toBeNull());
    await waitFor(() =>
      expect(screen.getByTestId('sessions-page').textContent).toContain('暂无会话'),
    );
    expect(
      within(screen.getByTestId('sessions-page')).queryByRole('button', { name: /发起会话/ }),
    ).toBeNull();
  });
});

describe('[desktop-chat/session-delete-error] 删除失败保留状态', () => {
  it('显示错误并保留会话、选择与弹窗', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [sessionFixture({ id: 'session-1', title: 'First' })],
    });
    (
      daemon.calls.deleteSession as unknown as {
        mockRejectedValueOnce(error: unknown): void;
      }
    ).mockRejectedValueOnce(new Error('cannot delete session(s): session-1 (active turn)'));
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('session-session-1'));
    await waitFor(() => expect(screen.getByTestId('session-status')).toBeTruthy());

    const dialog = await openDeleteDialog('session-1');
    fireEvent.click(within(dialog).getByTestId('confirm-session-delete'));

    expect((await screen.findByTestId('session-delete-error')).textContent).toBe(
      '操作失败，请重试',
    );
    fireEvent.click(screen.getByTestId('session-delete-error-details'));
    expect(screen.getByTestId('session-delete-error-detail').textContent).toContain(
      'cannot delete session',
    );
    expect(screen.getByTestId('session-delete-dialog')).toBeTruthy();
    expect(screen.getByTestId('session-session-1')).toBeTruthy();
    expect(screen.getByTestId('session-status')).toBeTruthy();
  });
});
