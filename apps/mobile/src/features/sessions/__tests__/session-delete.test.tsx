import { fireEvent, waitFor, within } from '@testing-library/react-native';
import { renderWithRelay } from '../../../testing/render.js';
import type { MobileSession } from '@agentgo/core/mobile';
import type { MobileRelayClient } from '../../../platform/relay';
import { ProjectDetailScreen } from '../../projects/ProjectDetailScreen';
import { SessionsScreen } from '../SessionsScreen';

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

function sessionFixture(overrides: Partial<MobileSession> = {}): MobileSession {
  return {
    id: 's1',
    agentId: 'fake-agent',
    status: 'completed',
    title: 'Demo session',
    projectId: 'p1',
    createdAt: 1,
    updatedAt: 1,
    lastUserMessageAt: 1,
    lastSeq: 1,
    ...overrides,
  };
}

function sessionsRelay(
  sessions: MobileSession[],
  requests: Array<[string, Record<string, unknown>]>,
  onDelete?: (sessionId: string) => void,
) {
  return {
    connect: jest.fn(async () => undefined),
    request: jest.fn(async (method: string, params: Record<string, unknown> = {}) => {
      requests.push([method, params]);
      if (method === 'list_sessions') return { sessions: [...sessions] };
      if (method === 'list_projects') return { projects: [] };
      if (method === 'list_agents') return { agents: [] };
      if (method === 'delete_session') {
        const sessionId = params.sessionId as string;
        const index = sessions.findIndex((session) => session.id === sessionId);
        if (index >= 0) sessions.splice(index, 1);
        onDelete?.(sessionId);
        return { sessionId, warnings: [] };
      }
      return {};
    }),
    close: jest.fn(),
  };
}

async function openDeleteDialog(
  view: Awaited<ReturnType<typeof renderWithRelay>>,
  rowTestId: string,
): Promise<ReturnType<typeof view.findByTestId>> {
  await fireEvent(await view.findByTestId(rowTestId), 'longPress');
  const menu = await view.findByTestId('session-actions-dialog');
  await fireEvent.press(within(menu).getByTestId('session-action-delete'));
  return view.findByTestId('session-delete-dialog');
}

describe('[mobile-workspace/session-delete-menu] 操作菜单删除入口', () => {
  it('长按打开菜单，选择删除后显示含会话名称的确认框', async () => {
    const requests: Array<[string, Record<string, unknown>]> = [];
    const fake = sessionsRelay([sessionFixture()], requests);
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );

    await fireEvent(await view.findByTestId('session-row-s1'), 'longPress');
    const menu = await view.findByTestId('session-actions-dialog');
    expect(within(menu).getByTestId('session-action-rename')).toBeTruthy();
    await fireEvent.press(within(menu).getByTestId('session-action-delete'));

    const dialog = await view.findByTestId('session-delete-dialog');
    expect(within(dialog).getByText(/确认永久删除「Demo session」/)).toBeTruthy();
    expect(within(dialog).getByText(/删除后无法恢复/)).toBeTruthy();
  });
});

describe('[mobile-workspace/session-delete-confirm] 确认后移除卡片', () => {
  it('确认删除后会话从本地列表移除', async () => {
    const requests: Array<[string, Record<string, unknown>]> = [];
    const sessions = [sessionFixture()];
    const fake = sessionsRelay(sessions, requests);
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );

    const dialog = await openDeleteDialog(view, 'session-row-s1');
    await fireEvent.press(within(dialog).getByTestId('session-delete-confirm'));

    await waitFor(() => expect(view.queryByTestId('session-row-s1')).toBeNull());
    expect(view.queryByTestId('session-delete-dialog')).toBeNull();
    expect(requests).toContainEqual(['delete_session', { sessionId: 's1' }]);
  });

  it('项目详情确认删除后卡片同样移除', async () => {
    const requests: Array<[string, Record<string, unknown>]> = [];
    const session = sessionFixture({ id: 'project-session-1', title: 'Project session' });
    const sessions = [session];
    const project = {
      id: 'p1',
      name: 'Demo',
      path: '/demo',
      currentBranch: 'main',
      isGit: true,
      sessionCount: 1,
      branchCount: 1,
      worktreeCount: 0,
    };
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string, params: Record<string, unknown> = {}) => {
        requests.push([method, params]);
        if (method === 'get_project') return { project };
        if (method === 'list_agents') return { agents: [] };
        if (method === 'list_branches') return { branches: [] };
        if (method === 'list_worktrees') return { worktrees: [] };
        if (method === 'list_project_sessions') return { sessions: [...sessions] };
        if (method === 'delete_session') {
          const sessionId = params.sessionId as string;
          const index = sessions.findIndex((item) => item.id === sessionId);
          if (index >= 0) sessions.splice(index, 1);
          return { sessionId, warnings: [] };
        }
        return {};
      }),
      close: jest.fn(),
    };
    const view = await renderWithRelay(
      <ProjectDetailScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        projectId="p1"
        onOpenSession={() => undefined}
        onChooseComputer={() => undefined}
      />,
    );

    const dialog = await openDeleteDialog(view, 'project-session-project-session-1');
    await fireEvent.press(within(dialog).getByTestId('session-delete-confirm'));

    await waitFor(() =>
      expect(view.queryByTestId('project-session-project-session-1')).toBeNull(),
    );
    expect(requests).toContainEqual(['delete_session', { sessionId: 'project-session-1' }]);
  });
});

describe('[mobile-workspace/session-delete-busy] 运行中禁止删除', () => {
  it('running 与 pending 会话删除项禁用并提示', async () => {
    const requests: Array<[string, Record<string, unknown>]> = [];
    const fake = sessionsRelay(
      [
        sessionFixture({ id: 's-running', title: 'Running', status: 'running' }),
        sessionFixture({ id: 's-pending', title: 'Pending', status: 'pending' }),
      ],
      requests,
    );
    const view = await renderWithRelay(
      <SessionsScreen
        relayOptions={relayOptions}
        createRelay={() => fake as unknown as MobileRelayClient}
        onSelect={() => undefined}
      />,
    );

    for (const sessionId of ['s-running', 's-pending']) {
      await fireEvent(await view.findByTestId(`session-row-${sessionId}`), 'longPress');
      const menu = await view.findByTestId('session-actions-dialog');
      const del = within(menu).getByTestId('session-action-delete');
      expect(del.props.accessibilityState.disabled).toBe(true);
      expect(within(menu).getByTestId('session-action-delete-hint')).toBeTruthy();
      await fireEvent.press(del);
      expect(view.queryByTestId('session-delete-dialog')).toBeNull();
      await fireEvent.press(within(menu).getByTestId('session-action-cancel'));
      await waitFor(() => expect(view.queryByTestId('session-actions-dialog')).toBeNull());
    }
    expect(requests.filter(([method]) => method === 'delete_session')).toHaveLength(0);
  });
});

describe('[mobile-workspace/session-delete-error] 失败保留会话', () => {
  it('显示错误、保留确认框与卡片', async () => {
    const session = sessionFixture();
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') return { sessions: [session] };
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
        if (method === 'delete_session') {
          throw new Error('cannot delete session(s): s1 (active turn)');
        }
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

    const dialog = await openDeleteDialog(view, 'session-row-s1');
    await fireEvent.press(within(dialog).getByTestId('session-delete-confirm'));

    expect(await view.findByTestId('session-delete-error')).toHaveTextContent(
      '操作失败，请重试',
    );
    await fireEvent.press(view.getByTestId('session-delete-error-details'));
    expect(view.getByTestId('session-delete-error-detail')).toHaveTextContent(
      /cannot delete session/,
    );
    expect(view.getByTestId('session-delete-dialog')).toBeTruthy();
    expect(view.getByTestId('session-row-s1')).toBeTruthy();
  });
});
