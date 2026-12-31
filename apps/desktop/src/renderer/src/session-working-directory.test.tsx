import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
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

const originalAgentgo = window.agentgo;
const openDirectory = vi.fn();

beforeAll(() => {
  window.agentgo = {
    ...(originalAgentgo ?? {}),
    openDirectory,
  } as unknown as typeof window.agentgo;
});

afterAll(() => {
  window.agentgo = originalAgentgo;
});

describe('[desktop-chat/session-open-working-directory] 菜单打开工作目录', () => {
  it('菜单依次提供三项，选择后以会话工作区路径打开目录', async () => {
    openDirectory.mockReset();
    openDirectory.mockResolvedValue({ opened: true, path: '/Users/a/workspace' });
    const daemon = createFakeDaemon({
      sessions: [
        sessionFixture({
          id: 'session-1',
          title: 'One',
          projectPath: '/Users/a/workspace',
        }),
      ],
    });
    renderApp(daemon);

    const menu = await openMenu('session-1');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['修改名称', '打开工作目录', '删除会话']);

    fireEvent.click(within(menu).getByTestId('session-open-working-directory'));
    expect(openDirectory).toHaveBeenCalledWith('/Users/a/workspace');
    await waitFor(() => expect(screen.queryByTestId('session-action-menu')).toBeNull());
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('running 与 pending 会话仍可打开工作目录', async () => {
    openDirectory.mockReset();
    openDirectory.mockResolvedValue({ opened: true, path: '/Users/a/workspace' });
    const daemon = createFakeDaemon({
      sessions: [
        sessionFixture({
          id: 'running',
          status: SessionStatus.RUNNING,
          projectPath: '/Users/a/running',
        }),
        sessionFixture({
          id: 'pending',
          status: SessionStatus.PENDING,
          projectPath: '/Users/a/pending',
        }),
      ],
    });
    renderApp(daemon);

    const targets: [string, string][] = [
      ['running', '/Users/a/running'],
      ['pending', '/Users/a/pending'],
    ];
    for (const [sessionId, directory] of targets) {
      const menu = await openMenu(sessionId);
      const item = within(menu).getByTestId('session-open-working-directory');
      expect(item.getAttribute('aria-disabled')).toBeNull();
      fireEvent.click(item);
      expect(openDirectory).toHaveBeenLastCalledWith(directory);
      await waitFor(() => expect(screen.queryByTestId('session-action-menu')).toBeNull());
    }
  });
});

describe('[desktop-chat/session-open-working-directory-error] 打开失败提示', () => {
  it('工作区路径为空时不调用系统打开并提示失败', async () => {
    openDirectory.mockReset();
    const daemon = createFakeDaemon({
      sessions: [sessionFixture({ id: 'session-1', projectPath: '' })],
    });
    renderApp(daemon);

    const menu = await openMenu('session-1');
    fireEvent.click(within(menu).getByTestId('session-open-working-directory'));
    const toast = await screen.findByTestId('toast');
    expect(toast.textContent).toContain('打开工作目录失败');
    expect(openDirectory).not.toHaveBeenCalled();
  });

  it('目录不存在或系统打开失败时提示失败', async () => {
    openDirectory.mockReset();
    openDirectory.mockResolvedValue({ opened: false, path: '/Users/a/missing' });
    const daemon = createFakeDaemon({
      sessions: [sessionFixture({ id: 'session-1', projectPath: '/Users/a/missing' })],
    });
    renderApp(daemon);

    const menu = await openMenu('session-1');
    fireEvent.click(within(menu).getByTestId('session-open-working-directory'));
    await waitFor(() =>
      expect(screen.getByTestId('toast').textContent).toContain('打开工作目录失败'),
    );
  });

  it('系统打开调用异常时提示失败', async () => {
    openDirectory.mockReset();
    openDirectory.mockRejectedValue(new Error('ipc failed'));
    const daemon = createFakeDaemon({
      sessions: [sessionFixture({ id: 'session-1', projectPath: '/Users/a/error' })],
    });
    renderApp(daemon);

    const menu = await openMenu('session-1');
    fireEvent.click(within(menu).getByTestId('session-open-working-directory'));
    await waitFor(() =>
      expect(screen.getByTestId('toast').textContent).toContain('打开工作目录失败'),
    );
  });
});
