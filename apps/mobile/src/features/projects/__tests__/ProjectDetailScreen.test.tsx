import { StyleSheet } from 'react-native';
import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { gitStatusColors } from '@agentgo/design-tokens';
import { renderWithRelay, wrapWithRelay } from '../../../testing/render.js';
import type { MobileRelayClient, MobileRelayOptions } from '../../../platform/relay';
import { MemorySessionCacheStore, SessionCache } from '../../../platform/session-cache';
import { catalogCacheKeys } from '../../../platform/catalog-cache';
import { ProjectDetailScreen } from '../ProjectDetailScreen';

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

const project = {
  id: 'project-1',
  name: 'Demo',
  path: '/demo',
  currentBranch: 'main',
  isGit: true,
  sessionCount: 1,
  branchCount: 1,
  worktreeCount: 0,
};

const session = {
  id: 'session-1',
  agentId: 'claude',
  status: 'completed',
  title: 'Demo session',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 2,
  lastSeq: 1,
};

function createRelay(handler: (method: string) => unknown) {
  return (_options: MobileRelayOptions): MobileRelayClient =>
    ({
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => handler(method)),
      close: jest.fn(),
    }) as unknown as MobileRelayClient;
}

describe('[mobile-workspace/projects] 项目详情', () => {
  it('通过 get_project 展示头部与会话，不做首项自动选择', async () => {
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'get_project') return { project };
          if (method === 'list_agents') return { agents: [] };
          if (method === 'list_branches') return { branches: [] };
          if (method === 'list_worktrees') return { worktrees: [] };
          if (method === 'list_project_sessions') return { sessions: [session] };
          return {};
        })}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('project-header');
    expect(view.getByText('/demo')).toBeTruthy();
    expect(view.getByTestId('project-session-session-1')).toBeTruthy();
    expect(
      StyleSheet.flatten(view.getByTestId('agent-mark-project-session-session-1').props.style),
    ).toMatchObject({
      backgroundColor: '#D97757',
      borderColor: '#BF694D',
    });
    expect(view.getByTestId('brand-glyph-claudecode')).toBeTruthy();
    expect(view.queryByText('全部')).toBeNull();
    expect(view.getByTestId('session-group-completed')).toBeTruthy();
    expect(view.getAllByText('已完成')).toHaveLength(1);
    expect(view.queryByText('claude')).toBeNull();
    expect(view.queryByText('1 个分支')).toBeNull();
    expect(view.queryByText('1 个 worktree')).toBeNull();
    expect(view.queryByText('1 个会话')).toBeNull();
  });

  it('按状态分组展示会话，与首页顺序一致', async () => {
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'get_project') return { project };
          if (method === 'list_agents') return { agents: [] };
          if (method === 'list_branches') return { branches: [] };
          if (method === 'list_worktrees') return { worktrees: [] };
          if (method === 'list_project_sessions') {
            return {
              sessions: [
                { ...session, id: 'done', status: 'completed', lastUserMessageAt: 10 },
                { ...session, id: 'run', status: 'running', lastUserMessageAt: 1 },
              ],
            };
          }
          return {};
        })}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('project-session-run');
    expect(view.getByTestId('session-group-running')).toBeTruthy();
    expect(view.getByTestId('session-group-completed')).toBeTruthy();
    const running = view.getByTestId('project-session-run');
    const done = view.getByTestId('project-session-done');
    expect(running).toBeTruthy();
    expect(done).toBeTruthy();
    expect(view.getAllByText('已完成')).toHaveLength(1);
  });

  it('非 Git 项目在头部保留会话计数', async () => {
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'get_project') {
            return { project: { ...project, isGit: false, currentBranch: '' } };
          }
          if (method === 'list_agents') return { agents: [] };
          if (method === 'list_branches') return { branches: [] };
          if (method === 'list_worktrees') return { worktrees: [] };
          if (method === 'list_project_sessions') return { sessions: [session] };
          return {};
        })}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('project-session-session-1');
    expect(view.getByText('1 个会话')).toBeTruthy();
    expect(view.queryByTestId('session-group-completed')).toBeTruthy();
  });

  it('[mobile-workspace/project-session-dialog] 将 Agent 置于基于分支之前', async () => {
    let openSession: (() => void) | null = null;
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'get_project') return { project };
          if (method === 'list_agents') {
            return { agents: [{ id: 'claude', name: 'Claude Code' }] };
          }
          if (method === 'list_branches') {
            return { branches: [{ name: 'main', current: true }] };
          }
          if (method === 'list_worktrees') return { worktrees: [] };
          if (method === 'list_project_sessions') return { sessions: [session] };
          return {};
        })}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
        onNewSessionActionChange={(action) => {
          openSession = action?.open ?? null;
        }}
      />,
    );
    await view.findByTestId('project-header');
    await waitFor(() => expect(openSession).not.toBeNull());
    await act(async () => {
      openSession?.();
    });
    await view.findByTestId('project-session-dialog');
    await waitFor(() => expect(view.getByTestId('project-agent-select')).toBeTruthy());
    const serialized = JSON.stringify(view.toJSON());
    const agent = serialized.indexOf('project-agent-select');
    const baseBranch = serialized.indexOf('project-base-branch-select');
    expect(agent).toBeGreaterThanOrEqual(0);
    expect(baseBranch).toBeGreaterThan(agent);
  });

  it('详情加载中显示加载态', async () => {
    let resolveProject: ((value: unknown) => void) | undefined;
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'get_project') {
            return new Promise((resolve) => {
              resolveProject = resolve;
            });
          }
          if (method === 'list_branches') return { branches: [] };
          if (method === 'list_worktrees') return { worktrees: [] };
          if (method === 'list_project_sessions') return { sessions: [] };
          if (method === 'list_agents') return { agents: [] };
          return {};
        })}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    await view.findByTestId('project-detail-loading');
    resolveProject?.({ project });
    await view.findByTestId('project-header');
  });

  it('[mobile-workspace/project-detail-cache-first] 缓存先行并在刷新期间上报 syncing', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profileKey = `${relayOptions.serverUrl}::${relayOptions.computerId}`;
    const cachedProject = { ...project, name: 'Cached Demo' };
    await cache.saveDocument(
      profileKey,
      catalogCacheKeys.projectSummary('project-1'),
      { project: cachedProject },
    );
    await cache.saveDocument(profileKey, catalogCacheKeys.projectRefs('project-1'), {
      branches: [{ name: 'main', current: true }],
      worktrees: [],
    });
    await cache.saveDocument(
      profileKey,
      catalogCacheKeys.projectSessions('project-1'),
      { sessions: [session] },
    );
    const onSyncingChange = jest.fn();
    const pending = async (): Promise<unknown> => new Promise(() => undefined);
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        cache={cache}
        createRelay={createRelay(() => pending())}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
        onSyncingChange={onSyncingChange}
      />,
    );

    await view.findByTestId('project-header');
    expect(view.getByText('/demo')).toBeTruthy();
    expect(view.getByTestId('project-session-session-1')).toBeTruthy();
    expect(view.queryByTestId('project-detail-loading')).toBeNull();
    await waitFor(() => expect(onSyncingChange).toHaveBeenLastCalledWith(true));
  });

  it('[mobile-workspace/catalog-cache-success-only] 详情刷新失败保留缓存', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profileKey = `${relayOptions.serverUrl}::${relayOptions.computerId}`;
    const cachedProject = { ...project, name: 'Cached Demo' };
    await cache.saveDocument(
      profileKey,
      catalogCacheKeys.projectSummary('project-1'),
      { project: cachedProject },
    );
    await cache.saveDocument(profileKey, catalogCacheKeys.projectRefs('project-1'), {
      branches: [],
      worktrees: [],
    });
    await cache.saveDocument(
      profileKey,
      catalogCacheKeys.projectSessions('project-1'),
      { sessions: [session] },
    );
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        cache={cache}
        createRelay={createRelay(() => {
          throw new Error('project unavailable');
        })}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('project-header');
    expect(view.getByText('/demo')).toBeTruthy();
    expect(view.getByTestId('project-session-session-1')).toBeTruthy();
    await waitFor(() =>
      expect(view.getByTestId('projects-error')).toHaveTextContent('操作失败，请重试'),
    );
  });

  it('[mobile-workspace/project-cache-switch-clear] 切换项目不展示上一项目', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profileKey = `${relayOptions.serverUrl}::${relayOptions.computerId}`;
    for (const [id, name, path] of [
      ['project-1', 'First', '/projects/first'],
      ['project-2', 'Second', '/projects/second'],
    ] as const) {
      await cache.saveDocument(profileKey, catalogCacheKeys.projectSummary(id), {
        project: { ...project, id, name, path },
      });
      await cache.saveDocument(profileKey, catalogCacheKeys.projectRefs(id), {
        branches: [],
        worktrees: [],
      });
      await cache.saveDocument(profileKey, catalogCacheKeys.projectSessions(id), {
        sessions: [],
      });
    }
    const pending = async (): Promise<unknown> => new Promise(() => undefined);
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        cache={cache}
        createRelay={createRelay(() => pending())}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    await view.findByTestId('project-header');
    expect(view.getByText('/projects/first')).toBeTruthy();

    await view.rerender(
      wrapWithRelay(
        <ProjectDetailScreen
          relayOptions={relayOptions}
          cache={cache}
          createRelay={createRelay(() => pending())}
          projectId="project-2"
          onOpenSession={() => undefined}
          onChooseComputer={() => undefined}
        />,
      ),
    );
    await waitFor(() => expect(view.getByText('/projects/second')).toBeTruthy());
    expect(view.queryByText('/projects/first')).toBeNull();
  });

  it('项目请求失败显示可诊断错误而不是空态', async () => {
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'get_project') throw new Error('project unavailable');
          if (method === 'list_branches') return { branches: [] };
          if (method === 'list_worktrees') return { worktrees: [] };
          if (method === 'list_project_sessions') return { sessions: [] };
          if (method === 'list_agents') return { agents: [] };
          return {};
        })}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('projects-error')).toHaveTextContent('操作失败，请重试'),
    );
    await fireEvent.press(view.getByTestId('projects-error-details'));
    expect(view.getByTestId('projects-error-detail')).toHaveTextContent(
      /project unavailable/,
    );
    expect(view.queryByText('暂无项目')).toBeNull();
  });
});

describe('[mobile-workspace/session-git-dot-project-detail] 项目详情 Git 分支状态', () => {
  it('分支名使用状态背景且不显示圆点，执行状态由分组标题表达', async () => {
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        createRelay={createRelay((method) => {
          if (method === 'get_project') return { project };
          if (method === 'list_agents') return { agents: [] };
          if (method === 'list_branches') return { branches: [] };
          if (method === 'list_worktrees') return { worktrees: [] };
          if (method === 'list_project_sessions') {
            return {
              sessions: [
                {
                  ...session,
                  gitBranch: 'feature/x',
                  gitStatus: {
                    state: 'unmerged',
                    branch: 'feature/x',
                    changeCount: 0,
                    commitCount: 1,
                  },
                },
              ],
            };
          }
          return {};
        })}
        projectId="project-1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );
    const row = await view.findByTestId('project-session-session-1');
    const branch = within(row).getByText('feature/x');
    expect(StyleSheet.flatten(branch.props.style)?.backgroundColor).toBe(
      gitStatusColors.unmerged,
    );
    expect(
      within(row).queryByTestId('project-session-session-1-branch-dot'),
    ).toBeNull();
    expect(view.queryByTestId('project-session-git-session-1')).toBeNull();
    expect(view.getByText('已完成')).toBeTruthy();
    expect(row.props.accessibilityLabel).toContain('未合并');
    expect(row.props.accessibilityLabel).not.toContain('已完成');
  });
});
