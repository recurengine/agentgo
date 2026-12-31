import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project, Session } from '@agentgo/client/daemon';
import { SessionStatus } from '@agentgo/proto/daemon';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  desktopSettings,
  fakeSession,
} from './test-utils.js';

const project = {
  id: 'p1',
  name: 'Demo',
  path: '/tmp/demo',
  currentBranch: 'main',
  sessionCount: 1,
  branchCount: 2,
  worktreeCount: 1,
  isGit: true,
  available: true,
  unavailableReason: '',
} as unknown as Project;

const nonGitProject = {
  ...project,
  id: 'p2',
  name: 'Plain',
  path: '/tmp/plain',
  currentBranch: '',
  sessionCount: 0,
  branchCount: 0,
  worktreeCount: 0,
  isGit: false,
  available: true,
  unavailableReason: '',
} as unknown as Project;

const unavailableProject = {
  ...project,
  id: 'p3',
  name: 'Missing',
  path: '/tmp/missing',
  currentBranch: '',
  sessionCount: 0,
  branchCount: 0,
  worktreeCount: 0,
  isGit: false,
  available: false,
  unavailableReason: 'not_found',
} as unknown as Project;

function renderApp(daemon: ReturnType<typeof createFakeDaemon>): void {
  render(
    <App
      daemonClient={daemon.client}
      initialSettings={desktopSettings()}
      storage={new MemoryStorage()}
    />,
  );
}

async function openProjectSessionDialog(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId('nav-projects'));
  const header = await screen.findByTestId('project-header');
  fireEvent.click(within(header).getByTestId('open-project-session'));
  return screen.findByTestId('project-session-dialog');
}

describe('[projects-workspaces/desktop-project-page] 项目页', () => {
  it('展示固定头部、分支与 Worktree 标签', async () => {
    const daemon = createFakeDaemon({ projects: [project] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    const header = await screen.findByTestId('project-header');
    expect(header.textContent).toContain('Demo');
    expect(header.textContent).toContain('/tmp/demo');
    expect(header.textContent).toContain('main');

    fireEvent.click(screen.getByTestId('project-tab-refs'));
    expect((await screen.findAllByText(/main/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('project-tab-skills')).toBeNull();
    expect(screen.queryByTestId('project-tab-mcp')).toBeNull();
  });

  it('从列表栏选择目录添加项目', async () => {
    const pickDirectory = vi.fn(async () => '/tmp/new-project');
    vi.stubGlobal('agentgo', {
      getDaemonEndpoint: vi.fn(async () => ({ port: 1, token: 'test' })),
      reportTrayStatus: vi.fn(),
      pickDirectory,
    });
    const daemon = createFakeDaemon();
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    fireEvent.click(await screen.findByTestId('add-project'));
    await waitFor(() =>
      expect(daemon.client.addProject).toHaveBeenCalledWith({ path: '/tmp/new-project' }),
    );
    expect(pickDirectory).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('project-path')).toBeNull();
    expect(await screen.findByTestId('project-header')).toBeTruthy();
  });

  it('取消目录选择时不登记项目，未选择项目时展示「请选择项目」', async () => {
    const pickDirectory = vi.fn(async () => null);
    vi.stubGlobal('agentgo', {
      getDaemonEndpoint: vi.fn(async () => ({ port: 1, token: 'test' })),
      reportTrayStatus: vi.fn(),
      pickDirectory,
    });
    const daemon = createFakeDaemon({ projects: [] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    expect((await screen.findByTestId('project-empty')).textContent).toContain('请选择项目');
    fireEvent.click(screen.getByTestId('add-project'));
    await waitFor(() => expect(pickDirectory).toHaveBeenCalledTimes(1));
    expect(daemon.client.addProject).not.toHaveBeenCalled();
    expect(screen.queryByTestId('project-path')).toBeNull();
  });
});

describe('[file-inbox/desktop-project] 文件处理项目', () => {
  const inbox = {
    ...nonGitProject,
    id: '42',
    name: '文件处理',
    path: '/Users/test/AgentGo/Inbox',
    sessionCount: 1,
  };
  const first = { ...fakeSession, projectId: inbox.id, title: '工作记录' };

  afterEach(() => vi.unstubAllGlobals());

  it('在会话列表接收手机首次分享后自动显示新项目名称', async () => {
    vi.stubGlobal('agentgo', { reportTrayStatus: vi.fn() });
    const daemon = createFakeDaemon({ projects: [] });
    renderApp(daemon);
    await waitFor(() => expect(daemon.client.listProjects).toHaveBeenCalled());

    vi.mocked(daemon.client.listProjects, { partial: true }).mockResolvedValue({ projects: [inbox] });
    vi.mocked(daemon.client.listSessions, { partial: true }).mockResolvedValue({ sessions: [first] });
    fireEvent.focus(window);
    await waitFor(() =>
      expect(screen.getByTestId('session-session-1').textContent).toContain('文件处理'),
    );
  });

  it('项目支持浏览、刷新和新建独立会话，隐藏删除和导入，普通同名项目不受影响', async () => {
    vi.stubGlobal('agentgo', { reportTrayStatus: vi.fn() });
    const ordinary = { ...nonGitProject, name: inbox.name };
    const daemon = createFakeDaemon({ projects: [inbox, ordinary], sessions: [first] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    expect((await screen.findByTestId('project-header')).textContent).toContain(ordinary.path);
    expect(screen.getByTestId('project-more-actions-p2')).toBeTruthy();
    expect(screen.getByTestId('import-projects')).toBeTruthy();

    fireEvent.click(screen.getByTestId('project-42'));
    expect((await screen.findByTestId('project-session-session-1')).textContent).toContain(first.title);
    expect(screen.getByTestId('project-header').textContent).toContain(inbox.path);
    expect(screen.queryByTestId('project-more-actions-42')).toBeNull();
    expect(screen.queryByTestId('import-projects')).toBeNull();

    const second = { ...first, id: 'session-2', title: '费用明细' };
    const sessions = [first, second];
    vi.mocked(daemon.client.listSessions, { partial: true }).mockResolvedValue({ sessions });
    vi.mocked(daemon.client.listProjectSessions, { partial: true }).mockResolvedValue({ sessions });
    vi.mocked(daemon.client.listProjects, { partial: true }).mockResolvedValue({
      projects: [{ ...inbox, sessionCount: 2 }, ordinary],
    });
    fireEvent.focus(window);
    expect((await screen.findByTestId('project-session-session-2')).textContent).toContain(second.title);
    expect(screen.getByTestId('project-tab-sessions').textContent).toContain('2');

    vi.mocked(daemon.client.listProjects).mockClear();
    vi.mocked(daemon.client.listProjectSessions).mockClear();
    vi.mocked(daemon.client.listSessions, { partial: true }).mockResolvedValue({
      sessions: [{ ...second, title: '费用明细已整理' }, first],
    });
    fireEvent.focus(window);
    await waitFor(() =>
      expect(screen.getByTestId('project-session-session-2').textContent).toContain('费用明细已整理'),
    );
    expect(daemon.client.listProjects).not.toHaveBeenCalled();
    expect(daemon.client.listProjectSessions).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('open-project-session'));
    const dialog = await screen.findByTestId('project-session-dialog');
    expect(within(dialog).queryByTestId('project-session-subtitle')).toBeNull();
    expect(within(dialog).queryByTestId('project-sync-worktree')).toBeNull();
    fireEvent.click(within(dialog).getByTestId('create-project-session'));
    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: inbox.id, newBranch: '', worktreeName: '' }),
      ),
    );
  });
});

describe('[projects-workspaces/desktop-project-session-dialog] 发起会话对话框', () => {
  it('点击头部按钮打开弹窗，内容区没有内联表单', async () => {
    const daemon = createFakeDaemon({ projects: [project] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    const header = await screen.findByTestId('project-header');

    expect(screen.queryByTestId('create-project-session')).toBeNull();
    fireEvent.click(within(header).getByTestId('open-project-session'));

    const dialog = await screen.findByTestId('project-session-dialog');
    expect(within(dialog).getByRole('dialog').getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).queryByTestId('project-session-subtitle')).toBeNull();
    for (const testId of [
      'project-base-branch',
      'project-new-branch',
      'project-worktree-name',
      'project-agent',
    ]) {
      expect(within(dialog).getByTestId(testId)).toBeTruthy();
    }
    const labels = [...dialog.querySelectorAll('.setting-label')].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual([
      'Agent',
      '基于分支',
      '同步创建新分支和 Worktree',
      '新分支',
      'Worktree 名称',
    ]);
    expect(
      (within(dialog).getByTestId('project-sync-worktree') as HTMLInputElement).checked,
    ).toBe(true);
  });
});

describe('[projects-workspaces/desktop-project-session-branch-refresh] 打开对话框时刷新分支', () => {
  it('使用 Daemon 最新分支并默认选中当前分支', async () => {
    const staleProject = {
      ...project,
      currentBranch: '',
      branchCount: 0,
    } as unknown as Project;
    const daemon = createFakeDaemon({ projects: [staleProject] });
    const listBranches = daemon.client.listBranches as unknown as {
      mockResolvedValueOnce(value: unknown): void;
    };
    // 项目页首次加载时仓库还没有任何分支。
    listBranches.mockResolvedValueOnce({ branches: [] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    await screen.findByTestId('project-header');
    await waitFor(() => expect(daemon.client.listBranches).toHaveBeenCalledTimes(1));

    const dialog = await openProjectSessionDialog();
    const select = within(dialog).getByTestId('project-base-branch') as HTMLSelectElement;

    expect(within(select).getByRole('option', { name: 'main' })).toBeTruthy();
    expect(select.value).toBe('main');
    expect(daemon.client.listBranches).toHaveBeenCalledTimes(2);
  });
});

describe('[projects-workspaces/desktop-project-session-branch-refresh-failure] 刷新分支失败', () => {
  it('保留缓存分支、打开弹窗并展示错误', async () => {
    const daemon = createFakeDaemon({ projects: [project] });
    const listBranches = daemon.client.listBranches as unknown as {
      mockRejectedValueOnce(error: unknown): void;
    };
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    await screen.findByTestId('project-header');
    await waitFor(() => expect(daemon.client.listBranches).toHaveBeenCalledTimes(1));
    listBranches.mockRejectedValueOnce(new Error('git unavailable'));

    const dialog = await openProjectSessionDialog();
    const select = within(dialog).getByTestId('project-base-branch') as HTMLSelectElement;

    expect(within(select).getByRole('option', { name: 'main' })).toBeTruthy();
    expect(select.value).toBe('main');
    expect(daemon.client.listBranches).toHaveBeenCalledTimes(2);
    const error = await within(dialog).findByTestId('project-session-error');
    expect(error.textContent).toBe('操作失败，请重试');
    fireEvent.click(within(dialog).getByTestId('project-session-error-details'));
    expect(within(dialog).getByTestId('project-session-error-detail').textContent).toContain(
      'git unavailable',
    );
  });
});

describe('[projects-workspaces/desktop-project-session-submit] 在对话框中发起会话', () => {
  it('提交后创建会话、关闭弹窗并打开新会话', async () => {
    const daemon = createFakeDaemon({ projects: [project] });
    renderApp(daemon);
    const dialog = await openProjectSessionDialog();

    fireEvent.change(within(dialog).getByTestId('project-new-branch'), {
      target: { value: 'feature/x' },
    });
    fireEvent.change(within(dialog).getByTestId('project-worktree-name'), {
      target: { value: 'wt' },
    });
    fireEvent.click(within(dialog).getByTestId('create-project-session'));

    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({
          newBranch: 'feature/x',
          worktreeName: 'wt',
          agentId: 'fake-agent',
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId('project-session-dialog')).toBeNull());
    expect(await screen.findByTestId('sessions-page')).toBeTruthy();
    const item = await screen.findByTestId('session-session-1');
    expect(item.parentElement?.className).toContain('is-active');
    expect(await screen.findByTestId('chat-input')).toBeTruthy();
  });

  it('创建失败时展示错误并保持弹窗打开', async () => {
    const daemon = createFakeDaemon({ projects: [project] });
    (
      daemon.client.createProjectSession as unknown as {
        mockRejectedValueOnce(error: unknown): void;
      }
    ).mockRejectedValueOnce(new Error('worktree exists'));
    renderApp(daemon);
    const dialog = await openProjectSessionDialog();

    fireEvent.change(within(dialog).getByTestId('project-new-branch'), {
      target: { value: 'feature/x' },
    });
    fireEvent.click(within(dialog).getByTestId('create-project-session'));

    const error = await screen.findByTestId('project-session-error');
    expect(error.textContent).toBe('操作失败，请重试');
    fireEvent.click(screen.getByTestId('project-session-error-details'));
    expect(screen.getByTestId('project-session-error-detail').textContent).toContain(
      'worktree exists',
    );
    expect(screen.getByTestId('project-session-dialog')).toBeTruthy();
    expect(daemon.client.createProjectSession).toHaveBeenCalledTimes(1);
  });
});

describe('[projects-workspaces/desktop-project-session-cancel] 取消发起会话', () => {
  it('取消、Escape 与点击遮罩均关闭弹窗且不创建会话', async () => {
    const daemon = createFakeDaemon({ projects: [project] });
    renderApp(daemon);

    const dialog = await openProjectSessionDialog();
    fireEvent.click(within(dialog).getByTestId('cancel-project-session'));
    await waitFor(() => expect(screen.queryByTestId('project-session-dialog')).toBeNull());

    fireEvent.click(screen.getByTestId('open-project-session'));
    await screen.findByTestId('project-session-dialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('project-session-dialog')).toBeNull());

    fireEvent.click(screen.getByTestId('open-project-session'));
    const overlay = await screen.findByTestId('project-session-dialog');
    fireEvent.click(overlay);
    await waitFor(() => expect(screen.queryByTestId('project-session-dialog')).toBeNull());

    expect(daemon.client.createProjectSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('project-header')).toBeTruthy();
  });
});

describe('[projects-workspaces/desktop-project-session-dialog-sync] 同步创建开关', () => {
  it('关闭开关后隐藏新分支/worktree、禁用基于分支并提交空分支参数', async () => {
    const daemon = createFakeDaemon({ projects: [project] });
    renderApp(daemon);
    const dialog = await openProjectSessionDialog();
    const baseSelect = within(dialog).getByTestId('project-base-branch') as HTMLSelectElement;
    expect(baseSelect.disabled).toBe(false);
    expect(baseSelect.value).toBe('main');

    fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));

    expect(within(dialog).queryByTestId('project-new-branch')).toBeNull();
    expect(within(dialog).queryByTestId('project-worktree-name')).toBeNull();
    expect(baseSelect.disabled).toBe(true);
    expect(baseSelect.value).toBe('main');

    fireEvent.click(within(dialog).getByTestId('create-project-session'));
    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'p1',
          baseBranch: '',
          newBranch: '',
          worktreeName: '',
          agentId: 'fake-agent',
        }),
      ),
    );
  });

  it('开关打开且新分支为空时不可提交', async () => {
    const daemon = createFakeDaemon({ projects: [project] });
    renderApp(daemon);
    const dialog = await openProjectSessionDialog();
    const create = within(dialog).getByTestId('create-project-session') as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    fireEvent.change(within(dialog).getByTestId('project-new-branch'), {
      target: { value: 'feature/x' },
    });
    await waitFor(() => expect(create.disabled).toBe(false));
  });

  it('空 Git 仓库没有分支时打开开关不可提交，关闭后可提交', async () => {
    const emptyGit = {
      ...project,
      currentBranch: '',
      branchCount: 0,
      worktreeCount: 0,
    } as unknown as Project;
    const daemon = createFakeDaemon({
      projects: [emptyGit],
      branchesByProject: { p1: [] },
    });
    renderApp(daemon);
    const dialog = await openProjectSessionDialog();
    const create = within(dialog).getByTestId('create-project-session') as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(within(dialog).getByTestId('session-no-branch-hint')).toBeTruthy();

    fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'p1',
          baseBranch: '',
          newBranch: '',
          worktreeName: '',
          agentId: 'fake-agent',
        }),
      ),
    );
  });
});

describe('[projects-workspaces/desktop-project-page-non-git] 非 Git 项目页', () => {
  it('隐藏分支信息与分支标签，弹窗只显示 Agent 并直接发起', async () => {
    const daemon = createFakeDaemon({ projects: [nonGitProject] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    const header = await screen.findByTestId('project-header');
    expect(header.textContent).toContain('/tmp/plain');
    expect(header.textContent).not.toContain('main');
    expect(screen.queryByTestId('project-tab-refs')).toBeNull();
    expect(daemon.client.listBranches).not.toHaveBeenCalled();

    fireEvent.click(within(header).getByTestId('open-project-session'));
    const dialog = await screen.findByTestId('project-session-dialog');
    expect(within(dialog).getByTestId('project-session-subtitle').textContent).toBe(
      '在项目目录中直接发起会话',
    );
    expect(within(dialog).queryByTestId('project-base-branch')).toBeNull();
    expect(within(dialog).queryByTestId('project-sync-worktree')).toBeNull();
    expect(within(dialog).queryByTestId('project-new-branch')).toBeNull();
    expect(within(dialog).queryByTestId('project-worktree-name')).toBeNull();
    expect(within(dialog).getByTestId('project-agent')).toBeTruthy();
    expect(within(dialog).queryByTestId('session-non-git-hint')).toBeNull();

    fireEvent.click(within(dialog).getByTestId('create-project-session'));
    await waitFor(() =>
      expect(daemon.client.createProjectSession).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'p2',
          baseBranch: '',
          newBranch: '',
          worktreeName: '',
          agentId: 'fake-agent',
        }),
      ),
    );
  });

  it('通过目录选择器添加非 Git 目录后不展示分支 UI', async () => {
    const pickDirectory = vi.fn(async () => '/tmp/plain');
    vi.stubGlobal('agentgo', {
      getDaemonEndpoint: vi.fn(async () => ({ port: 1, token: 'test' })),
      reportTrayStatus: vi.fn(),
      pickDirectory,
    });
    const daemon = createFakeDaemon({ projects: [], addProjectIsGit: false });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    fireEvent.click(await screen.findByTestId('add-project'));
    await waitFor(() =>
      expect(daemon.client.addProject).toHaveBeenCalledWith({ path: '/tmp/plain' }),
    );
    const header = await screen.findByTestId('project-header');
    expect(header.textContent).not.toContain('main');
    expect(screen.queryByTestId('project-tab-refs')).toBeNull();
  });
});

describe('[projects-workspaces/project-list-unavailable-marker] 项目列表不可用标记', () => {
  it('路径不可用的项目仍保留在列表中并显示标记', async () => {
    const daemon = createFakeDaemon({ projects: [unavailableProject] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));

    const item = await screen.findByTestId('project-p3');
    expect(item.textContent).toContain('Missing');
    expect(item.textContent).toContain('/tmp/missing');
    expect(item.textContent).toContain('路径不存在');
    expect(item.textContent).toContain('0 个会话');
  });
});

describe('[desktop-chat/project-session-list-order] 项目会话分组与顺序', () => {
  it('按状态分组展示，组内按最后用户消息时间倒序并用该时间显示相对时间', async () => {
    const now = Date.now();
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const start = startOfToday.getTime();
    const sessionAt = (
      id: string,
      status: SessionStatus,
      createdAt: number,
      lastUserMessageAt: number,
      updatedAt: number,
    ): Session =>
      ({
        ...fakeSession,
        id,
        title: id,
        status,
        projectId: 'p1',
        createdAt: BigInt(createdAt),
        updatedAt: BigInt(updatedAt),
        lastUserMessageAt: BigInt(lastUserMessageAt),
      }) as Session;

    const sessions = [
      sessionAt('old', SessionStatus.COMPLETED, start - 5 * 86_400_000, start - 2 * 86_400_000 - 1_000, now),
      sessionAt('new', SessionStatus.COMPLETED, start, start + 5_000, start + 5_000),
      sessionAt('ended', SessionStatus.ENDED, start - 3_600_000, start - 10_000, now),
      sessionAt('mid', SessionStatus.COMPLETED, start - 2 * 86_400_000, start - 3_600_000, now),
      sessionAt('run', SessionStatus.RUNNING, start - 86_400_000, start + 1_000, now),
    ];
    const daemon = createFakeDaemon({ projects: [project], sessions, session: sessions[1]! });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    await screen.findByTestId('project-session-new');

    const list = document.querySelector('.project-session-list');
    expect(list).not.toBeNull();
    const labels = Array.from(list!.querySelectorAll('.group-label')).map(
      (element) => element.textContent ?? '',
    );
    expect(labels).toHaveLength(2);
    expect(labels[0]).toContain('运行中');
    expect(labels[0]).toContain('1');
    expect(labels[1]).toContain('已完成');
    expect(labels[1]).toContain('4');
    expect(labels.join('')).not.toContain('待处理');

    const order = Array.from(
      list!.querySelectorAll('[data-testid^="project-session-"]'),
    ).map((element) => element.getAttribute('data-testid'));
    expect(order).toEqual([
      'project-session-run',
      'project-session-new',
      'project-session-ended',
      'project-session-mid',
      'project-session-old',
    ]);
    expect(screen.getByTestId('project-session-old').textContent).toContain('天前');
    expect(screen.getByTestId('project-session-new').textContent).not.toContain('已完成');
  });
});

describe('项目内会话详情', () => {
  const session = {
    ...fakeSession,
    id: 'project-chat',
    title: '整理项目记录',
    projectId: project.id,
    projectPath: project.path,
  };

  async function openProjectList(): Promise<HTMLElement> {
    const daemon = createFakeDaemon({
      projects: [nonGitProject, project],
      sessions: [session],
      session,
    });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    fireEvent.click(await screen.findByTestId('project-p1'));
    return screen.findByTestId('project-session-project-chat');
  }

  it('[projects-workspaces/desktop-project-session-back] 查看文件后返回原项目列表，恢复滚动位置并保留草稿', async () => {
    const row = await openProjectList();
    const list = row.closest<HTMLElement>('.detail-scroll')!;
    list.scrollTop = 168;
    fireEvent.scroll(list);
    fireEvent.click(row);

    expect(await screen.findByRole('heading', { name: session.title })).toBeTruthy();
    expect(screen.getByTestId('nav-projects').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('project-p1').parentElement?.className).toContain('is-active');
    expect(screen.getByTestId('session-tab-chat').className).toContain('is-active');
    fireEvent.change(screen.getByTestId('chat-input'), { target: { value: '草稿内容' } });
    fireEvent.click(screen.getByTestId('session-tab-files'));
    expect(await screen.findByTestId('files-list')).toBeTruthy();
    fireEvent.click(screen.getByTestId('project-session-back'));

    expect((await screen.findByTestId('project-header')).textContent).toContain(project.path);
    expect(screen.queryByTestId('project-session-back')).toBeNull();
    const restored = await screen.findByTestId('project-session-project-chat');
    await waitFor(() => expect(restored.closest('.detail-scroll')?.scrollTop).toBe(168));
    fireEvent.click(restored);
    expect(screen.getByTestId('session-tab-chat').className).toContain('is-active');
    expect((await screen.findByTestId('chat-input') as HTMLTextAreaElement).value).toBe('草稿内容');
  });

  it('[projects-workspaces/desktop-project-session-exit] 切换项目或进入全局会话后清除项目返回入口', async () => {
    fireEvent.click(await openProjectList());
    expect(await screen.findByTestId('project-session-back')).toBeTruthy();
    fireEvent.click(screen.getByTestId('project-p2'));
    expect((await screen.findByTestId('project-header')).textContent).toContain(nonGitProject.path);
    expect(screen.queryByTestId('project-session-back')).toBeNull();
    expect(screen.queryByTestId('chat-input')).toBeNull();

    fireEvent.click(screen.getByTestId('project-p1'));
    fireEvent.click(await screen.findByTestId('project-session-project-chat'));
    expect(await screen.findByTestId('project-session-back')).toBeTruthy();
    fireEvent.click(screen.getByTestId('nav-sessions'));
    expect((await screen.findByTestId('session-project-chat')).getAttribute('aria-current')).toBe('true');
    expect(screen.getByTestId('chat-input')).toBeTruthy();
    expect(screen.queryByTestId('project-session-back')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-projects'));
    expect((await screen.findByTestId('project-header')).textContent).toContain(project.path);
    expect(screen.queryByTestId('project-session-back')).toBeNull();
  });
});

describe('[desktop-chat/session-delete-menu] 项目页行内操作菜单', () => {
  it('可从项目页会话行打开 ⋯ 菜单并删除会话', async () => {
    const target = {
      ...fakeSession,
      id: 'project-menu-session',
      title: 'Project menu session',
      status: SessionStatus.COMPLETED,
      projectId: 'p1',
    } as Session;
    const daemon = createFakeDaemon({ projects: [project], sessions: [target] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    await screen.findByTestId('project-session-project-menu-session');

    fireEvent.click(screen.getByTestId('session-more-actions-project-menu-session'));
    const menu = await screen.findByTestId('session-action-menu');
    fireEvent.click(within(menu).getByTestId('session-delete'));
    const dialog = await screen.findByTestId('session-delete-dialog');
    fireEvent.click(within(dialog).getByTestId('confirm-session-delete'));

    await waitFor(() =>
      expect(screen.queryByTestId('project-session-project-menu-session')).toBeNull(),
    );
  });
});

describe('[projects-workspaces/project-detail-unavailable] 不可用项目页', () => {
  it('保留头部与会话、隐藏分支 UI、禁用发起会话并展示原因', async () => {
    const daemon = createFakeDaemon({ projects: [unavailableProject] });
    renderApp(daemon);
    fireEvent.click(await screen.findByTestId('nav-projects'));
    const header = await screen.findByTestId('project-header');

    expect(header.textContent).toContain('/tmp/missing');
    expect(header.textContent).not.toContain('main');
    expect(daemon.client.listBranches).not.toHaveBeenCalled();
    expect(screen.queryByTestId('project-unavailable-notice')).toBeNull();
    expect(screen.getByTestId('project-p3').textContent).toContain('路径不存在');
    expect(screen.queryByTestId('project-tab-refs')).toBeNull();
    expect(screen.getByTestId('project-tab-sessions')).toBeTruthy();
    expect(
      (within(header).getByTestId('open-project-session') as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
