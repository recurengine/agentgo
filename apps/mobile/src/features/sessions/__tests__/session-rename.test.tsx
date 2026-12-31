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

describe('[mobile-workspace/session-rename-long-press] 长按打开修改名称', () => {
  it('长按卡片打开预填对话框且不进入会话', async () => {
    const session = sessionFixture();
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') return { sessions: [session] };
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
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
    expect(row.props.accessibilityHint).toBe('长按可执行会话操作');
    await fireEvent(row, 'longPress');

    const menu = await view.findByTestId('session-actions-dialog');
    expect(within(menu).getByTestId('session-action-rename')).toBeTruthy();
    expect(within(menu).getByTestId('session-action-delete')).toBeTruthy();
    await fireEvent.press(within(menu).getByTestId('session-action-rename'));

    const dialog = await view.findByTestId('session-rename-dialog');
    const input = within(dialog).getByTestId('session-rename-input');
    await waitFor(() => expect(input.props.value).toBe('Demo session'));
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('[mobile-workspace/session-rename-updates] 保存后卡片立即更新', () => {
  it('提交新名称后卡片与本地列表立即更新', async () => {
    let session = sessionFixture();
    const requests: Array<[string, Record<string, unknown>]> = [];
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string, params: Record<string, unknown> = {}) => {
        requests.push([method, params]);
        if (method === 'list_sessions') return { sessions: [session] };
        if (method === 'list_projects') return { projects: [] };
        if (method === 'list_agents') return { agents: [] };
        if (method === 'set_session_title') {
          session = { ...session, title: params.title as string, updatedAt: 2 };
          return { session };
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

    const row = await view.findByTestId('session-row-s1');
    await fireEvent(row, 'longPress');
    await fireEvent.press(
      within(await view.findByTestId('session-actions-dialog')).getByTestId(
        'session-action-rename',
      ),
    );
    const dialog = await view.findByTestId('session-rename-dialog');
    const input = within(dialog).getByTestId('session-rename-input');
    await waitFor(() => expect(input.props.value).toBe('Demo session'));

    const confirm = within(dialog).getByTestId('session-rename-confirm');
    fireEvent.changeText(input, '  Renamed   Session  ');
    await waitFor(() =>
      expect(
        within(dialog).getByTestId('session-rename-confirm').props.accessibilityState
          .disabled,
      ).toBe(false),
    );
    await fireEvent.press(confirm);
    await waitFor(() =>
      expect(view.getByTestId('session-row-s1').props.accessibilityLabel).toContain(
        'Renamed Session',
      ),
    );
    expect(requests).toContainEqual([
      'set_session_title',
      { sessionId: 's1', title: 'Renamed Session' },
    ]);
    expect(view.queryByTestId('session-rename-dialog')).toBeNull();
  });
});

describe('[mobile-workspace/session-rename-empty] 空名称禁用保存', () => {
  it('空或纯空白输入不能提交', async () => {
    const session = sessionFixture();
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => {
        if (method === 'list_sessions') return { sessions: [session] };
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

    const row = await view.findByTestId('session-row-s1');
    await fireEvent(row, 'longPress');
    await fireEvent.press(
      within(await view.findByTestId('session-actions-dialog')).getByTestId(
        'session-action-rename',
      ),
    );
    const dialog = await view.findByTestId('session-rename-dialog');
    const input = within(dialog).getByTestId('session-rename-input');
    await waitFor(() => expect(input.props.value).toBe('Demo session'));

    for (const value of ['   ', '']) {
      fireEvent.changeText(input, value);
      await waitFor(() =>
        expect(
          within(dialog).getByTestId('session-rename-confirm').props.accessibilityState
            .disabled,
        ).toBe(true),
      );
      await fireEvent.press(within(dialog).getByTestId('session-rename-confirm'));
    }
    expect(fake.request).not.toHaveBeenCalledWith('set_session_title', expect.anything());
    expect(view.getByTestId('session-rename-dialog')).toBeTruthy();
  });
});

describe('[mobile-workspace/session-rename-updates] 项目详情长按改名', () => {
  it('项目会话标签同样支持长按改名', async () => {
    let session = sessionFixture({ id: 'project-session-1', title: 'Project session' });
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
        if (method === 'get_project') return { project };
        if (method === 'list_agents') return { agents: [] };
        if (method === 'list_branches') return { branches: [] };
        if (method === 'list_worktrees') return { worktrees: [] };
        if (method === 'list_project_sessions') return { sessions: [session] };
        if (method === 'set_session_title') {
          session = { ...session, title: params.title as string, updatedAt: 2 };
          return { session };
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

    const row = await view.findByTestId('project-session-project-session-1');
    await fireEvent(row, 'longPress');
    await fireEvent.press(
      within(await view.findByTestId('session-actions-dialog')).getByTestId(
        'session-action-rename',
      ),
    );
    const dialog = await view.findByTestId('session-rename-dialog');
    const input = within(dialog).getByTestId('session-rename-input');
    await waitFor(() => expect(input.props.value).toBe('Project session'));

    fireEvent.changeText(input, 'Project Renamed');
    await waitFor(() =>
      expect(
        within(dialog).getByTestId('session-rename-confirm').props.accessibilityState
          .disabled,
      ).toBe(false),
    );
    await fireEvent.press(within(dialog).getByTestId('session-rename-confirm'));
    await waitFor(() =>
      expect(
        view.getByTestId('project-session-project-session-1').props.accessibilityLabel,
      ).toContain('Project Renamed'),
    );
    expect(fake.request).toHaveBeenCalledWith(
      'set_session_title',
      {
        sessionId: 'project-session-1',
        title: 'Project Renamed',
      },
      undefined,
    );
  });
});
