import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BranchInfo } from '@agentgo/proto/daemon';
import type { Project, Session } from '@agentgo/client/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeProject,
  fakeSession,
} from './test-utils.js';

const thirdProject = {
  ...fakeProject,
  id: 'project-3',
  name: 'Third',
  path: '/tmp/third',
  currentBranch: 'release',
  isGit: true,
} as unknown as Project;

const secondProject = {
  ...fakeProject,
  id: 'project-2',
  name: 'Second',
  path: '/tmp/second',
  currentBranch: 'dev',
  isGit: true,
} as unknown as Project;

const nonGitProject = {
  ...fakeProject,
  id: 'project-plain',
  name: 'Plain',
  path: '/tmp/plain',
  currentBranch: '',
  branchCount: 0,
  worktreeCount: 0,
  isGit: false,
  available: true,
  unavailableReason: '',
} as unknown as Project;

const unavailableProject = {
  ...fakeProject,
  id: 'project-missing',
  name: 'Missing',
  path: '/tmp/missing',
  currentBranch: '',
  branchCount: 0,
  worktreeCount: 0,
  isGit: false,
  available: false,
  unavailableReason: 'not_found',
} as unknown as Project;

const branch = (name: string, current: boolean): BranchInfo =>
  ({ name, current }) as unknown as BranchInfo;
const secondBranches: BranchInfo[] = [branch('dev', true)];

function renderApp(daemon: ReturnType<typeof createFakeDaemon>): void {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
}

async function openNewChatDialog(): Promise<HTMLElement> {
  const button = await screen.findByTestId('new-session');
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  return screen.findByTestId('project-session-dialog');
}

function projectSelect(dialog: HTMLElement): HTMLSelectElement {
  return within(dialog).getByTestId('project-session-project') as HTMLSelectElement;
}

function baseBranchSelect(dialog: HTMLElement): HTMLSelectElement {
  return within(dialog).getByTestId('project-base-branch') as HTMLSelectElement;
}

describe('[desktop-chat/create-session] 发起会话创建会话', () => {
  it('默认选中项目，关闭开关后创建项目会话并进入会话页', async () => {
    const daemon = createFakeDaemon();
    renderApp(daemon);
    const dialog = await openNewChatDialog();

    expect(projectSelect(dialog).value).toBe('project-1');
    expect([...projectSelect(dialog).options].map((option) => option.value)).toEqual([
      'project-1',
    ]);

    fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));
    fireEvent.click(within(dialog).getByTestId('create-project-session'));

    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'project-1',
          baseBranch: '',
          newBranch: '',
          worktreeName: '',
          agentId: 'fake-agent',
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId('project-session-dialog')).toBeNull());
    expect(await screen.findByTestId('sessions-page')).toBeTruthy();
    expect(await screen.findByTestId('session-session-1')).toBeTruthy();
  });
});

describe('[projects-workspaces/new-session-project-recency-select] 项目选择器按最近选择排序', () => {
  it('选择项目立即记录并重排，取消后仍保留，默认项目不变', async () => {
    const selectedFirst = { ...thirdProject, lastSelectedAt: 400n } as unknown as Project;
    const selectedSecond = { ...secondProject, lastSelectedAt: 300n } as unknown as Project;
    const daemon = createFakeDaemon({
      projects: [fakeProject, selectedSecond, selectedFirst],
      branchesByProject: {
        'project-2': secondBranches,
        'project-3': [branch('release', true)],
      },
    });
    renderApp(daemon);
    let dialog = await openNewChatDialog();

    expect(projectSelect(dialog).value).toBe('project-1');
    expect([...projectSelect(dialog).options].map((option) => option.value)).toEqual([
      'project-3',
      'project-2',
      'project-1',
    ]);

    fireEvent.change(projectSelect(dialog), { target: { value: 'project-2' } });
    await waitFor(() => expect(baseBranchSelect(dialog).value).toBe('dev'));
    expect(daemon.client.recordProjectSelection).toHaveBeenCalledWith({ projectId: 'project-2' });
    expect([...projectSelect(dialog).options].map((option) => option.value)).toEqual([
      'project-2',
      'project-3',
      'project-1',
    ]);

    fireEvent.click(within(dialog).getByTestId('close-project-session'));
    await waitFor(() => expect(screen.queryByTestId('project-session-dialog')).toBeNull());
    dialog = await openNewChatDialog();
    expect(projectSelect(dialog).value).toBe('project-1');
    expect([...projectSelect(dialog).options].map((option) => option.value)).toEqual([
      'project-2',
      'project-3',
      'project-1',
    ]);
  });

  it('[projects-workspaces/new-session-project-recency-failure] 记录失败不阻碍切换与创建', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject, secondProject],
      branchesByProject: { 'project-2': secondBranches },
    });
    const record = daemon.client.recordProjectSelection as unknown as {
      mockRejectedValue(error: Error): void;
    };
    record.mockRejectedValue(new Error('record failed'));
    renderApp(daemon);
    const dialog = await openNewChatDialog();

    fireEvent.change(projectSelect(dialog), { target: { value: 'project-2' } });
    await waitFor(() => expect(baseBranchSelect(dialog).value).toBe('dev'));
    expect(screen.queryByText(/record failed/)).toBeNull();
    fireEvent.change(within(dialog).getByTestId('project-new-branch'), {
      target: { value: 'feature/next' },
    });
    fireEvent.click(within(dialog).getByTestId('create-project-session'));
    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 'project-2' }),
      ),
    );
  });
});

describe('[desktop-chat/new-chat-no-subtitle] 发起会话无副标题', () => {
  it('只展示标题与字段，不展示副标题', async () => {
    const daemon = createFakeDaemon();
    renderApp(daemon);
    const dialog = await openNewChatDialog();

    expect(within(dialog).queryByTestId('project-session-subtitle')).toBeNull();
    expect(within(dialog).getByTestId('project-session-project')).toBeTruthy();
    expect(within(dialog).getByTestId('project-agent')).toBeTruthy();
  });
});

describe('[desktop-chat/new-chat-project-default] 发起会话默认项目', () => {
  const inbox = { ...nonGitProject, id: '42', name: '文件处理', path: '/Users/test/AgentGo/Inbox' };

  it('仅有文件处理项目时仍可发起新会话', async () => {
    renderApp(createFakeDaemon({ projects: [inbox] }));
    const dialog = await openNewChatDialog();
    expect(projectSelect(dialog).value).toBe(inbox.id);
    expect(within(dialog).queryByTestId('project-sync-worktree')).toBeNull();
  });

  it('处理分享文件后，普通新会话仍默认选择普通项目，也可手动选择文件处理', async () => {
    const session = { ...fakeSession, projectId: inbox.id };
    const daemon = createFakeDaemon({ projects: [inbox, fakeProject], sessions: [session], session });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('session-session-1'));
    await waitFor(() => expect(daemon.client.getSession).toHaveBeenCalled());

    const dialog = await openNewChatDialog();
    expect(projectSelect(dialog).value).toBe(fakeProject.id);
    fireEvent.change(projectSelect(dialog), { target: { value: inbox.id } });
    expect(projectSelect(dialog).value).toBe(inbox.id);
    expect(daemon.client.recordProjectSelection).not.toHaveBeenCalled();
  });

  it('优先选中当前会话所属项目', async () => {
    const session = {
      ...fakeSession,
      projectId: 'project-2',
    } as unknown as Session;
    const daemon = createFakeDaemon({
      projects: [fakeProject, secondProject],
      sessions: [session],
      session,
      branchesByProject: { 'project-2': secondBranches },
    });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('session-session-1'));
    await waitFor(() => expect(daemon.client.getSession).toHaveBeenCalled());

    const dialog = await openNewChatDialog();
    expect(projectSelect(dialog).value).toBe('project-2');
    expect(baseBranchSelect(dialog).value).toBe('dev');
  });
});

describe('[projects-workspaces/desktop-project-session-project-switch] 发起会话切换项目', () => {
  it('重新加载分支并清空已输入的新分支', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject, secondProject],
      branchesByProject: { 'project-2': secondBranches },
    });
    renderApp(daemon);
    const dialog = await openNewChatDialog();
    fireEvent.change(within(dialog).getByTestId('project-new-branch'), {
      target: { value: 'feature/old' },
    });

    fireEvent.change(projectSelect(dialog), { target: { value: 'project-2' } });

    await waitFor(() => expect(baseBranchSelect(dialog).value).toBe('dev'));
    expect(
      (within(dialog).getByTestId('project-new-branch') as HTMLInputElement).value,
    ).toBe('');
    expect([...baseBranchSelect(dialog).options].map((option) => option.value)).toEqual([
      'dev',
    ]);
  });

  it('丢弃过期项目的分支响应', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject, secondProject],
      branchesByProject: { 'project-2': secondBranches },
    });
    const listBranches = daemon.client.listBranches as unknown as {
      mockImplementation(
        fn: (request: { projectId: string }) => Promise<{ branches: BranchInfo[] }>,
      ): void;
    };
    let resolveSecond: ((value: { branches: BranchInfo[] }) => void) | undefined;
    listBranches.mockImplementation((request) => {
      if (request.projectId === 'project-2') {
        return new Promise((resolve) => {
          resolveSecond = resolve;
        });
      }
      return Promise.resolve({ branches: [branch('main', true)] });
    });
    renderApp(daemon);
    const dialog = await openNewChatDialog();
    expect(baseBranchSelect(dialog).value).toBe('main');

    fireEvent.change(projectSelect(dialog), { target: { value: 'project-2' } });
    await waitFor(() => expect(resolveSecond).toBeDefined());
    fireEvent.change(projectSelect(dialog), { target: { value: 'project-1' } });
    await waitFor(() => expect(baseBranchSelect(dialog).value).toBe('main'));

    resolveSecond?.({ branches: [branch('dev', true)] });
    await waitFor(() => expect(baseBranchSelect(dialog).value).toBe('main'));
    expect([...baseBranchSelect(dialog).options].map((option) => option.value)).not.toContain(
      'dev',
    );
  });
});

describe('[projects-workspaces/desktop-project-session-branch-refresh-failure] 发起会话刷新失败', () => {
  it('保留弹窗与错误提示，关闭开关后仍可提交', async () => {
    const daemon = createFakeDaemon();
    (
      daemon.client.listBranches as unknown as {
        mockRejectedValueOnce(error: unknown): void;
      }
    ).mockRejectedValueOnce(new Error('git unavailable'));
    renderApp(daemon);
    const dialog = await openNewChatDialog();

    expect((await within(dialog).findByTestId('project-session-error')).textContent).toBe(
      '操作失败，请重试',
    );
    fireEvent.click(within(dialog).getByTestId('project-session-error-details'));
    expect(within(dialog).getByTestId('project-session-error-detail').textContent).toContain(
      'git unavailable',
    );
    fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));
    fireEvent.click(within(dialog).getByTestId('create-project-session'));

    await waitFor(() => expect(daemon.client.createProjectSession).toHaveBeenCalled());
  });
});

describe('[desktop-chat/new-chat-no-projects] 无项目时发起会话不可用', () => {
  it('禁用两个发起会话入口并提示先添加项目', async () => {
    const daemon = createFakeDaemon({ projects: [] });
    renderApp(daemon);

    const newSession = await screen.findByTestId('new-session');
    const emptyCreate = await screen.findByTestId('empty-create-session');
    await waitFor(() => expect((newSession as HTMLButtonElement).disabled).toBe(true));
    expect((emptyCreate as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByRole('button', { name: '发起会话' })).toHaveLength(2);
    expect(screen.getAllByText('请先在项目页添加项目，再发起会话。').length).toBeGreaterThan(0);
  });
});

describe('[desktop-chat/create-entry-tooltip] 创建入口悬停提示', () => {
  it('无项目时两个入口悬停提示先添加项目', async () => {
    const daemon = createFakeDaemon({ projects: [] });
    renderApp(daemon);

    const newSession = await screen.findByTestId('new-session');
    const emptyCreate = await screen.findByTestId('empty-create-session');
    await waitFor(() => expect((newSession as HTMLButtonElement).disabled).toBe(true));
    expect((emptyCreate as HTMLButtonElement).disabled).toBe(true);

    for (const button of [newSession, emptyCreate]) {
      expect(button.getAttribute('title')).toBeNull();
      expect(button.closest('[title]')?.getAttribute('title')).toBe(
        '请先在项目页添加项目',
      );
    }
  });

  it('有项目时两个入口悬停提示为发起会话', async () => {
    const daemon = createFakeDaemon();
    renderApp(daemon);

    const newSession = await screen.findByTestId('new-session');
    const emptyCreate = await screen.findByTestId('empty-create-session');
    await waitFor(() => expect((newSession as HTMLButtonElement).disabled).toBe(false));
    expect((emptyCreate as HTMLButtonElement).disabled).toBe(false);

    for (const button of [newSession, emptyCreate]) {
      expect(button.getAttribute('title')).toBeNull();
      expect(button.closest('[title]')?.getAttribute('title')).toBe('发起会话');
    }
  });
});

describe('[desktop-chat/empty-detail-no-create-entry] 详情空态不提供创建入口', () => {
  it('会话列表为空时仅列表空态提供发起会话入口', async () => {
    const daemon = createFakeDaemon({ projects: [fakeProject], sessions: [] });
    renderApp(daemon);

    const createButtons = await screen.findAllByRole('button', { name: '发起会话' });
    expect(createButtons).toHaveLength(2);
    expect(screen.getByTestId('new-session')).toBeTruthy();
    expect(screen.getByTestId('empty-create-session')).toBeTruthy();
    const detail = screen.getByTestId('sessions-page');
    expect(within(detail).queryByRole('button', { name: /发起会话/ })).toBeNull();
    expect(detail.textContent).toContain('暂无会话');
  });

  it('有会话但未选中时详情空态也不显示发起会话按钮', async () => {
    const daemon = createFakeDaemon({
      projects: [fakeProject],
      sessions: [fakeSession],
    });
    renderApp(daemon);
    await screen.findByTestId('session-session-1');

    const detail = screen.getByTestId('sessions-page');
    expect(detail.textContent).toContain('暂无会话');
    expect(within(detail).queryByRole('button', { name: /发起会话/ })).toBeNull();
    expect(screen.queryByTestId('empty-create-session')).toBeNull();
    expect(screen.getByTestId('new-session')).toBeTruthy();
  });
});

describe('[projects-workspaces/create-session-non-git] 发起会话非 Git 项目', () => {
  it('隐藏分支控件并直接在项目目录创建会话', async () => {
    const daemon = createFakeDaemon({ projects: [nonGitProject] });
    renderApp(daemon);
    const dialog = await openNewChatDialog();

    expect(projectSelect(dialog).value).toBe('project-plain');
    expect(within(dialog).queryByTestId('project-base-branch')).toBeNull();
    expect(within(dialog).queryByTestId('project-sync-worktree')).toBeNull();
    expect(within(dialog).queryByTestId('project-new-branch')).toBeNull();
    expect(within(dialog).queryByTestId('session-non-git-hint')).toBeNull();
    expect(daemon.client.listBranches).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByTestId('create-project-session'));
    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'project-plain',
          baseBranch: '',
          newBranch: '',
          worktreeName: '',
          agentId: 'fake-agent',
        }),
      ),
    );
  });
});

describe('[desktop-chat/new-chat-unavailable-project] 发起会话不可用项目', () => {
  it('标明不可用并禁止提交，切换到可用项目后恢复', async () => {
    const daemon = createFakeDaemon({
      projects: [unavailableProject, fakeProject],
    });
    renderApp(daemon);
    const dialog = await openNewChatDialog();

    expect(projectSelect(dialog).value).toBe('project-missing');
    expect(
      [...projectSelect(dialog).options].find((option) => option.value === 'project-missing')
        ?.textContent,
    ).toContain('路径不存在');
    expect(within(dialog).getByTestId('session-unavailable-hint').textContent).toContain(
      '路径不存在',
    );
    expect(within(dialog).queryByTestId('project-base-branch')).toBeNull();
    expect(within(dialog).queryByTestId('project-sync-worktree')).toBeNull();
    const create = within(dialog).getByTestId('create-project-session') as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(daemon.client.listBranches).not.toHaveBeenCalled();

    fireEvent.change(projectSelect(dialog), { target: { value: 'project-1' } });
    await waitFor(() => expect(baseBranchSelect(dialog).value).toBe('main'));
    expect(within(dialog).queryByTestId('session-unavailable-hint')).toBeNull();
    fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);

    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'project-1',
          baseBranch: '',
          newBranch: '',
          worktreeName: '',
          agentId: 'fake-agent',
        }),
      ),
    );
  });
});
