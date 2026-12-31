import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type { ServerClients } from '@agentgo/client/server';
import type { MobileImportAgent, MobileImportProject, MobileImportSession } from '@agentgo/core/mobile';
import type { MobileRelayClient } from '../platform/relay';

jest.mock('@agentgo/crypto', () => ({
  generateSecretKey: () => 'secret-key',
  sealBytes: () => ({ nonce: new Uint8Array(12), ciphertext: new Uint8Array(0) }),
  openBytes: () => new Uint8Array(0),
  toBase64: () => '',
  fromBase64: () => new Uint8Array(),
}));

jest.mock('expo/fetch', () => ({
  fetch: jest.fn(),
}));

import { App } from '../App';
import { clearState } from '../platform/storage';

const PAIRING_KEY = `${'A'.repeat(43)}=`;

const agent = {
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
  sessionCount: 1,
};

const existingSession = {
  id: 'session-1',
  agentId: 'claude',
  status: 'completed',
  title: 'Existing session',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 2,
  lastSeq: 1,
  projectId: 'project-1',
};

const importedSession = {
  ...existingSession,
  id: 'session-imported',
  title: '原生会话',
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

const importAgents: MobileImportAgent[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    version: '1.0.0',
    importable: true,
  },
  {
    id: 'kimi',
    name: 'Kimi CLI',
    version: '0.1.0',
    importable: false,
    unavailableReason: 'unsupported_source',
  },
];

const importProjects: MobileImportProject[] = [
  {
    key: 'native-project',
    name: 'Native',
    path: '/native',
    sessionCount: 25,
    updatedAt: 3,
    available: true,
  },
];

const importSessions: MobileImportSession[] = Array.from({ length: 25 }, (_, index) => ({
  id: `native-${String(index).padStart(2, '0')}`,
  title: `原生会话 ${index}`,
  preview: `预览 ${index}`,
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 2,
  imported: index === 0,
  importedSessionId: index === 0 ? 'session-1' : '',
}));

function pageOf<T>(items: T[], cursor: unknown): { items: T[]; nextCursor?: string; hasMore: boolean } {
  const start = typeof cursor === 'string' ? Number(cursor) || 0 : 0;
  const page = items.slice(start, start + 20);
  const end = start + page.length;
  return {
    items: page,
    ...(end < items.length ? { nextCursor: String(end) } : {}),
    hasMore: end < items.length,
  };
}

function importRelay(
  options: {
    failImport?: boolean;
    registeredProject?: typeof project;
    projects?: MobileImportProject[];
    ignoreProjectFilter?: boolean;
  } = {},
): MobileRelayClient {
  return {
    connect: jest.fn(async () => undefined),
    request: jest.fn(async (method: string, params: Record<string, unknown> = {}) => {
      switch (method) {
        case 'list_sessions':
          return { sessions: [existingSession] };
        case 'get_session':
          return { session: importedSession };
        case 'list_projects':
          return { projects: [options.registeredProject ?? project] };
        case 'get_project':
          return { project: options.registeredProject ?? project };
        case 'list_project_sessions':
          return { sessions: [existingSession] };
        case 'create_project_session':
          return { session: importedSession };
        case 'list_agents':
        case 'detect_agents':
          return { agents: [agent] };
        case 'list_models':
          return { models: [] };
        case 'list_providers':
          return { providers: [] };
        case 'list_commands':
          return { commands: [], state: 'unsupported' };
        case 'get_changes':
          return { changes: [], revision: 'r1', unchanged: false, truncated: false };
        case 'list_dir':
          return {
            entries: [],
            revision: 'r1',
            unchanged: false,
            hasMore: false,
            nextAfter: '',
            error: '',
          };
        case 'get_storage_settings':
          return { settings: { usageRetentionMonths: 0, sessionRetentionMonths: 0 } };
        case 'list_session_events':
          return { events: [], lastSeq: 0, firstSeq: 0 };
        case 'list_session_changes':
          return { changes: [], hasMore: false, storeEpoch: 'epoch-1' };
        case 'list_import_agents':
          return { agents: importAgents };
        case 'list_import_projects': {
          const projects = options.projects ?? importProjects;
          const matched =
            typeof params.registeredProjectId === 'string' &&
            options.ignoreProjectFilter !== true
              ? projects.filter(
                  (item) => item.registeredProjectId === params.registeredProjectId,
                )
              : projects;
          return pageOf(matched, params.cursor);
        }
        case 'list_import_sessions':
          return pageOf(importSessions, params.cursor);
        case 'import_session':
          if (options.failImport === true) throw new Error('native file unreadable');
          return { session: importedSession, created: true, projectId: 'project-1' };
        default:
          return {};
      }
    }),
    subscribeSession: jest.fn(),
    unsubscribeSession: jest.fn(),
    listSessionEvents: jest.fn(async () => ({ events: [], lastSeq: 0, firstSeq: 0 })),
    listSessionChanges: jest.fn(async () => ({
      changes: [],
      hasMore: false,
      storeEpoch: 'epoch-1',
    })),
    close: jest.fn(),
  } as unknown as MobileRelayClient;
}

async function renderLoggedIn(relay: MobileRelayClient): Promise<Awaited<ReturnType<typeof render>>> {
  await clearState();
  const redeemLoginCredential = jest.fn(async () => ({
    tokens: {
      accessToken: 'token-1',
      refreshToken: 'refresh-1',
      accessExpiresAt: BigInt(Date.now() + 15 * 60_000),
      refreshExpiresAt: BigInt(Date.now() + 30 * 24 * 60 * 60_000),
    },
    user: { id: 'user-1', email: 'me@example.com', name: 'Me' },
    computer: { computerId: 1n, name: 'Desktop', online: true },
    pairingId: 'pairing-1',
  }));
  const createServer = jest.fn(
    () =>
      ({
        mobile: {
          redeemLoginCredential,
          listComputers: jest.fn(async () => ({
            computers: [{ computerId: 1n, name: 'Desktop', online: true }],
          })),
        },
      }) as unknown as ServerClients,
  );
  const view = await render(
    <App createServer={createServer} createRelay={() => relay} />,
  );
  await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
  await fireEvent.changeText(
    view.getByTestId('login-credential'),
    `agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=secret-1&key=${encodeURIComponent(PAIRING_KEY)}`,
  );
  await fireEvent.press(view.getByTestId('login-credential-submit'));
  await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
  return view;
}

describe('[mobile-workspace/import-entry-and-paging] 移动端分步分页导入', () => {
  it('[mobile-workspace/import-entry-order] 从会话 Tab 打开 sheet，分页加载并导入后打开会话', async () => {
    const relay = importRelay();
    const view = await renderLoggedIn(relay);

    expect(
      within(view.getByTestId('tab-app-bar'))
        .getAllByRole('button')
        .map((node) => node.props.accessibilityLabel),
    ).toEqual(['处理文件', '新建会话', '导入 CLI 会话']);

    await fireEvent.press(view.getByTestId('import-sessions'));
    await waitFor(() => expect(view.getByTestId('import-session-sheet')).toBeTruthy());
    expect(view.getByTestId('import-new-session-hint')).toBeTruthy();
    expect(view.getByText(/不占用原 CLI 会话/)).toBeTruthy();
    expect(view.getByTestId('import-agent-claude')).toBeTruthy();
    expect(view.getByTestId('import-agent-kimi').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(view.queryByText('1.0.0')).toBeNull();
    expect(view.queryByText('0.1.0')).toBeNull();
    expect(view.getByText('暂不支持导入此 CLI 的会话')).toBeTruthy();
    expect(view.queryByTestId('confirm-import-session')).toBeNull();

    await fireEvent.press(view.getByTestId('import-agent-claude'));
    await waitFor(() => expect(view.getByTestId('import-project-native-project')).toBeTruthy());
    expect(view.queryByTestId('confirm-import-session')).toBeNull();
    await fireEvent.press(view.getByTestId('import-project-native-project'));
    await waitFor(() => expect(view.getByTestId('import-session-native-00')).toBeTruthy());
    expect(view.getByTestId('confirm-import-session')).toBeTruthy();
    expect(view.getByTestId('import-session-native-00').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(view.queryByTestId('import-session-native-20')).toBeNull();
    expect(view.queryByTestId('import-sessions-more')).toBeNull();

    await fireEvent.press(view.getByTestId('import-session-native-01'));
    await fireEvent.press(view.getByTestId('confirm-import-session'));
    await waitFor(() =>
      expect(relay.request).toHaveBeenCalledWith(
        'import_session',
        {
          agentId: 'claude',
          projectKey: 'native-project',
          nativeSessionId: 'native-01',
        },
        { timeout: 60_000 },
      ),
    );
    await waitFor(() => expect(view.getByTestId('session-screen')).toBeTruthy());
    expect(view.queryByTestId('import-session-sheet')).toBeNull();
  });

  it('滚动接近底部自动加载下一页', async () => {
    const relay = importRelay();
    const view = await renderLoggedIn(relay);

    await fireEvent.press(view.getByTestId('import-sessions'));
    await waitFor(() => expect(view.getByTestId('import-session-sheet')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-agent-claude'));
    await waitFor(() => expect(view.getByTestId('import-project-native-project')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-project-native-project'));
    await waitFor(() => expect(view.getByTestId('import-session-native-00')).toBeTruthy());
    expect(view.queryByTestId('import-session-native-20')).toBeNull();
    expect(view.queryByTestId('import-sessions-more')).toBeNull();

    await fireEvent.scroll(view.getByTestId('import-sessions-list'), {
      nativeEvent: {
        contentOffset: { x: 0, y: 900 },
        contentSize: { width: 360, height: 1000 },
        layoutMeasurement: { width: 360, height: 600 },
      },
    });

    await waitFor(() => expect(view.getByTestId('import-session-native-20')).toBeTruthy());
    expect(relay.request).toHaveBeenCalledWith(
      'list_import_sessions',
      expect.objectContaining({ cursor: '20' }),
      undefined,
    );
  });

  it('项目列表滚动接近底部自动加载下一页', async () => {
    const projects = Array.from({ length: 25 }, (_, index) => ({
      ...importProjects[0]!,
      key: `native-project-${index}`,
      name: `项目 ${index}`,
      path: `/native/${index}`,
    }));
    const relay = importRelay({ projects });
    const view = await renderLoggedIn(relay);

    await fireEvent.press(view.getByTestId('import-sessions'));
    await waitFor(() => expect(view.getByTestId('import-session-sheet')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-agent-claude'));
    await waitFor(() => expect(view.getByTestId('import-project-native-project-0')).toBeTruthy());
    expect(view.queryByTestId('import-project-native-project-20')).toBeNull();
    expect(view.queryByTestId('import-projects-more')).toBeNull();

    await fireEvent.scroll(view.getByTestId('import-projects-list'), {
      nativeEvent: {
        contentOffset: { x: 0, y: 900 },
        contentSize: { width: 360, height: 1000 },
        layoutMeasurement: { width: 360, height: 600 },
      },
    });

    await waitFor(() =>
      expect(view.getByTestId('import-project-native-project-20')).toBeTruthy(),
    );
    expect(relay.request).toHaveBeenCalledWith(
      'list_import_projects',
      expect.objectContaining({ cursor: '20' }),
      undefined,
    );
  });

  it('导入失败保留 sheet 并展示错误', async () => {
    const relay = importRelay({ failImport: true });
    const view = await renderLoggedIn(relay);

    await fireEvent.press(view.getByTestId('import-sessions'));
    await waitFor(() => expect(view.getByTestId('import-session-sheet')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-agent-claude'));
    await waitFor(() => expect(view.getByTestId('import-project-native-project')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-project-native-project'));
    await waitFor(() => expect(view.getByTestId('import-session-native-01')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-session-native-01'));
    await fireEvent.press(view.getByTestId('confirm-import-session'));

    await waitFor(() =>
      expect(view.getByTestId('import-sheet-submit-error-notice')).toBeTruthy(),
    );
    expect(view.getByTestId('import-session-sheet')).toBeTruthy();
  });

  it('[file-inbox/project] 文件处理展示项目会话并允许新建，不提供本机记录导入', async () => {
    const relay = importRelay({
      registeredProject: {
        ...project,
        name: '文件处理',
        path: '/Users/me/AgentGo/Inbox',
        isGit: false,
        currentBranch: '',
        branchCount: 0,
      },
    });
    const view = await renderLoggedIn(relay);
    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    const row = await view.findByTestId('project-row-project-1');
    expect(within(row).getByText('文件处理')).toBeTruthy();
    await fireEvent.press(row);
    await view.findByTestId('project-session-session-1');
    expect(relay.request).toHaveBeenCalledWith(
      'list_project_sessions',
      { projectId: 'project-1' },
      undefined,
    );
    expect(view.queryByTestId('import-project-sessions')).toBeNull();
    expect(view.queryByTestId('project-tab-refs')).toBeNull();
    await fireEvent.press(view.getByTestId('project-new-session'));
    await view.findByText('每个会话使用独立的文件夹');
    await fireEvent.press(view.getByTestId('project-create-session'));
    expect(relay.request).toHaveBeenCalledWith(
      'create_project_session',
      expect.objectContaining({ projectId: 'project-1', syncWorktree: false }),
      undefined,
    );
    expect(await view.findByTestId('app-bar-project')).toHaveTextContent('文件处理');
  });

  it('项目列表只有添加入口，项目详情导入当前项目的会话', async () => {
    const relay = importRelay({
      projects: [
        {
          ...importProjects[0]!,
          registeredProjectId: 'project-1',
          sessionCount: 25,
        },
      ],
    });
    const view = await renderLoggedIn(relay);
    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());
    const appBar = view.getByTestId('tab-app-bar');
    expect(within(appBar).queryByTestId('import-projects')).toBeNull();
    expect(within(appBar).getByTestId('add-project')).toBeTruthy();

    await fireEvent.press(view.getByTestId('project-row-project-1'));
    await waitFor(() => expect(view.getByTestId('projects-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-project-sessions'));
    await waitFor(() => expect(view.getByTestId('import-session-sheet')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-agent-claude'));

    await waitFor(() => expect(view.getByTestId('import-session-native-01')).toBeTruthy());
    expect(relay.request).toHaveBeenCalledWith(
      'list_import_projects',
      expect.objectContaining({ registeredProjectId: 'project-1' }),
      undefined,
    );
    expect(view.queryByTestId('import-projects-list')).toBeNull();
    expect(view.getByText(/第 2 步 \/ 2/)).toBeTruthy();
  });

  it('服务端未按项目过滤时仍校验登记项目并翻页查找', async () => {
    const matching = {
      ...importProjects[0]!,
      key: 'native-project-current',
      registeredProjectId: 'project-1',
    };
    const others = Array.from({ length: 25 }, (_, index) => ({
      ...importProjects[0]!,
      key: `other-${index}`,
      registeredProjectId: `other-project-${index}`,
    }));
    const relay = importRelay({
      projects: [...others, matching],
      ignoreProjectFilter: true,
    });
    const view = await renderLoggedIn(relay);
    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('project-row-project-1'));
    await waitFor(() => expect(view.getByTestId('projects-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-project-sessions'));
    await waitFor(() => expect(view.getByTestId('import-session-sheet')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-agent-claude'));

    await waitFor(() => expect(view.getByTestId('import-session-native-01')).toBeTruthy());
    expect(relay.request).toHaveBeenCalledWith(
      'list_import_sessions',
      expect.objectContaining({ projectKey: 'native-project-current' }),
      undefined,
    );
    expect(relay.request).toHaveBeenCalledWith(
      'list_import_projects',
      expect.objectContaining({ cursor: '20' }),
      undefined,
    );
  });

  it('项目详情的当前项目没有原生会话时可返回更换 Agent', async () => {
    const relay = importRelay({ projects: [] });
    const view = await renderLoggedIn(relay);
    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('project-row-project-1'));
    await waitFor(() => expect(view.getByTestId('projects-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-project-sessions'));
    await waitFor(() => expect(view.getByTestId('import-session-sheet')).toBeTruthy());
    await fireEvent.press(view.getByTestId('import-agent-claude'));

    await waitFor(() =>
      expect(view.getByTestId('import-no-project-sessions')).toBeTruthy(),
    );
    expect(view.queryByTestId('import-projects-list')).toBeNull();
    await fireEvent.press(view.getByTestId('import-sheet-back'));
    expect(view.getByTestId('import-agent-claude')).toBeTruthy();
  });
});
