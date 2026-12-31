import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Project, Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeProject,
  fakeSession,
} from './test-utils.js';

const secondProject = {
  ...fakeProject,
  id: 'project-2',
  name: 'Second',
  path: '/tmp/second',
  currentBranch: 'dev',
} as unknown as Project;

function sessionFixture(id: string, projectId: string): Session {
  return { ...fakeSession, id, projectId } as unknown as Session;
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

async function openDeleteDialog(projectId = 'project-1'): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId('nav-projects'));
  await screen.findByTestId(`project-${projectId}`);
  fireEvent.click(screen.getByTestId(`project-more-actions-${projectId}`));
  await screen.findByTestId('project-action-menu');
  fireEvent.click(screen.getByTestId('project-remove'));
  return screen.findByTestId('project-delete-dialog');
}

describe('[projects-workspaces/desktop-project-delete-menu] 移除项目入口', () => {
  it('打开菜单并进入确认弹窗，未确认前不删除', async () => {
    const daemon = createFakeDaemon({ projects: [fakeProject] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    await screen.findByTestId('project-project-1');

    fireEvent.click(screen.getByTestId('project-more-actions-project-1'));
    expect(await screen.findByTestId('project-action-menu')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('project-action-menu')).toBeNull());

    fireEvent.click(screen.getByTestId('project-more-actions-project-1'));
    fireEvent.click(await screen.findByTestId('project-remove'));
    expect(await screen.findByTestId('project-delete-dialog')).toBeTruthy();
    expect(daemon.client.deleteProject).not.toHaveBeenCalled();
  });
});

describe('[projects-workspaces/desktop-project-delete-options] 两个删除开关', () => {
  it('默认关闭，取消不删除；仅移除登记时保留目录与历史并解除会话关联', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [sessionFixture('session-1', 'project-1')],
    });
    renderApp(daemon);
    const dialog = await openDeleteDialog();
    const directory = within(dialog).getByTestId(
      'project-delete-directory',
    ) as HTMLInputElement;
    const resources = within(dialog).getByTestId(
      'project-delete-resources',
    ) as HTMLInputElement;
    expect(directory.checked).toBe(false);
    expect(resources.checked).toBe(false);
    expect(within(dialog).queryByTestId('project-delete-warning')).toBeNull();

    fireEvent.click(within(dialog).getByTestId('cancel-project-delete'));
    await waitFor(() => expect(screen.queryByTestId('project-delete-dialog')).toBeNull());
    expect(daemon.client.deleteProject).not.toHaveBeenCalled();

    const reopened = await openDeleteDialog();
    fireEvent.click(within(reopened).getByTestId('confirm-project-delete'));
    await waitFor(() =>
      expect(daemon.client.deleteProject).toHaveBeenCalledWith({
        projectId: 'project-1',
        deleteDirectory: false,
        deleteResources: false,
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('project-delete-dialog')).toBeNull());
    const toast = await screen.findByTestId('toast');
    expect(toast.textContent).toContain('已移除项目 Demo');
    expect(screen.queryByTestId('feature-notice')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-sessions'));
    expect(await screen.findByTestId('session-session-1')).toBeTruthy();
  });

  it('[desktop-shell/toast-feedback] 删除成功提示包含警告数', async () => {
    const daemon = createFakeDaemon({ projects: [fakeProject] });
    (
      daemon.client.deleteProject as unknown as {
        mockResolvedValueOnce(value: unknown): void;
      }
    ).mockResolvedValueOnce({
      projectId: 'project-1',
      unlinkedSessionCount: 0,
      deletedSessionCount: 0,
      localDirectoryRemoved: false,
      worktreesRemoved: false,
      warnings: ['w1', 'w2'],
    });
    renderApp(daemon);
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByTestId('confirm-project-delete'));

    const toast = await screen.findByTestId('toast');
    expect(toast.textContent).toContain('已移除项目 Demo');
    expect(toast.textContent).toContain('（2 条警告）');
  });

  it('只删除本地目录时提交 deleteDirectory', async () => {
    const daemon = createFakeDaemon({ projects: [fakeProject] });
    renderApp(daemon);
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByTestId('project-delete-directory'));
    expect(
      (within(dialog).getByTestId('confirm-project-delete') as HTMLButtonElement).textContent,
    ).toContain('删除目录并移除');
    fireEvent.click(within(dialog).getByTestId('confirm-project-delete'));
    await waitFor(() =>
      expect(daemon.client.deleteProject).toHaveBeenCalledWith({
        projectId: 'project-1',
        deleteDirectory: true,
        deleteResources: false,
      }),
    );
  });

  it('只删除关联资源时删除项目会话并保留目录', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [sessionFixture('session-1', 'project-1')],
    });
    renderApp(daemon);
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByTestId('project-delete-resources'));
    fireEvent.click(within(dialog).getByTestId('confirm-project-delete'));
    await waitFor(() =>
      expect(daemon.client.deleteProject).toHaveBeenCalledWith({
        projectId: 'project-1',
        deleteDirectory: false,
        deleteResources: true,
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('project-delete-dialog')).toBeNull());
    fireEvent.click(screen.getByTestId('nav-sessions'));
    await screen.findByTestId('sessions-page');
    await waitFor(() => expect(screen.queryByTestId('session-session-1')).toBeNull());
  });

  it('两个开关都打开时展示不可恢复提示', async () => {
    const daemon = createFakeDaemon({ projects: [fakeProject] });
    renderApp(daemon);
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByTestId('project-delete-directory'));
    fireEvent.click(within(dialog).getByTestId('project-delete-resources'));
    expect(
      (within(dialog).getByTestId('confirm-project-delete') as HTMLButtonElement).textContent,
    ).toBe('删除目录与关联资源');
    fireEvent.click(within(dialog).getByTestId('confirm-project-delete'));
    await waitFor(() =>
      expect(daemon.client.deleteProject).toHaveBeenCalledWith({
        projectId: 'project-1',
        deleteDirectory: true,
        deleteResources: true,
      }),
    );
  });
});

describe('[projects-workspaces/desktop-project-delete-busy] 删除失败', () => {
  it('显示错误并保持弹窗与项目', async () => {
    const daemon = createFakeDaemon({ projects: [fakeProject] });
    (
      daemon.client.deleteProject as unknown as {
        mockRejectedValueOnce(error: unknown): void;
      }
    ).mockRejectedValueOnce(new Error('cannot delete active project sessions'));
    renderApp(daemon);
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByTestId('confirm-project-delete'));

    expect((await screen.findByTestId('project-delete-error')).textContent).toBe(
      '操作失败，请重试',
    );
    fireEvent.click(screen.getByTestId('project-delete-error-details'));
    expect(screen.getByTestId('project-delete-error-detail').textContent).toContain(
      'cannot delete active project sessions',
    );
    expect(screen.getByTestId('project-delete-dialog')).toBeTruthy();
    expect(screen.getByTestId('project-project-1')).toBeTruthy();
  });
});

describe('[projects-workspaces/desktop-project-delete-selection] 删除后的选择', () => {
  it('删除当前项目后选择下一个，删除最后一个显示空态', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject, secondProject],
      sessions: [
        sessionFixture('session-1', 'project-1'),
        sessionFixture('session-2', 'project-2'),
      ],
    });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    await screen.findByTestId('project-header');

    const firstDialog = await openDeleteDialog();
    fireEvent.click(within(firstDialog).getByTestId('confirm-project-delete'));
    await waitFor(() => expect(screen.queryByTestId('project-delete-dialog')).toBeNull());
    await waitFor(() =>
      expect(screen.getByTestId('project-header').textContent).toContain('Second'),
    );
    expect(screen.queryByTestId('project-project-1')).toBeNull();
    expect(screen.queryByTestId('toast-error')).toBeNull();

    const secondDialog = await openDeleteDialog('project-2');
    fireEvent.click(within(secondDialog).getByTestId('confirm-project-delete'));
    await waitFor(() => expect(screen.queryByTestId('project-delete-dialog')).toBeNull());
    expect(await screen.findByTestId('project-empty')).toBeTruthy();
  });
});
