import { StyleSheet } from 'react-native';
import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { gitStatusColors } from '@agentgo/design-tokens';
import { lightColors } from '../../../ui/themes/default';
import { renderWithRelay } from '../../../testing/render.js';
import type { MobileSession } from '@agentgo/core/mobile';
import type { MobileRelayOptions } from '../../../platform/relay';
import type { MobileRelayClient } from '../../../platform/relay';
import {
  MemorySessionCacheStore,
  SessionCache,
  sessionCacheProfileKey,
} from '../../../platform/session-cache';
import {
  SessionsScreen,
  type NewSessionAction,
} from '../SessionsScreen';

interface NewSessionCapture {
  onChange(action: NewSessionAction | null): void;
  current(): NewSessionAction | null;
}

function captureNewSessionAction(): NewSessionCapture {
  let action: NewSessionAction | null = null;
  return {
    onChange: (next) => {
      action = next;
    },
    current: () => action,
  };
}

async function openNewSession(capture: NewSessionCapture): Promise<void> {
  await waitFor(() => {
    expect(capture.current()).not.toBeNull();
    expect(capture.current()?.disabled).toBe(false);
  });
  await act(async () => {
    capture.current()?.open();
  });
}

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

describe('[mobile-remote-access/session-list] SessionsScreen', () => {
  it('通过中继列出会话并选择', async () => {
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') {
          return {
            sessions: [
              {
                id: 's1',
                agentId: 'fake-agent',
                status: 'completed',
                title: 'Demo session',
                projectId: 'p1',
                gitBranch: 'feature/x',
                createdAt: 1,
                updatedAt: 1,
                lastUserMessageAt: 1,
                lastSeq: 2,
              },
            ],
          };
        }
        if (method === 'list_projects') {
          return {
            projects: [
              {
                id: 'p1',
                name: 'Demo',
                path: '/demo',
                currentBranch: 'main',
                sessionCount: 1,
                branchCount: 1,
                worktreeCount: 0,
              },
            ],
          };
        }
        return {};
      }),
      close: jest.fn(),
    };
    const onSelect = jest.fn();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={onSelect}
      />,
    );
    const row = await view.findByTestId('session-row-s1');
    expect(row).toBeTruthy();
    expect(view.queryByTestId('refresh-sessions')).toBeNull();
    expect(within(row).getByText('Demo')).toBeTruthy();
    expect(within(row).getByText('feature/x')).toBeTruthy();
    expect(row.props.accessibilityLabel).toContain('feature/x');
    expect(within(row).queryByText(/fake-agent/)).toBeNull();
    await fireEvent.press(row);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }), 'Demo');
    expect(fake.request).toHaveBeenCalledWith('list_sessions', {}, undefined);
    expect(fake.request).toHaveBeenCalledWith('list_projects', {}, undefined);
  });

  it('[mobile-workspace/session-list-branch-absent] 无分支时只显示项目名与时间', async () => {
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') {
          return {
            sessions: [
              {
                id: 's2',
                agentId: 'fake-agent',
                status: 'completed',
                title: 'No branch session',
                projectId: 'p1',
                createdAt: 1,
                updatedAt: 1,
                lastUserMessageAt: 1,
                lastSeq: 2,
              },
            ],
          };
        }
        if (method === 'list_projects') {
          return {
            projects: [
              {
                id: 'p1',
                name: 'Demo',
                path: '/demo',
                currentBranch: 'main',
                sessionCount: 1,
                branchCount: 1,
                worktreeCount: 0,
              },
            ],
          };
        }
        return {};
      }),
      close: jest.fn(),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={jest.fn()}
      />,
    );
    const row = await view.findByTestId('session-row-s2');
    expect(within(row).getByText('Demo')).toBeTruthy();
    expect(within(row).queryByText('feature/x')).toBeNull();
    expect(row.props.accessibilityLabel).not.toContain('feature/x');
  });

  it('下拉刷新重新同步会话列表', async () => {
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') {
          return {
            sessions: [
              {
                id: 's1',
                agentId: 'fake-agent',
                status: 'completed',
                title: 'Demo session',
                createdAt: 1,
                updatedAt: 1,
                lastUserMessageAt: 1,
                lastSeq: 2,
              },
            ],
          };
        }
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
        return {};
      }),
      close: jest.fn(),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );

    await view.findByTestId('session-row-s1');
    const sessionCalls = (): number =>
      fake.request.mock.calls.filter(([method]) => method === 'list_sessions').length;
    expect(sessionCalls()).toBe(1);

    await act(async () => {
      fireEvent(view.getByTestId('sessions-refresh'), 'accessibilityTap');
    });
    await waitFor(() => expect(sessionCalls()).toBe(2));
    expect(fake.request).toHaveBeenCalledWith('list_projects', {}, undefined);
  });

  it('[mobile-workspace/session-list-grouping] 按状态分组，ended 归入已完成，组内按最后用户消息倒序', async () => {
    const now = Date.now();
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) =>
        method === 'list_sessions'
          ? {
              sessions: [
                {
                  id: 's-completed-old',
                  agentId: 'fake-agent',
                  status: 'completed',
                  title: 'Completed old',
                  createdAt: now - 5_000,
                  updatedAt: now,
                  lastUserMessageAt: now - 5_000,
                  lastSeq: 1,
                },
                {
                  id: 's-pending',
                  agentId: 'fake-agent',
                  status: 'pending',
                  title: 'Pending',
                  createdAt: now - 3_000,
                  updatedAt: now,
                  lastUserMessageAt: now - 3_000,
                  lastSeq: 1,
                },
                {
                  id: 's-running-new',
                  agentId: 'fake-agent',
                  status: 'running',
                  title: 'Running new',
                  createdAt: now - 1_000,
                  updatedAt: now,
                  lastUserMessageAt: now - 1_000,
                  lastSeq: 1,
                },
                {
                  id: 's-running-old',
                  agentId: 'fake-agent',
                  status: 'running',
                  title: 'Running old',
                  createdAt: now - 2_000,
                  updatedAt: now,
                  lastUserMessageAt: now - 2_000,
                  lastSeq: 1,
                },
                {
                  id: 's-ended',
                  agentId: 'fake-agent',
                  status: 'ended',
                  title: 'Ended',
                  createdAt: now - 4_000,
                  updatedAt: now,
                  lastUserMessageAt: now - 4_000,
                  lastSeq: 1,
                },
              ],
            }
          : {},
      ),
      close: jest.fn(),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    await view.findByTestId('session-row-s-pending');
    expect(view.getAllByTestId(/^session-row-s/).map((row) => row.props.testID)).toEqual([
      'session-row-s-pending',
      'session-row-s-running-new',
      'session-row-s-running-old',
      'session-row-s-ended',
      'session-row-s-completed-old',
    ]);
    expect(within(view.getByTestId('session-group-pending')).getByText('待处理')).toBeTruthy();
    expect(within(view.getByTestId('session-group-running')).getByText('运行中')).toBeTruthy();
    expect(within(view.getByTestId('session-group-completed')).getByText('已完成')).toBeTruthy();
    expect(within(view.getByTestId('session-row-s-ended')).queryByText('已结束')).toBeNull();
    expect(within(view.getByTestId('session-row-s-pending')).queryByText('待处理')).toBeNull();
    expect(within(view.getByTestId('session-row-s-running-new')).queryByText('运行中')).toBeNull();
    expect(view.queryByText('全部')).toBeNull();
  });

  it('空状态分组不展示', async () => {
    const now = Date.now();
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) =>
        method === 'list_sessions'
          ? {
              sessions: [
                {
                  id: 's-only-completed',
                  agentId: 'fake-agent',
                  status: 'completed',
                  title: 'Only completed',
                  createdAt: now,
                  updatedAt: now,
                  lastUserMessageAt: now,
                  lastSeq: 1,
                },
              ],
            }
          : {},
      ),
      close: jest.fn(),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    await view.findByTestId('session-row-s-only-completed');
    expect(view.queryByTestId('session-group-pending')).toBeNull();
    expect(view.queryByTestId('session-group-running')).toBeNull();
    expect(view.getByTestId('session-group-completed')).toBeTruthy();
  });

  it('中继错误显示可读摘要与可展开诊断信息', async () => {
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async () => {
        throw new Error('relay denied');
      }),
      close: jest.fn(),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    await waitFor(() => expect(view.getByTestId('sessions-error')).toBeTruthy());
    expect(view.getByTestId('sessions-error')).toHaveTextContent('操作失败，请重试');
    await fireEvent.press(view.getByTestId('sessions-error-details'));
    expect(view.getByTestId('sessions-error-detail')).toHaveTextContent(
      /relay denied/,
    );
  });
});

const mobileAgent = {
  id: 'claude',
  name: 'Claude Code',
  version: '1.0.0',
  inboundProtocol: 'anthropic_messages',
  switchMode: 'perTurn',
  toolCalling: true,
  vision: true,
  reasoning: true,
  modelSwitch: true,
  installed: true,
  latestVersion: '',
  executablePath: '/usr/local/bin/claude',
  loginStatus: 'authenticated',
  updateAvailable: false,
  isDefault: true,
  sessionCount: 0,
};

const gitProject = {
  id: 'p1',
  name: 'Demo',
  path: '/demo',
  currentBranch: 'main',
  isGit: true,
  sessionCount: 0,
  branchCount: 2,
  worktreeCount: 0,
};

const otherProject = {
  ...gitProject,
  id: 'p2',
  name: 'Other',
  path: '/other',
  currentBranch: 'dev',
};

const thirdProject = {
  ...gitProject,
  id: 'p3',
  name: 'Third',
  path: '/third',
  currentBranch: 'release',
  lastSelectedAt: 300,
};

const inboxProject = {
  ...gitProject,
  id: '42',
  name: '文件处理',
  path: '/Users/me/AgentGo/Inbox',
  currentBranch: '',
  isGit: false,
  branchCount: 0,
};

function projectOptionOrder(view: Awaited<ReturnType<typeof renderWithRelay>>): string[] {
  return within(view.getByTestId('project-session-project-dropdown'))
    .getAllByRole('button')
    .map((option) => String(option.props.testID));
}

const createdSession = {
  id: 'session-new',
  agentId: 'claude',
  status: 'completed',
  title: '',
  createdAt: 10,
  updatedAt: 10,
  lastUserMessageAt: 10,
  lastSeq: 0,
  projectId: 'p1',
};

function createSessionsRelay(
  handler: (method: string, params?: Record<string, unknown>) => unknown,
): MobileRelayClient {
  return {
    connect: jest.fn(async () => undefined),
    request: jest.fn(
      async (method: string, params?: Record<string, unknown>) => handler(method, params),
    ),
    close: jest.fn(),
  } as unknown as MobileRelayClient;
}

describe('[mobile-workspace/session-list-new-session] 会话列表新建会话', () => {
  it('[file-inbox/project] 普通项目优先，手选文件处理可新建且不覆盖最近选择', async () => {
    const onSelect = jest.fn();
    const session = { ...createdSession, projectId: inboxProject.id };
    const fake = createSessionsRelay((method) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') return { projects: [inboxProject, gitProject] };
      if (method === 'list_agents') return { agents: [mobileAgent] };
      if (method === 'list_branches') return { branches: [{ name: 'main', current: true }] };
      if (method === 'create_project_session') return { session };
      return {};
    });
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={onSelect}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await openNewSession(capture);
    await view.findByText('Demo');
    await fireEvent.press(view.getByTestId('project-session-project'));
    await fireEvent.press(view.getByTestId('project-session-project-42'));
    expect(view.queryByTestId('project-base-branch')).toBeNull();
    expect(fake.request).not.toHaveBeenCalledWith(
      'record_project_selection',
      expect.anything(),
      undefined,
    );
    await fireEvent.press(view.getByTestId('project-create-session'));
    expect(fake.request).toHaveBeenCalledWith(
      'create_project_session',
      expect.objectContaining({ projectId: '42', syncWorktree: false }),
      undefined,
    );
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(session, '文件处理'));
  });

  it('标题行右侧提供入口，默认项目/分支/Agent 并可创建后打开新会话', async () => {
    const onSelect = jest.fn();
    const fake = createSessionsRelay((method) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') return { projects: [gitProject] };
      if (method === 'list_agents') return { agents: [mobileAgent] };
      if (method === 'list_branches') {
        return {
          branches: [
            { name: 'main', current: true },
            { name: 'dev', current: false },
          ],
        };
      }
      if (method === 'create_project_session') return { session: createdSession };
      return {};
    });
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={onSelect}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await waitFor(() => {
      expect(capture.current()).not.toBeNull();
      expect(capture.current()?.disabled).toBe(false);
    });
    expect(view.queryByTestId('sessions-list-head')).toBeNull();
    expect(view.queryByText('会话')).toBeNull();
    expect(view.queryByText('全部')).toBeNull();

    await openNewSession(capture);
    await view.findByText('新聊天');
    await waitFor(() => expect(view.getByText('main')).toBeTruthy());
    expect(fake.request).toHaveBeenCalledWith('list_branches', { projectId: 'p1' }, undefined);
    expect(view.getByText('Claude Code')).toBeTruthy();

    await fireEvent.changeText(view.getByTestId('project-new-branch'), 'feature/x');
    await fireEvent.press(view.getByTestId('project-create-session'));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(createdSession, 'Demo'));
    expect(fake.request).toHaveBeenCalledWith(
      'create_project_session',
      {
        projectId: 'p1',
        baseBranch: 'main',
        newBranch: 'feature/x',
        worktreeName: '',
        agentId: 'claude',
        rememberAgent: false,
        syncWorktree: true,
        rememberSyncWorktree: false,
      },
      undefined,
    );
  });

  it('没有项目时入口禁用', async () => {
    const fake = createSessionsRelay((method) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') return { projects: [] };
      if (method === 'list_agents') return { agents: [mobileAgent] };
      return {};
    });
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={() => undefined}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await waitFor(() => {
      expect(capture.current()).not.toBeNull();
      expect(capture.current()?.disabled).toBe(true);
    });
    await act(async () => {
      capture.current()?.open();
    });
    expect(view.queryByTestId('project-session-dialog')).toBeNull();
  });
});

describe('[mobile-workspace/session-new-chat-dialog] 新聊天对话框', () => {
  it('字段顺序为项目、Agent、基于分支', async () => {
    const fake = createSessionsRelay((method) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') return { projects: [gitProject] };
      if (method === 'list_agents') return { agents: [mobileAgent] };
      if (method === 'list_branches') {
        return { branches: [{ name: 'main', current: true }] };
      }
      return {};
    });
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={() => undefined}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await openNewSession(capture);
    await view.findByText('新聊天');
    await waitFor(() => expect(view.getByText('main')).toBeTruthy());
    const serialized = JSON.stringify(view.toJSON());
    const project = serialized.indexOf('project-session-project');
    const agent = serialized.indexOf('project-agent-select');
    const baseBranch = serialized.indexOf('project-base-branch-select');
    expect(project).toBeGreaterThanOrEqual(0);
    expect(agent).toBeGreaterThan(project);
    expect(baseBranch).toBeGreaterThan(agent);
  });

  it('[projects-workspaces/new-session-project-recency-select] 选择项目立即记入最近选择并重排，取消后仍保留', async () => {
    const fake = createSessionsRelay((method, params) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') {
        return { projects: [gitProject, { ...otherProject, lastSelectedAt: 200 }, thirdProject] };
      }
      if (method === 'list_agents') return { agents: [mobileAgent] };
      if (method === 'list_branches') {
        return {
          branches: [
            { name: params?.projectId === 'p2' ? 'dev' : 'main', current: true },
          ],
        };
      }
      if (method === 'record_project_selection') {
        return { lastSelectedAt: 9_000_000_000_000 };
      }
      return {};
    });
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={() => undefined}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await openNewSession(capture);
    await waitFor(() => expect(view.getByText('main')).toBeTruthy());
    expect(view.getByText('Demo')).toBeTruthy();
    await fireEvent.press(view.getByTestId('project-session-project'));
    expect(projectOptionOrder(view)).toEqual([
      'project-session-project-p3',
      'project-session-project-p2',
      'project-session-project-p1',
    ]);

    await fireEvent.press(view.getByTestId('project-session-project-p2'));
    await waitFor(() => expect(view.getByText('dev')).toBeTruthy());
    expect(fake.request).toHaveBeenCalledWith(
      'record_project_selection',
      { projectId: 'p2' },
      undefined,
    );
    await fireEvent.press(view.getByTestId('project-session-project'));
    expect(projectOptionOrder(view)).toEqual([
      'project-session-project-p2',
      'project-session-project-p3',
      'project-session-project-p1',
    ]);

    await fireEvent.press(view.getByTestId('project-session-close'));
    await openNewSession(capture);
    await waitFor(() => expect(view.getByText('main')).toBeTruthy());
    expect(view.getByText('Demo')).toBeTruthy();
    await fireEvent.press(view.getByTestId('project-session-project'));
    expect(projectOptionOrder(view)).toEqual([
      'project-session-project-p2',
      'project-session-project-p3',
      'project-session-project-p1',
    ]);
  });

  it('[projects-workspaces/new-session-project-recency-failure] 记录失败不阻碍切换与创建', async () => {
    const fake = createSessionsRelay((method, params) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') return { projects: [gitProject, otherProject] };
      if (method === 'list_agents') return { agents: [mobileAgent] };
      if (method === 'list_branches') {
        return {
          branches: [
            { name: params?.projectId === 'p2' ? 'dev' : 'main', current: true },
          ],
        };
      }
      if (method === 'record_project_selection') throw new Error('record failed');
      if (method === 'create_project_session') {
        return { session: { ...createdSession, projectId: 'p2' } };
      }
      return {};
    });
    const onSelect = jest.fn();
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={onSelect}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await openNewSession(capture);
    await waitFor(() => expect(view.getByText('main')).toBeTruthy());
    await fireEvent.press(view.getByTestId('project-session-project'));
    await fireEvent.press(view.getByTestId('project-session-project-p2'));
    await waitFor(() => expect(view.getByText('dev')).toBeTruthy());
    expect(view.queryByText(/record failed/)).toBeNull();
    await fireEvent.changeText(view.getByTestId('project-new-branch'), 'feature/next');
    await fireEvent.press(view.getByTestId('project-create-session'));
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
  });

  it('切换项目重新加载分支并清空新分支输入', async () => {
    const fake = createSessionsRelay((method, params) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') return { projects: [gitProject, otherProject] };
      if (method === 'list_agents') return { agents: [mobileAgent] };
      if (method === 'list_branches') {
        return {
          branches:
            params?.projectId === 'p2'
              ? [{ name: 'dev', current: true }]
              : [
                  { name: 'main', current: true },
                  { name: 'dev', current: false },
                ],
        };
      }
      return {};
    });
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={() => undefined}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await openNewSession(capture);
    await waitFor(() => expect(view.getByText('main')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('project-new-branch'), 'draft/x');
    await fireEvent.press(view.getByTestId('project-session-project'));
    await fireEvent.press(view.getByTestId('project-session-project-p2'));
    await waitFor(() => expect(view.getByText('dev')).toBeTruthy());
    expect(fake.request).toHaveBeenCalledWith('list_branches', { projectId: 'p2' }, undefined);
    expect(view.getByTestId('project-new-branch').props.value).toBe('');
  });

  it('分支加载失败显示可诊断错误且不伪造分支', async () => {
    const fake = createSessionsRelay((method) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') return { projects: [gitProject] };
      if (method === 'list_agents') return { agents: [mobileAgent] };
      if (method === 'list_branches') throw new Error('branches down');
      return {};
    });
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={() => undefined}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await openNewSession(capture);
    await waitFor(() =>
      expect(view.getByTestId('project-session-error')).toHaveTextContent(
        '操作失败，请重试',
      ),
    );
    await fireEvent.press(view.getByTestId('project-session-error-details'));
    expect(view.getByTestId('project-session-error-detail')).toHaveTextContent(
      /branches down/,
    );
    // 分支列表失败时不提供可选项，仅保留项目已知的当前分支并禁用选择。
    expect(view.getByTestId('project-base-branch-select').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(view.getByText('main')).toBeTruthy();
  });

  it('取消对话框不创建会话', async () => {
    const fake = createSessionsRelay((method) => {
      if (method === 'list_sessions') return { sessions: [] };
      if (method === 'list_projects') return { projects: [gitProject] };
      if (method === 'list_agents') return { agents: [mobileAgent] };
      if (method === 'list_branches') return { branches: [{ name: 'main', current: true }] };
      return {};
    });
    const capture = captureNewSessionAction();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake}
        onSelect={() => undefined}
        onNewSessionActionChange={capture.onChange}
      />,
    );
    await openNewSession(capture);
    await view.findByText('新聊天');
    await fireEvent.press(view.getByTestId('project-session-cancel'));
    expect(view.queryByText('新聊天')).toBeNull();
    expect(fake.request).not.toHaveBeenCalledWith('create_project_session', expect.anything());
  });
});

export { relayOptions };
export type { MobileRelayOptions };

function mobileSession(id: string, title: string, updatedAt = 1): MobileSession {
  return {
    id,
    agentId: 'fake-agent',
    status: 'completed',
    title,
    createdAt: 1,
    updatedAt,
    lastUserMessageAt: updatedAt,
    lastSeq: 0,
  };
}

describe('[mobile-remote-access/cache-first-list] 会话列表缓存优先', () => {
  it('relay 未就绪时先展示缓存会话', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: mobileSession('s1', 'Cached') }],
      { afterUpdatedAt: 1, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    const fake = {
      connect: jest.fn(() => new Promise<void>(() => undefined)),
      close: jest.fn(),
      request: jest.fn(async () => ({})),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    expect(await view.findByTestId('session-row-s1')).toBeTruthy();
  });

  it('[mobile-workspace/session-list-cache-refresh] 初次同步显示指示，推送增量不显示', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: mobileSession('s1', 'Cached') }],
      { afterUpdatedAt: 1, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    let options: MobileRelayOptions | null = null;
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    let call = 0;
    const fake = {
      connect: jest.fn(async () => {
        options?.onConnected?.();
      }),
      close: jest.fn(),
      listSessionChanges: jest.fn(
        () =>
          new Promise<unknown>((resolve) => {
            call += 1;
            if (call === 1) resolveFirst = resolve;
            else resolveSecond = resolve;
          }),
      ),
      request: jest.fn(async () => ({})),
    };
    const onSyncingChange = jest.fn();
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(relayOptionsInput) => {
          options = relayOptionsInput;
          return fake as unknown as MobileRelayClient;
        }}
        onSelect={() => undefined}
        onSyncingChange={onSyncingChange}
      />,
    );

    expect(await view.findByTestId('session-row-s1')).toBeTruthy();
    await waitFor(() => expect(onSyncingChange).toHaveBeenLastCalledWith(true));

    await act(async () => {
      resolveFirst({
        changes: [
          { kind: 'session', changedAt: 2, session: mobileSession('s1', 'Fresh', 2) },
        ],
        hasMore: false,
        nextUpdatedAt: 2,
        nextSessionId: 's1',
        storeEpoch: 'epoch-1',
      });
    });
    await waitFor(() => expect(onSyncingChange).toHaveBeenLastCalledWith(false));

    await act(async () => {
      options?.onSessionsChanged?.();
    });
    expect(onSyncingChange).toHaveBeenLastCalledWith(false);
    await act(async () => {
      resolveSecond({ changes: [], hasMore: false, storeEpoch: 'epoch-1' });
    });
    expect(onSyncingChange).toHaveBeenLastCalledWith(false);
  });
});

describe('[mobile-remote-access/catalog-incremental] 会话列表广播同步', () => {
  it('onSessionsChanged 增量拉取会话并补齐首次出现的文件处理项目名', async () => {
    const capture = captureNewSessionAction();
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: mobileSession('s1', 'First') }],
      { afterUpdatedAt: 1, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    let visibleSessions = [mobileSession('s1', 'First')];
    let options: MobileRelayOptions | null = null;
    const fake = {
      connect: jest.fn(async () => {
        options?.onConnected?.();
      }),
      close: jest.fn(),
      listSessionChanges: jest.fn(async (params: { afterUpdatedAt?: number }) => {
        const changes = visibleSessions
          .filter((session) => (params.afterUpdatedAt ?? 0) < session.updatedAt)
          .map((session) => ({
            kind: 'session' as const,
            changedAt: session.updatedAt,
            session,
          }));
        const last = changes.at(-1);
        return {
          changes,
          hasMore: false,
          ...(last === undefined
            ? {}
            : { nextUpdatedAt: last.changedAt, nextSessionId: last.session.id }),
          storeEpoch: 'epoch-1',
        };
      }),
      request: jest.fn(async (method: string) => {
        if (method === 'list_projects') {
          return { projects: visibleSessions.length > 1 ? [inboxProject] : [] };
        }
        if (method === 'list_agents') return { agents: [] };
        return {};
      }),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(input) => {
          options = input;
          return fake as unknown as MobileRelayClient;
        }}
        onNewSessionActionChange={capture.onChange}
        onSelect={() => undefined}
      />,
    );
    expect(await view.findByTestId('session-row-s1')).toBeTruthy();
    await waitFor(() => expect(fake.request).toHaveBeenCalledWith('list_projects', {}, undefined));
    visibleSessions = [
      ...visibleSessions,
      { ...mobileSession('s2', 'Second', 2), projectId: inboxProject.id },
    ];
    await act(async () => {
      options?.onSessionsChanged?.();
    });
    const row = await view.findByTestId('session-row-s2');
    expect(await within(row).findByText('文件处理')).toBeTruthy();
    await act(async () => {
      options?.onSessionsChanged?.();
    });
    expect(fake.request.mock.calls.filter(([method]) => method === 'list_projects')).toHaveLength(2);
    await openNewSession(capture);
    expect(within(view.getByTestId('project-session-project')).getByText('文件处理')).toBeTruthy();
  });

  it('[mobile-remote-access/catalog-store-epoch-reset] epoch 变化清空缓存', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: mobileSession('stale', 'Stale') }],
      { afterUpdatedAt: 1, afterSessionId: 'stale', storeEpoch: 'epoch-1' },
    );
    const fake = {
      connect: jest.fn(async () => undefined),
      close: jest.fn(),
      listSessionChanges: jest.fn(async () => ({
        changes: [
          {
            kind: 'session' as const,
            changedAt: 2,
            session: mobileSession('fresh', 'Fresh', 2),
          },
        ],
        hasMore: false,
        nextUpdatedAt: 2,
        nextSessionId: 'fresh',
        storeEpoch: 'epoch-2',
      })),
      request: jest.fn(async (method: string) => {
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
        return {};
      }),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    expect(await view.findByTestId('session-row-fresh')).toBeTruthy();
    expect(view.queryByTestId('session-row-stale')).toBeNull();
  });
});

describe('[mobile-workspace/session-git-dot] 会话列表 Git 分支状态', () => {
  it('分支名按状态显示背景，读屏包含状态，缺失状态不加背景', async () => {
    const withGit = (
      id: string,
      gitBranch: string,
      gitStatus: MobileSession['gitStatus'],
    ): MobileSession => ({
      ...mobileSession(id, id, 1),
      gitBranch,
      ...(gitStatus === undefined ? {} : { gitStatus }),
    });
    const fake = {
      connect: jest.fn(async () => undefined),
      close: jest.fn(),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') {
          return {
            sessions: [
              withGit('s-uncommitted', 'dev', {
                state: 'uncommitted',
                branch: 'dev',
                changeCount: 2,
                commitCount: 0,
              }),
              withGit('s-unmerged', 'feature/x', {
                state: 'unmerged',
                branch: 'feature/x',
                changeCount: 0,
                commitCount: 1,
              }),
              withGit('s-clean', 'dev', undefined),
            ],
          };
        }
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
        return {};
      }),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    const uncommittedRow = await view.findByTestId('session-row-s-uncommitted');
    const uncommittedBranch = within(uncommittedRow).getByText('dev');
    expect(StyleSheet.flatten(uncommittedBranch.props.style)?.backgroundColor).toBe(
      gitStatusColors.uncommitted,
    );
    expect(uncommittedRow.props.accessibilityLabel).toContain('未提交');
    expect(view.queryByText('未提交')).toBeNull();
    expect(view.queryByTestId('session-git-s-uncommitted')).toBeNull();

    const unmergedRow = view.getByTestId('session-row-s-unmerged');
    const unmergedBranch = within(unmergedRow).getByText('feature/x');
    expect(StyleSheet.flatten(unmergedBranch.props.style)?.backgroundColor).toBe(
      gitStatusColors.unmerged,
    );
    expect(unmergedRow.props.accessibilityLabel).toContain('未合并');
    expect(view.queryByText('未合并')).toBeNull();
    expect(view.queryByTestId('session-git-s-unmerged')).toBeNull();

    const cleanBranch = within(view.getByTestId('session-row-s-clean')).getByText('dev');
    expect(StyleSheet.flatten(cleanBranch.props.style)?.backgroundColor).toBeUndefined();
    expect(view.queryByTestId('session-git-s-clean')).toBeNull();
  });

  it('[mobile-workspace/session-git-dot-absent] 无状态会话分支名不加背景', async () => {
    const fake = {
      connect: jest.fn(async () => undefined),
      close: jest.fn(),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') {
          return {
            sessions: [{ ...mobileSession('s-clean', 'Cached', 1), gitBranch: 'dev' }],
          };
        }
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
        return {};
      }),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    const row = await view.findByTestId('session-row-s-clean');
    const branch = within(row).getByText('dev');
    expect(StyleSheet.flatten(branch.props.style)?.backgroundColor).toBeUndefined();
    expect(view.queryByTestId('session-git-s-clean')).toBeNull();
  });

  it('下拉刷新全量读取 Git 状态并写回缓存，不推进同步游标', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: mobileSession('s1', 'Cached', 1) }],
      { afterUpdatedAt: 1, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    const refreshed: MobileSession = {
      ...mobileSession('s1', 'Cached', 1),
      gitBranch: 'feature/x',
      gitStatus: {
        state: 'unmerged',
        branch: 'feature/x',
        changeCount: 0,
        commitCount: 2,
      },
    };
    const fake = {
      connect: jest.fn(async () => undefined),
      close: jest.fn(),
      listSessionChanges: jest.fn(async () => ({
        changes: [],
        hasMore: false,
        storeEpoch: 'epoch-1',
      })),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') return { sessions: [refreshed] };
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
        return {};
      }),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    await view.findByTestId('session-row-s1');
    expect(view.queryByText('feature/x')).toBeNull();

    await act(async () => {
      fireEvent(view.getByTestId('sessions-refresh'), 'accessibilityTap');
    });
    await waitFor(() => expect(view.getByText('feature/x')).toBeTruthy());
    const refreshedBranch = view.getByText('feature/x');
    expect(StyleSheet.flatten(refreshedBranch.props.style)?.backgroundColor).toBe(
      gitStatusColors.unmerged,
    );

    expect((await cache.loadSession(profile, 's1'))?.gitStatus?.state).toBe('unmerged');
    expect(await cache.loadSyncMeta(profile)).toEqual({
      afterUpdatedAt: 1,
      afterSessionId: 's1',
      storeEpoch: 'epoch-1',
    });
  });
});


describe('[mobile-workspace/session-list-agent-mark] 会话列表 Agent 品牌标记', () => {
  it('已知品牌与 OpenCode 使用品牌实底，未知 Agent 保留字母回退', async () => {
    const fake = {
      connect: jest.fn(async () => undefined),
      close: jest.fn(),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') {
          return {
            sessions: [
              { ...mobileSession('s-claude', 'Claude session', 3), agentId: 'claude' },
              { ...mobileSession('s-opencode', 'OpenCode session', 2), agentId: 'opencode' },
              { ...mobileSession('s-unknown', 'Unknown session', 1), agentId: 'fake-agent' },
            ],
          };
        }
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
        return {};
      }),
    };
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );
    const claudeMark = await view.findByTestId('agent-mark-session-row-s-claude');
    expect(StyleSheet.flatten(claudeMark.props.style)).toMatchObject({
      width: 28,
      height: 28,
      borderRadius: 8,
      backgroundColor: '#D97757',
      borderColor: '#BF694D',
    });
    expect(
      within(view.getByTestId('session-row-s-claude')).getByTestId('brand-glyph-claudecode'),
    ).toBeTruthy();

    const opencodeMark = view.getByTestId('agent-mark-session-row-s-opencode');
    expect(StyleSheet.flatten(opencodeMark.props.style).backgroundColor).toBe('#0F9D8A');

    const unknownRow = view.getByTestId('session-row-s-unknown');
    const unknownMark = within(unknownRow).getByTestId('agent-mark-session-row-s-unknown');
    expect(StyleSheet.flatten(unknownMark.props.style)).toMatchObject({
      backgroundColor: `${lightColors.text2}22`,
      borderColor: `${lightColors.text2}3D`,
    });
    expect(within(unknownRow).getByText('FA')).toBeTruthy();
  });
});
