import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { AppState, BackHandler, Linking } from 'react-native';
import { Code, ConnectError } from '@connectrpc/connect';
import { create, toBinary } from '@bufbuild/protobuf';
import type { GenMessage } from '@bufbuild/protobuf/codegenv2';
import {
  RefreshReplySchema,
  ServerErrorCode,
  ServerErrorDetailSchema,
  SessionTokensSchema,
} from '@agentgo/proto/server';
import type { ServerAuth, ServerClients } from '@agentgo/client/server';
import { fetch as expoFetch } from 'expo/fetch';
import appConfig from '../../app.json';
import type { MobileRelayClient, MobileRelayOptions } from '../platform/relay';
import { appLog } from '../platform/logging/index.js';

function businessError(code: ServerErrorCode, message: string): ConnectError {
  return new ConnectError(message, Code.Unknown, undefined, [
    {
      desc: ServerErrorDetailSchema,
      value: create(ServerErrorDetailSchema, { code, message }),
    },
  ]);
}

function grpcUnary<T extends { $typeName: string }>(schema: GenMessage<T>, message: T): Response {
  const encoder = new TextEncoder();
  const data = toBinary(schema, message);
  const frame = new Uint8Array(5 + data.length);
  new DataView(frame.buffer).setUint32(1, data.length);
  frame.set(data, 5);
  const trailerText = 'grpc-status: 0\r\n';
  const trailerBytes = encoder.encode(trailerText);
  const trailer = new Uint8Array(5 + trailerBytes.length);
  trailer[0] = 0x80;
  new DataView(trailer.buffer).setUint32(1, trailerBytes.length);
  trailer.set(trailerBytes, 5);
  const body = new Uint8Array(frame.length + trailer.length);
  body.set(frame);
  body.set(trailer, frame.length);
  return new Response(body as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': 'application/grpc-web+proto' },
  });
}

function refreshResponse(access: string, refresh: string): Response {
  return grpcUnary(
    RefreshReplySchema,
    create(RefreshReplySchema, {
      tokens: create(SessionTokensSchema, {
        accessToken: access,
        refreshToken: refresh,
        accessExpiresAt: BigInt(Date.now() + 15 * 60_000),
        refreshExpiresAt: BigInt(Date.now() + 30 * 24 * 60 * 60_000),
      }),
    }),
  );
}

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
import { clearState, loadState, newState, saveState } from '../platform/storage';
import { loadDeviceId } from '../platform/device-id.js';

const PAIRING_KEY = `${'A'.repeat(43)}=`;
const ENCODED_PAIRING_KEY = `${'A'.repeat(43)}%3D`;
const LOGIN_PAYLOAD = `agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=secret-1&key=${ENCODED_PAIRING_KEY}`;
const EXPIRED_PAYLOAD = `agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=expired-1&key=${ENCODED_PAIRING_KEY}`;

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

const session = {
  id: 'session-1',
  agentId: 'claude',
  status: 'completed',
  title: 'Demo session',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 2,
  lastSeq: 1,
  projectId: 'project-1',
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

const provider = {
  providerId: 'anthropic',
  name: 'Anthropic',
  endpoints: [{ protocol: 'anthropic_messages', baseUrl: 'https://api.example.com' }],
  models: ['claude-sonnet-5'],
};

const usageStats = {
  buckets: [
    {
      start: 1_700_000_000_000,
      inputCachedTokens: 60,
      inputUncachedTokens: 40,
      outputTokens: 10,
      turnCount: 1,
      modelRequestCount: 1,
    },
  ],
  totals: {
    inputCachedTokens: 60,
    inputUncachedTokens: 40,
    outputTokens: 10,
    turnCount: 1,
    modelRequestCount: 1,
    turnsWithUsage: 1,
  },
  agents: [{ id: 'claude', name: 'Claude Code' }],
  providers: [{ id: 'anthropic', name: 'Anthropic' }],
  models: [{ id: 'claude-sonnet-5', name: 'claude-sonnet-5' }],
};

function navigationRelay(overrides: Record<string, unknown> = {}): MobileRelayClient {
  return {
    connect: jest.fn(async () => undefined),
    request: jest.fn(async (method: string) => {
      if (method in overrides) return overrides[method];
      switch (method) {
        case 'list_sessions':
          return { sessions: [session] };
        case 'get_session':
          return { session };
        case 'list_projects':
          return { projects: [project] };
        case 'get_project':
          return { project };
        case 'list_project_sessions':
          return { sessions: [] };
        case 'list_branches':
          return { branches: [] };
        case 'list_worktrees':
          return { worktrees: [] };
        case 'list_agents':
        case 'detect_agents':
          return { agents: [agent] };
        case 'list_models':
          return { models: [] };
        case 'list_providers':
          return { providers: [provider] };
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
        case 'get_usage_stats':
          return usageStats;
        default:
          return {};
      }
    }),
    subscribeSession: jest.fn(),
    unsubscribeSession: jest.fn(),
    listSessionEvents: jest.fn(async () => ({ events: [], lastSeq: 0, firstSeq: 0 })),
    close: jest.fn(),
  } as unknown as MobileRelayClient;
}

function serverLogin() {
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
  const listComputers = jest.fn(async () => ({
    computers: [{ computerId: 1n, name: 'Desktop', online: true }],
  }));
  const createServer = jest.fn(
    () =>
      ({
        mobile: { redeemLoginCredential, listComputers },
      }) as unknown as ServerClients,
  );
  return { createServer, redeemLoginCredential, listComputers };
}

async function renderLoggedIn(
  relay: MobileRelayClient = navigationRelay(),
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient,
): Promise<{
  view: Awaited<ReturnType<typeof render>>;
  createServer: jest.Mock;
  redeemLoginCredential: jest.Mock;
  listComputers: jest.Mock;
}> {
  await clearState();
  const server = serverLogin();
  const view = await render(
    <App createServer={server.createServer} createRelay={createRelay ?? (() => relay)} />,
  );
  await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('login-credential'), LOGIN_PAYLOAD);
  await fireEvent.press(view.getByTestId('login-credential-submit'));
  await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
  return { view, ...server };
}

async function openSettingsTab(view: Awaited<ReturnType<typeof render>>): Promise<void> {
  await fireEvent.press(view.getByTestId('bottom-tab-settings'));
  await waitFor(() => expect(view.getByTestId('settings-list-screen')).toBeTruthy());
}

function swipeEvent(pageX: number, timestamp: number, pageY = 300) {
  return { nativeEvent: { pageX, pageY, timestamp, touches: [{}] } };
}

/** 记录按下起点并模拟横向移动抢占 responder。 */
async function beginSwipe(
  view: Awaited<ReturnType<typeof render>>,
  startX = 5,
): Promise<void> {
  const layer = view.getByTestId('swipe-back');
  expect(
    await fireEvent(layer, 'startShouldSetResponderCapture', swipeEvent(startX, 0)),
  ).toBe(false);
  expect(
    await fireEvent(layer, 'moveShouldSetResponderCapture', swipeEvent(startX + 20, 20)),
  ).toBe(true);
  await fireEvent(layer, 'responderGrant', swipeEvent(startX + 20, 20));
}

async function finishSwipe(
  view: Awaited<ReturnType<typeof render>>,
  pageX: number,
  timestamp: number,
): Promise<void> {
  const layer = view.getByTestId('swipe-back');
  await fireEvent(layer, 'responderMove', swipeEvent(pageX, timestamp));
  await fireEvent(layer, 'responderRelease', swipeEvent(pageX, timestamp + 20));
}

describe('[mobile-privacy/policy] iOS 隐私和支持', () => {
  it('未登录也能查看公开政策与支持，不使用配对地址', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    try {
      const view = await render(<App />);
      await waitFor(() => expect(view.getByTestId('open-privacy')).toBeTruthy());
      await fireEvent.press(view.getByTestId('open-privacy'));
      await fireEvent.press(view.getByTestId('open-terms'));
      expect(open).toHaveBeenCalledWith(expect.stringMatching(/\/docs\/(en\/)?terms\.html$/));
      await fireEvent.press(view.getByTestId('open-support'));
      expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/[^/]+\/docs\/(en\/)?privacy\.html$/));
      expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/[^/]+\/docs\/(en\/)?support\.html$/));
    } finally {
      open.mockRestore();
    }
  });

  it('已配对也可查看政策', async () => {
    const { view } = await renderLoggedIn();
    await openSettingsTab(view);
    await fireEvent.press(view.getByTestId('settings-item-privacy'));
    expect(view.getByTestId('open-privacy')).toBeTruthy();
  });
});

describe('[mobile-remote-access/login-required] App 登录门禁', () => {
  it('没有本地令牌时只显示登录页', async () => {
    const view = await render(<App />);
    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    expect(view.queryByTestId('computers-screen')).toBeNull();
    expect(view.queryByTestId('sessions-screen')).toBeNull();
    expect(view.queryByTestId('bottom-nav')).toBeNull();
  });
});

describe('[mobile-remote-access/login-credential] App 凭证登录', () => {
  it('兑换凭证并保存服务器地址、令牌与自动绑定的电脑', async () => {
    const { view, createServer, redeemLoginCredential } = await renderLoggedIn();
    expect(view.getByTestId('bottom-nav')).toBeTruthy();

    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('bottom-tab-sessions'));
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());

    expect(createServer.mock.calls[0]).toEqual(['http://localhost:8080', undefined]);
    expect(createServer).toHaveBeenCalledWith(
      'http://localhost:8080',
      expect.objectContaining({ getAccessToken: expect.any(Function) }),
    );
    expect(redeemLoginCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        credential: 'secret-1',
        deviceId: expect.any(String),
        deviceName: expect.stringContaining(' · '),
      }),
    );
    const saved = await loadState();
    expect(saved).toMatchObject({
      serverUrl: 'http://localhost:8080',
      accessToken: 'token-1',
      refreshToken: 'refresh-1',
      email: 'me@example.com',
      name: 'Me',
      activeComputerId: '1',
    });
    expect(saved?.computers).toEqual([
      { id: '1', name: 'Desktop', pairingKey: PAIRING_KEY, online: true },
    ]);
  });

  it('服务端拒绝过期或已使用的凭证时显示可操作错误', async () => {
    const redeemLoginCredential = jest.fn(async () => {
      throw businessError(ServerErrorCode.LOGIN_CREDENTIAL_INVALID, 'login credential is invalid or expired');
    });
    const createServer = jest.fn(
      () => ({ mobile: { redeemLoginCredential } }) as unknown as ServerClients,
    );
    const view = await render(<App createServer={createServer} />);
    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('login-credential'), EXPIRED_PAYLOAD);
    await fireEvent.press(view.getByTestId('login-credential-submit'));
    await waitFor(() =>
      expect(view.getByTestId('login-error')).toHaveTextContent(/登录凭证无效或已过期/),
    );
    expect(view.getByTestId('login-screen')).toBeTruthy();
  });

  it('格式错误的凭证不发起兑换请求', async () => {
    const createServer = jest.fn();
    const view = await render(<App createServer={createServer} />);
    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('login-credential'), 'not-a-credential');
    await fireEvent.press(view.getByTestId('login-credential-submit'));
    await waitFor(() =>
      expect(view.getByTestId('login-error')).toHaveTextContent(/登录凭证格式不正确/),
    );
    expect(createServer).not.toHaveBeenCalled();
    expect(view.getByTestId('login-screen')).toBeTruthy();
  });
});

describe('[mobile-remote-access/relay-error-single-surface] 连接错误全局横幅', () => {
  it('只显示一条可读横幅，重连成功后清除', async () => {
    let captured: MobileRelayOptions | null = null;
    const relay = {
      ...navigationRelay(),
      connect: jest.fn(async () => {
        throw new Error(
          '[unknown] fetch failed: java.net.ConnectException: Failed to connect to /192.168.10.20:54823',
        );
      }),
    } as unknown as MobileRelayClient;

    const { view } = await renderLoggedIn(relay, (options) => {
      captured = options;
      return relay;
    });

    await waitFor(() => expect(view.getByTestId('app-error')).toBeTruthy());
    expect(view.getAllByTestId('app-error')).toHaveLength(1);
    expect(view.getByTestId('app-error')).toHaveTextContent(/无法连接到服务器/);
    expect(view.queryByTestId('sessions-error')).toBeNull();

    expect(captured).not.toBeNull();
    await act(async () => {
      captured?.onConnected?.();
    });

    await waitFor(() => expect(view.queryByTestId('app-error')).toBeNull());
  });
});

describe('[mobile-remote-access/foreground-refresh-fresh] 回前台刷新策略', () => {
  function captureAppState(): {
    listeners: Array<(status: string) => void>;
    restore: () => void;
  } {
    const mock = AppState.addEventListener as unknown as jest.Mock;
    const original = mock.getMockImplementation() as
      | ((type: string, handler: (status: string) => void) => { remove(): void })
      | undefined;
    const listeners: Array<(status: string) => void> = [];
    mock.mockImplementation((_type: string, handler: (status: string) => void) => {
      listeners.push(handler);
      return {
        remove: () => {
          const index = listeners.indexOf(handler);
          if (index >= 0) listeners.splice(index, 1);
        },
      };
    });
    return { listeners, restore: () => mock.mockImplementation(original) };
  }

  it('access 仍有效时回到前台不发起 Refresh 轮换', async () => {
    const appState = captureAppState();
    const info = jest.spyOn(appLog, 'info').mockImplementation(() => undefined);
    try {
      const { createServer } = await renderLoggedIn();
      const auth = createServer.mock.calls
        .map((call) => call[1] as ServerAuth | undefined)
        .find((candidate): candidate is ServerAuth => candidate !== undefined);
      expect(auth).toBeDefined();
      const refresh = jest.spyOn(auth as ServerAuth, 'refresh');
      const getAccessToken = jest.spyOn(auth as ServerAuth, 'getAccessToken');

      await act(async () => {
        for (const listener of [...appState.listeners]) listener('active');
      });

      expect(getAccessToken).toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalledWith('token_refreshed', expect.anything());
      const saved = await loadState();
      expect(saved).toMatchObject({ accessToken: 'token-1', refreshToken: 'refresh-1' });
    } finally {
      appState.restore();
      info.mockRestore();
    }
  });

  it('access 临近过期时回到前台才刷新并持久化新令牌', async () => {
    const appState = captureAppState();
    const info = jest.spyOn(appLog, 'info').mockImplementation(() => undefined);
    const fetchMock = expoFetch as unknown as jest.Mock;
    const base = newState('http://localhost:8080', await loadDeviceId());
    await clearState();
    await saveState({
      ...base,
      accessToken: 'token-1',
      refreshToken: 'refresh-1',
      accessExpiresAt: Date.now() - 1,
      refreshExpiresAt: Date.now() + 30 * 24 * 60 * 60_000,
      computers: [{ id: '1', name: 'Desktop', pairingKey: PAIRING_KEY, online: true }],
      activeComputerId: '1',
    });
    const listComputers = jest.fn(async () => ({
      computers: [{ computerId: 1n, name: 'Desktop', online: true }],
    }));
    const listPairedDevices = jest.fn(async () => ({
      devices: [{ deviceId: base.deviceId }],
    }));
    const createServer = jest.fn(
      () => ({ mobile: { listComputers, listPairedDevices } }) as unknown as ServerClients,
    );
    try {
      fetchMock.mockImplementation(async (input: unknown) => {
        const url = String(input);
        if (url.endsWith('/server.AuthService/Refresh')) {
          return refreshResponse('token-2', 'refresh-2');
        }
        throw new Error(`unexpected fetch ${url}`);
      });
      const view = await render(
        <App createServer={createServer} createRelay={() => navigationRelay()} />,
      );
      await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());

      await act(async () => {
        for (const listener of [...appState.listeners]) listener('active');
      });

      await waitFor(() => {
        expect(info).toHaveBeenCalledWith(
          'token_refreshed',
          expect.objectContaining({ accessExpiresAt: expect.any(Number) }),
        );
      });
      await waitFor(async () => {
        const saved = await loadState();
        expect(saved?.accessToken).toBe('token-2');
        expect(saved?.refreshToken).toBe('refresh-2');
      });
    } finally {
      appState.restore();
      info.mockRestore();
      fetchMock.mockReset();
    }
  });
});

describe('[mobile-workspace/five-nav] App 底部导航与页面层级', () => {
  it('五个一级入口、列表进入详情、详情隐藏底部导航', async () => {
    const { view } = await renderLoggedIn();
    const tabs = ['sessions', 'projects', 'models', 'stats', 'settings'];
    expect(
      tabs.map((tab) => view.getByTestId(`bottom-tab-${tab}`).props.accessibilityLabel),
    ).toEqual(['会话', '项目', '模型', '统计', '设置']);

    await view.findByTestId('session-row-session-1');
    await fireEvent.press(view.getByTestId('session-row-session-1'));    await waitFor(() => expect(view.getByTestId('session-screen')).toBeTruthy());
    expect(view.queryByTestId('bottom-nav')).toBeNull();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
    expect(view.getByTestId('bottom-nav')).toBeTruthy();

    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await view.findByTestId('project-row-project-1');
    await fireEvent.press(view.getByTestId('project-row-project-1'));
    await waitFor(() => expect(view.getByTestId('projects-screen')).toBeTruthy());
    expect(view.queryByTestId('bottom-nav')).toBeNull();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('bottom-tab-models'));
    await view.findByTestId('provider-row-anthropic');
    await fireEvent.press(view.getByTestId('provider-row-anthropic'));
    await waitFor(() => expect(view.getByTestId('provider-detail-screen')).toBeTruthy());
    expect(view.queryByTestId('bottom-nav')).toBeNull();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('provider-list-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('bottom-tab-stats'));
    await waitFor(() => expect(view.getByTestId('stats-screen')).toBeTruthy());
    expect(view.getByTestId('bottom-nav')).toBeTruthy();
  });

  it('[mobile-workspace/tab-appbar-layout] 一级页面显示共享 AppBar', async () => {
    const { view } = await renderLoggedIn();
    expect(view.getByTestId('tab-app-bar')).toBeTruthy();
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('会话');
    expect(within(view.getByTestId('tab-app-bar')).getByTestId('new-session')).toBeTruthy();

    const roots = [
      ['projects', '项目', 'project-list-screen'],
      ['models', '模型', 'provider-list-screen'],
      ['stats', '统计', 'stats-screen'],
      ['settings', '设置', 'settings-list-screen'],
    ] as const;
    for (const [tab, title, screenTestId] of roots) {
      await fireEvent.press(view.getByTestId(`bottom-tab-${tab}`));
      await waitFor(() => expect(view.getByTestId(screenTestId)).toBeTruthy());
      expect(view.getByTestId('tab-app-bar')).toBeTruthy();
      expect(view.getByTestId('app-bar-title')).toHaveTextContent(title);
      expect(view.queryByTestId('new-session')).toBeNull();
      expect(view.getByTestId('bottom-nav')).toBeTruthy();
    }
  });

  it('[mobile-workspace/appbar-sync-indicator] 页面网络刷新期间共享栏显示指示', async () => {
    let resolveProjects!: (value: unknown) => void;
    const pendingProjects = new Promise((resolve) => {
      resolveProjects = resolve;
    });
    const relay = navigationRelay({ list_projects: pendingProjects });
    const { view } = await renderLoggedIn(relay);

    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());
    expect(
      within(view.getByTestId('tab-app-bar')).getByTestId('app-bar-loading-center'),
    ).toBeTruthy();

    await act(async () => {
      resolveProjects({ projects: [project] });
    });
    await waitFor(() => expect(view.queryByTestId('app-bar-loading-center')).toBeNull());
  });

  it('[mobile-workspace/tab-appbar-detail] 二级页面不使用共享栏', async () => {
    const { view } = await renderLoggedIn();
    await openSettingsTab(view);
    await fireEvent.press(view.getByTestId('settings-item-general'));
    await waitFor(() =>
      expect(view.getByTestId('app-bar-title')).toHaveTextContent('设置 · 通用'),
    );
    expect(view.queryByTestId('tab-app-bar')).toBeNull();
  });

  it('[mobile-workspace/tab-appbar-actions] 会话新建入口位于共享栏右侧', async () => {
    const { view } = await renderLoggedIn();
    const appBar = view.getByTestId('tab-app-bar');
    expect(within(appBar).getByTestId('file-inbox')).toBeTruthy();
    expect(within(appBar).getByTestId('new-session')).toBeTruthy();
    await waitFor(() =>
      expect(view.getByTestId('new-session').props.accessibilityState).toMatchObject({
        disabled: false,
      }),
    );

    await fireEvent.press(view.getByTestId('new-session'));
    await view.findByText('新聊天');
    await fireEvent.press(view.getByTestId('project-session-cancel'));
  });

  it('[mobile-workspace/session-list-new-session] 无项目时新建入口禁用', async () => {
    const relay = navigationRelay({ list_projects: { projects: [] } });
    const { view } = await renderLoggedIn(relay);
    await waitFor(() =>
      expect(view.getByTestId('new-session').props.accessibilityState).toMatchObject({
        disabled: true,
      }),
    );
    await fireEvent.press(view.getByTestId('new-session'));
    expect(view.queryByTestId('project-session-dialog')).toBeNull();
    await fireEvent.press(view.getByTestId('file-inbox'));
    expect(await view.findByTestId('inbox-add')).toBeTruthy();
    await fireEvent.press(view.getByTestId('inbox-close'));
  });

  it('[mobile-workspace/add-project] 项目页从电脑目录逐层选择并添加项目', async () => {
    const base = navigationRelay();
    const request = jest.fn(
      async (method: string, params: Record<string, unknown>) => {
        if (method === 'browse_dirs') {
          if (params.path === '/Users/me/demo') {
            return {
              path: '/Users/me/demo',
              parent: '/Users/me',
              dirs: [],
            };
          }
          return {
            path: '/Users/me',
            parent: '/Users',
            dirs: [{ name: 'demo', path: '/Users/me/demo' }],
          };
        }
        if (method === 'add_project') {
          return {
            project: {
              ...project,
              id: 'project-2',
              name: 'demo',
              path: '/Users/me/demo',
              isGit: false,
              sessionCount: 0,
              branchCount: 0,
              worktreeCount: 0,
            },
          };
        }
        return (base.request as jest.Mock)(method, params);
      },
    );
    const relay = { ...base, request } as unknown as MobileRelayClient;

    const { view } = await renderLoggedIn(relay);
    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await view.findByTestId('project-row-project-1');
    await fireEvent.press(view.getByTestId('add-project'));

    await view.findByTestId('add-project-dir-demo');
    expect(view.getByTestId('add-project-path')).toHaveTextContent('/Users/me');
    expect(view.getByTestId('add-project-up')).toBeTruthy();

    await fireEvent.press(view.getByTestId('add-project-dir-demo'));
    await waitFor(() =>
      expect(view.getByTestId('add-project-path')).toHaveTextContent('/Users/me/demo'),
    );
    expect(view.queryByTestId('add-project-up')).toBeTruthy();
    expect(view.getByText('没有可进入的子目录，可直接选择当前目录。')).toBeTruthy();

    await fireEvent.press(view.getByTestId('add-project-confirm'));
    await waitFor(() => expect(view.queryByTestId('add-project-path')).toBeNull());
    expect(request).toHaveBeenCalledWith('add_project', { path: '/Users/me/demo' }, undefined);
  });

  it('设置列表七项，Agent 进入二级列表与三级详情', async () => {
    const { view } = await renderLoggedIn();
    await openSettingsTab(view);
    for (const item of ['general', 'user', 'computer', 'agents', 'storage', 'help', 'about']) {
      expect(view.getByTestId(`settings-item-${item}`)).toBeTruthy();
    }

    await fireEvent.press(view.getByTestId('settings-item-general'));
    await waitFor(() => expect(view.getByTestId('settings-screen')).toBeTruthy());
    expect(view.getByText('设置 · 通用')).toBeTruthy();
    expect(view.queryByTestId('bottom-nav')).toBeNull();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('settings-list-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('settings-item-help'));
    await waitFor(() => expect(view.getByTestId('settings-screen')).toBeTruthy());
    expect(view.getByText('设置 · 帮助与反馈')).toBeTruthy();
    expect(view.getByTestId('help-send-mail')).toBeTruthy();
    expect(view.getByText('dev@agentgo.club')).toBeTruthy();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('settings-list-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('settings-item-agents'));
    await waitFor(() => expect(view.getByTestId('agent-list-screen')).toBeTruthy());
    expect(view.queryByTestId('bottom-nav')).toBeNull();
    await view.findByTestId('agent-row-claude');
    await fireEvent.press(view.getByTestId('agent-row-claude'));
    await waitFor(() => expect(view.getByTestId('agent-detail-screen')).toBeTruthy());
    expect(view.getByTestId('agent-claude')).toBeTruthy();
    expect(view.queryByTestId('bottom-nav')).toBeNull();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('agent-list-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('settings-list-screen')).toBeTruthy());
    expect(view.getByTestId('bottom-nav')).toBeTruthy();
  });

  it('从项目详情进入会话后返回项目详情', async () => {
    const relay = navigationRelay({
      list_project_sessions: { sessions: [session] },
    });
    const { view } = await renderLoggedIn(relay);
    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await view.findByTestId('project-row-project-1');
    await fireEvent.press(view.getByTestId('project-row-project-1'));
    await view.findByTestId('project-session-session-1');
    await fireEvent.press(view.getByTestId('project-session-session-1'));
    await waitFor(() => expect(view.getByTestId('session-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('projects-screen')).toBeTruthy());
    expect(view.queryByTestId('bottom-nav')).toBeNull();
  });

  it('系统返回逐级回退，根页面放行', async () => {
    const handlers: Array<(event?: unknown) => boolean | undefined> = [];
    const spy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      const wrapped = handler as (event?: unknown) => boolean | undefined;
      handlers.push(wrapped);
      return {
        remove: () => {
          const index = handlers.indexOf(wrapped);
          if (index >= 0) handlers.splice(index, 1);
        },
      };
    });
    try {
      const { view } = await renderLoggedIn();
      await fireEvent.press(view.getByTestId('bottom-tab-projects'));
      await view.findByTestId('project-row-project-1');
      await fireEvent.press(view.getByTestId('project-row-project-1'));
      await waitFor(() => expect(view.getByTestId('projects-screen')).toBeTruthy());
      let consumed = false;
      await act(async () => {
        consumed = handlers[handlers.length - 1]?.() ?? false;
      });
      expect(consumed).toBe(true);
      await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());
      expect(handlers[handlers.length - 1]?.()).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('[mobile-workspace/swipe-back-follow] App 手势返回', () => {
  it('项目详情右滑返回项目列表', async () => {
    const { view } = await renderLoggedIn();
    await fireEvent.press(view.getByTestId('bottom-tab-projects'));
    await view.findByTestId('project-row-project-1');
    await fireEvent.press(view.getByTestId('project-row-project-1'));
    await waitFor(() => expect(view.getByTestId('projects-screen')).toBeTruthy());

    await beginSwipe(view);
    // 下层只渲染静态占位，不挂载第二份真实页面。
    expect(view.getByTestId('projects-screen')).toBeTruthy();
    expect(view.getByTestId('swipe-underlay-placeholder')).toBeTruthy();
    expect(view.queryByTestId('project-list-screen')).toBeNull();
    await finishSwipe(view, 600, 200);

    await waitFor(() => expect(view.queryByTestId('projects-screen')).toBeNull());
    await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());
  });

  it('会话详情右滑返回会话列表', async () => {
    const { view } = await renderLoggedIn();
    await view.findByTestId('session-row-session-1');
    await fireEvent.press(view.getByTestId('session-row-session-1'));
    await waitFor(() => expect(view.getByTestId('session-screen')).toBeTruthy());

    await beginSwipe(view);
    expect(view.getByTestId('session-screen')).toBeTruthy();
    expect(view.getByTestId('swipe-underlay-placeholder')).toBeTruthy();
    expect(view.queryByTestId('sessions-screen')).toBeNull();
    await finishSwipe(view, 600, 200);

    await waitFor(() => expect(view.queryByTestId('session-screen')).toBeNull());
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
  });

  it('手势预览不产生额外请求或会话订阅', async () => {
    const relay = navigationRelay();
    const { view } = await renderLoggedIn(relay);
    await view.findByTestId('session-row-session-1');
    await fireEvent.press(view.getByTestId('session-row-session-1'));
    await waitFor(() => expect(view.getByTestId('session-screen')).toBeTruthy());
    const requestCalls = (relay.request as jest.Mock).mock.calls.length;
    const subscribeCalls = (relay.subscribeSession as jest.Mock).mock.calls.length;

    await beginSwipe(view);
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.getByTestId('swipe-underlay-placeholder')).toBeTruthy();
    expect((relay.request as jest.Mock).mock.calls.length).toBe(requestCalls);
    expect((relay.subscribeSession as jest.Mock).mock.calls.length).toBe(subscribeCalls);
    await finishSwipe(view, 40, 220);
    await waitFor(() => expect(view.queryByTestId('swipe-underlay-placeholder')).toBeNull());
  });

  it('手势取消后原页面的 relay 事件监听仍然有效', async () => {
    const relay = navigationRelay();
    let captured: MobileRelayOptions | null = null;
    const createRelay = (options: MobileRelayOptions): MobileRelayClient => {
      captured = options;
      return relay;
    };
    let listCalls = 0;
    (relay.listSessionEvents as jest.Mock).mockImplementation(async () => {
      listCalls += 1;
      return {
        events: [],
        lastSeq: listCalls === 1 ? 1 : 2,
        firstSeq: 0,
      };
    });
    const { view } = await renderLoggedIn(relay, createRelay);
    await view.findByTestId('session-row-session-1');
    await fireEvent.press(view.getByTestId('session-row-session-1'));
    await waitFor(() => expect(view.getByTestId('session-screen')).toBeTruthy());
    await beginSwipe(view);
    await finishSwipe(view, 40, 220);
    await waitFor(() => expect(view.queryByTestId('swipe-underlay-placeholder')).toBeNull());

    const eventsBefore = (relay.listSessionEvents as jest.Mock).mock.calls.length;
    await act(async () => {
      captured?.onSessionEventsChanged?.({ sessionId: 'session-1', lastSeq: 2 });
    });
    await waitFor(() =>
      expect((relay.listSessionEvents as jest.Mock).mock.calls.length).toBeGreaterThan(
        eventsBefore,
      ),
    );
    expect(view.getByTestId('session-screen')).toBeTruthy();
  });
});

describe('[mobile-workspace/swipe-back-edge-neutral] 一级页面不响应手势', () => {
  it('根页面按下与移动均不抢占', async () => {
    const { view } = await renderLoggedIn();
    const layer = view.getByTestId('swipe-back');
    expect(
      await fireEvent(layer, 'startShouldSetResponderCapture', swipeEvent(5, 0)),
    ).toBe(false);
    expect(
      await fireEvent(layer, 'moveShouldSetResponderCapture', swipeEvent(40, 20)),
    ).toBe(false);
    expect(view.getByTestId('sessions-screen')).toBeTruthy();
  });
});

describe('[mobile-workspace/swipe-back-android-single-back] 手势期间消费系统返回', () => {
  it('手势进行中系统返回不回退，取消后只回退一级', async () => {
    const handlers: Array<(event?: unknown) => boolean | undefined> = [];
    const spy = jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, handler) => {
        const wrapped = handler as (event?: unknown) => boolean | undefined;
        handlers.push(wrapped);
        return {
          remove: () => {
            const index = handlers.indexOf(wrapped);
            if (index >= 0) handlers.splice(index, 1);
          },
        };
      });
    try {
      const { view } = await renderLoggedIn();
      await fireEvent.press(view.getByTestId('bottom-tab-projects'));
      await view.findByTestId('project-row-project-1');
      await fireEvent.press(view.getByTestId('project-row-project-1'));
      await waitFor(() => expect(view.getByTestId('projects-screen')).toBeTruthy());

      await beginSwipe(view);
      let consumed = false;
      await act(async () => {
        consumed = handlers[handlers.length - 1]?.() ?? false;
      });
      expect(consumed).toBe(true);
      expect(view.getByTestId('projects-screen')).toBeTruthy();

      await finishSwipe(view, 40, 220);
      await waitFor(() =>
        expect(view.getByTestId('swipe-underlay-placeholder')).toBeTruthy(),
      );
      // 回弹结束后下方占位卸载，系统返回恢复。
      await waitFor(() =>
        expect(view.queryByTestId('swipe-underlay-placeholder')).toBeNull(),
      );
      await act(async () => {
        consumed = handlers[handlers.length - 1]?.() ?? false;
      });
      expect(consumed).toBe(true);
      await waitFor(() => expect(view.getByTestId('project-list-screen')).toBeTruthy());
      expect(view.queryByTestId('projects-screen')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('[mobile-workspace/settings-groups] App 设置分组', () => {
  it('从列表进入分组内容，切换分组后内容与顶部标题同步', async () => {
    const { view } = await renderLoggedIn();
    await openSettingsTab(view);

    await fireEvent.press(view.getByTestId('settings-item-computer'));
    await waitFor(() => expect(view.getByTestId('settings-group-computer')).toBeTruthy());
    expect(view.getByTestId('computer-1')).toBeTruthy();
    expect(view.getByTestId('computer-current-1')).toHaveTextContent('当前');
    expect(view.getByText('设置 · 电脑')).toBeTruthy();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('settings-list-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('settings-item-storage'));
    await waitFor(() => expect(view.getByTestId('settings-group-storage')).toBeTruthy());
    await waitFor(() =>
      expect(view.getByTestId('usage-retention-value')).toHaveTextContent('永久'),
    );
    expect(view.getByText('设置 · 存储')).toBeTruthy();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('settings-list-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('settings-item-user'));
    await waitFor(() => expect(view.getByTestId('settings-group-user')).toBeTruthy());
    expect(view.getByTestId('settings-email')).toHaveTextContent('me@example.com');
    expect(view.getByText('设置 · 账户')).toBeTruthy();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('settings-list-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('settings-item-about'));
    expect(view.queryByTestId('update-settings-section')).toBeNull();
    await waitFor(() => expect(view.getByTestId('settings-group-about')).toBeTruthy());
    expect(view.getByText(`v${appConfig.expo.version}`)).toBeTruthy();
    expect(view.getByText('设置 · 关于')).toBeTruthy();
  });
});

describe('[mobile-workspace/settings-computer-switch] App 设置内切换电脑', () => {
  it('点击非当前电脑后切换并进入会话列表', async () => {
    const { view, redeemLoginCredential } = await renderLoggedIn();
    redeemLoginCredential.mockResolvedValueOnce({
      computer: { computerId: 2n, name: 'Laptop', online: true },
      pairingId: 'pairing-2',
    } as never);
    await openSettingsTab(view);
    await fireEvent.press(view.getByTestId('settings-item-computer'));
    await waitFor(() => expect(view.getByTestId('settings-group-computer')).toBeTruthy());

    expect(view.queryByTestId('computer-2')).toBeNull();
    await fireEvent.press(view.getByTestId('add-computer'));
    await waitFor(() => expect(view.getByTestId('pair-screen')).toBeTruthy());
    await fireEvent.changeText(
      view.getByTestId('pair-payload-input'),
      `agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=secret-2&key=${ENCODED_PAIRING_KEY}`,
    );
    await fireEvent.press(view.getByTestId('pair-submit'));
    await waitFor(() => expect(view.getByTestId('computer-2')).toBeTruthy());
    expect(redeemLoginCredential).toHaveBeenLastCalledWith(
      expect.objectContaining({
        credential: 'secret-2',
        deviceName: expect.stringContaining(' · '),
      }),
    );

    const savedBeforeSwitch = await loadState();
    expect(savedBeforeSwitch?.accessToken).toBe('token-1');
    expect(savedBeforeSwitch?.refreshToken).toBe('refresh-1');

    await fireEvent.press(view.getByTestId('computer-2'));
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
    expect(view.getByTestId('bottom-nav')).toBeTruthy();
    const saved = await loadState();
    expect(saved?.activeComputerId).toBe('2');
    expect(view.queryByTestId('settings-group-computer')).toBeNull();
  });
});

describe('[mobile-remote-access/credential-account-mismatch] App 跨账号添加电脑', () => {
  it('拒绝其他账号的登录凭证并保持当前登录', async () => {
    const { view, redeemLoginCredential } = await renderLoggedIn();
    redeemLoginCredential.mockRejectedValueOnce(
      businessError(ServerErrorCode.LOGIN_CREDENTIAL_OTHER_ACCOUNT, 'login credential belongs to another account'),
    );
    await openSettingsTab(view);
    await fireEvent.press(view.getByTestId('settings-item-computer'));
    await waitFor(() => expect(view.getByTestId('settings-group-computer')).toBeTruthy());
    await fireEvent.press(view.getByTestId('add-computer'));
    await waitFor(() => expect(view.getByTestId('pair-screen')).toBeTruthy());
    await fireEvent.changeText(
      view.getByTestId('pair-payload-input'),
      `agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=other-account&key=${ENCODED_PAIRING_KEY}`,
    );
    await fireEvent.press(view.getByTestId('pair-submit'));

    await waitFor(() =>
      expect(view.getByTestId('pair-error')).toHaveTextContent(/该登录凭证属于其他账号/),
    );
    expect(view.queryByTestId('computer-2')).toBeNull();
    const saved = await loadState();
    expect(saved?.accessToken).toBe('token-1');
    expect(saved?.refreshToken).toBe('refresh-1');
  });
});

describe('[mobile-workspace/settings-computer-entry] App 设置内添加电脑', () => {
  it('从设置打开配对流程，取消后回到设置电脑分组', async () => {
    const { view } = await renderLoggedIn();
    await openSettingsTab(view);
    await fireEvent.press(view.getByTestId('settings-item-computer'));
    await waitFor(() => expect(view.getByTestId('settings-group-computer')).toBeTruthy());

    await fireEvent.press(view.getByTestId('add-computer'));
    await waitFor(() => expect(view.getByTestId('pair-screen')).toBeTruthy());
    await fireEvent.press(view.getByTestId('pair-cancel'));

    await waitFor(() => expect(view.getByTestId('settings-group-computer')).toBeTruthy());
    expect(view.getByText('设置 · 电脑')).toBeTruthy();
    expect(view.queryByTestId('bottom-nav')).toBeNull();
  });

  it('电脑页 AppBar 仅保留添加按钮，下拉刷新电脑列表', async () => {
    const { view, listComputers } = await renderLoggedIn();
    await openSettingsTab(view);
    await fireEvent.press(view.getByTestId('settings-item-computer'));
    await waitFor(() => expect(view.getByTestId('settings-group-computer')).toBeTruthy());

    const right = view.getByTestId('app-bar-right');
    expect(
      within(right)
        .getAllByRole('button')
        .map((button) => button.props.testID),
    ).toEqual(['add-computer']);

    const callsBeforeRefresh = listComputers.mock.calls.length;
    fireEvent(view.getByTestId('computers-refresh'), 'accessibilityTap');
    await waitFor(() =>
      expect(listComputers.mock.calls.length).toBeGreaterThan(callsBeforeRefresh),
    );

    await fireEvent.press(view.getByTestId('add-computer'));
    await waitFor(() => expect(view.getByTestId('pair-screen')).toBeTruthy());
  });
});

describe('[mobile-workspace/tab-appbar-computers] App 电脑选择页共享栏', () => {
  async function renderComputerPage() {
    await clearState();
    const listComputers = jest.fn(async () => ({
      computers: [{ computerId: 1n, name: 'Desktop', online: true }],
    }));
    const createServer = jest.fn(
      () => ({ mobile: { listComputers } }) as unknown as ServerClients,
    );
    await saveState({
      ...newState('http://localhost:8080', await loadDeviceId()),
      accessToken: 'token-1',
      refreshToken: 'refresh-1',
      accessExpiresAt: Date.now() + 15 * 60_000,
      refreshExpiresAt: Date.now() + 30 * 24 * 60 * 60_000,
    });
    const view = await render(
      <App createServer={createServer} createRelay={() => navigationRelay()} />,
    );
    await waitFor(() => expect(view.getByTestId('computers-screen')).toBeTruthy());
    return view;
  }

  it('[mobile-workspace/computers-title] 未选择电脑时顶部显示选择电脑', async () => {
    const view = await renderComputerPage();
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('选择电脑');
    expect(view.getByTestId('app-bar-title')).not.toHaveTextContent('会话');
    expect(view.queryByTestId('sessions-screen')).toBeNull();
  });

  it('[mobile-workspace/tab-appbar-computers] 显示未连接与设置入口', async () => {
    const view = await renderComputerPage();
    expect(view.getByTestId('tab-app-bar')).toBeTruthy();
    expect(view.queryByTestId('new-session')).toBeNull();
    expect(within(view.getByTestId('tab-app-bar')).getByTestId('settings-open')).toBeTruthy();
    expect(view.getByTestId('bottom-nav')).toBeTruthy();

    await fireEvent.press(view.getByTestId('settings-open'));
    await waitFor(() =>
      expect(view.getByTestId('app-bar-title')).toHaveTextContent('设置 · 通用'),
    );
    expect(view.queryByTestId('tab-app-bar')).toBeNull();
    expect(view.queryByTestId('bottom-nav')).toBeNull();
  });
});

describe('[mobile-remote-access/login-refresh-token] 登录保存四项令牌', () => {
  it('兑换成功后 SecureStore 保存 access/refresh 与两个过期时间', async () => {
    await clearState();
    const accessExpiresAt = BigInt(Date.now() + 15 * 60_000);
    const refreshExpiresAt = BigInt(Date.now() + 30 * 24 * 60 * 60_000);
    const createServer = jest.fn(
      () =>
        ({
          mobile: {
            redeemLoginCredential: jest.fn(async () => ({
              tokens: {
                accessToken: 'access-token-1',
                refreshToken: 'refresh-token-1',
                accessExpiresAt,
                refreshExpiresAt,
              },
              user: { id: 'user-1', email: 'me@example.com', name: 'Me' },
              computer: { computerId: 1n, name: 'Desktop', online: true },
            })),
            listComputers: jest.fn(async () => ({
              computers: [{ computerId: 1n, name: 'Desktop', online: true }],
            })),
          },
        }) as unknown as ServerClients,
    );
    const view = await render(
      <App createServer={createServer} createRelay={() => navigationRelay()} />,
    );
    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('login-credential'), LOGIN_PAYLOAD);
    await fireEvent.press(view.getByTestId('login-credential-submit'));
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());

    const saved = await loadState();
    expect(saved).toMatchObject({
      accessToken: 'access-token-1',
      refreshToken: 'refresh-token-1',
    });
    expect(saved?.accessExpiresAt).toBe(Number(accessExpiresAt));
    expect(saved?.refreshExpiresAt).toBe(Number(refreshExpiresAt));
  });
});

describe('[mobile-workspace/cold-start-session] App 冷启动恢复会话', () => {
  it('已登录且本地有当前会话时直接显示会话详情，返回后清除当前会话', async () => {
    await clearState();
    const base = newState('http://localhost:8080', await loadDeviceId());
    await saveState({
      ...base,
      accessToken: 'token-1',
      refreshToken: 'refresh-1',
      accessExpiresAt: Date.now() + 15 * 60_000,
      refreshExpiresAt: Date.now() + 30 * 24 * 60 * 60_000,
      computers: [
        { id: '1', name: 'Desktop', pairingKey: PAIRING_KEY, online: true },
      ],
      activeComputerId: '1',
      activeSessionId: 'session-1',
    });

    let resolveComputers:
      | ((value: { computers: Array<{ computerId: bigint; name: string; online: boolean }> }) => void)
      | undefined;
    const listComputers = jest.fn(
      () =>
        new Promise<{ computers: Array<{ computerId: bigint; name: string; online: boolean }> }>(
          (resolve) => {
            resolveComputers = resolve;
          },
        ),
    );
    const listPairedDevices = jest.fn(async () => ({
      devices: [{ deviceId: base.deviceId }],
    }));
    const createServer = jest.fn(
      () => ({ mobile: { listComputers, listPairedDevices } }) as unknown as ServerClients,
    );
    const view = await render(
      <App createServer={createServer} createRelay={() => navigationRelay()} />,
    );

    await waitFor(() => expect(view.getByTestId('session-screen')).toBeTruthy());
    expect(view.queryByTestId('login-screen')).toBeNull();
    expect(view.queryByTestId('bottom-nav')).toBeNull();

    await act(async () => {
      resolveComputers?.({
        computers: [{ computerId: 1n, name: 'Desktop', online: true }],
      });
    });
    await waitFor(() => expect(view.getByTestId('session-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
    const saved = await loadState();
    expect(saved?.activeComputerId).toBe('1');
    expect(saved?.activeSessionId).toBeUndefined();
  });
});

describe('[mobile-workspace/cold-start-computer] App 冷启动未选会话', () => {
  it('已登录且本地有电脑无会话时直接显示会话列表', async () => {
    await clearState();
    const base = newState('http://localhost:8080', await loadDeviceId());
    await saveState({
      ...base,
      accessToken: 'token-1',
      refreshToken: 'refresh-1',
      accessExpiresAt: Date.now() + 15 * 60_000,
      refreshExpiresAt: Date.now() + 30 * 24 * 60 * 60_000,
      computers: [
        { id: '1', name: 'Desktop', pairingKey: PAIRING_KEY, online: true },
      ],
      activeComputerId: '1',
    });

    let resolveComputers:
      | ((value: { computers: Array<{ computerId: bigint; name: string; online: boolean }> }) => void)
      | undefined;
    const listComputers = jest.fn(
      () =>
        new Promise<{ computers: Array<{ computerId: bigint; name: string; online: boolean }> }>(
          (resolve) => {
            resolveComputers = resolve;
          },
        ),
    );
    const listPairedDevices = jest.fn(async () => ({
      devices: [{ deviceId: base.deviceId }],
    }));
    const createServer = jest.fn(
      () => ({ mobile: { listComputers, listPairedDevices } }) as unknown as ServerClients,
    );
    const view = await render(
      <App createServer={createServer} createRelay={() => navigationRelay()} />,
    );

    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
    expect(view.queryByTestId('login-screen')).toBeNull();
    expect(view.queryByTestId('computers-screen')).toBeNull();
    expect(view.getByTestId('bottom-nav')).toBeTruthy();

    await act(async () => {
      resolveComputers?.({
        computers: [{ computerId: 1n, name: 'Desktop', online: true }],
      });
    });
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
  });
});

describe('[mobile-workspace/settings-storage-computer-switch] 切换电脑后重新读取', () => {
  it('存储分组显示目标电脑的保留时间', async () => {
    await clearState();
    const server = serverLogin();
    const storageRelayByComputer = (options: MobileRelayOptions): MobileRelayClient =>
      ({
        connect: jest.fn(async () => undefined),
        request: jest.fn(async (method: string) => {
          if (method === 'get_storage_settings') {
            return {
              settings:
                options.computerId === '2'
                  ? { usageRetentionMonths: 12, sessionRetentionMonths: 6 }
                  : { usageRetentionMonths: 3, sessionRetentionMonths: 0 },
            };
          }
          if (method === 'list_sessions') return { sessions: [session] };
          if (method === 'list_agents' || method === 'detect_agents') {
            return { agents: [agent] };
          }
          if (method === 'list_projects') return { projects: [project] };
          return {};
        }),
        subscribeSession: jest.fn(),
        unsubscribeSession: jest.fn(),
        listSessionEvents: jest.fn(async () => ({ events: [], lastSeq: 0, firstSeq: 0 })),
        close: jest.fn(),
      }) as unknown as MobileRelayClient;

    const view = await render(
      <App createServer={server.createServer} createRelay={storageRelayByComputer} />,
    );
    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('login-credential'), LOGIN_PAYLOAD);
    await fireEvent.press(view.getByTestId('login-credential-submit'));
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());

    await openSettingsTab(view);
    await fireEvent.press(view.getByTestId('settings-item-storage'));
    await waitFor(() =>
      expect(view.getByTestId('usage-retention-value')).toHaveTextContent('3 个月'),
    );
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('settings-list-screen')).toBeTruthy());

    server.redeemLoginCredential.mockResolvedValueOnce({
      computer: { computerId: 2n, name: 'Laptop', online: true },
      pairingId: 'pairing-2',
    } as never);
    await fireEvent.press(view.getByTestId('settings-item-computer'));
    await waitFor(() => expect(view.getByTestId('settings-group-computer')).toBeTruthy());
    await fireEvent.press(view.getByTestId('add-computer'));
    await waitFor(() => expect(view.getByTestId('pair-screen')).toBeTruthy());
    await fireEvent.changeText(
      view.getByTestId('pair-payload-input'),
      `agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=secret-2&key=${ENCODED_PAIRING_KEY}`,
    );
    await fireEvent.press(view.getByTestId('pair-submit'));
    await waitFor(() => expect(view.getByTestId('computer-2')).toBeTruthy());
    await fireEvent.press(view.getByTestId('computer-2'));
    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());

    await openSettingsTab(view);
    await fireEvent.press(view.getByTestId('settings-item-storage'));
    await waitFor(() =>
      expect(view.getByTestId('usage-retention-value')).toHaveTextContent('12 个月'),
    );
    expect(view.getByTestId('session-retention-value')).toHaveTextContent('6 个月');
  });
});

describe('[usage-statistics/mobile-page] App 统计 tab', () => {
  it('统计页经当前电脑中继展示 KPI 与合计', async () => {
    const { view } = await renderLoggedIn();
    await fireEvent.press(view.getByTestId('bottom-tab-stats'));
    await waitFor(() => expect(view.getByTestId('stats-screen')).toBeTruthy());
    expect(view.getByTestId('bottom-nav')).toBeTruthy();
    await view.findByTestId('stats-kpi-cached');
    expect(view.getByTestId('stats-kpi-cached')).toHaveTextContent(/60/);
    expect(view.getByTestId('stats-kpi-output')).toHaveTextContent(/10/);
    expect(view.getByTestId('stats-total')).toBeTruthy();
    expect(view.queryByTestId('stats-error')).toBeNull();
  });
});

describe('[mobile-workspace/cold-start-relink] App 当前电脑配对失效恢复', () => {
  async function renderColdStart(
    listPairedDevices: jest.Mock,
    computers: Array<{ computerId: bigint; name: string; online: boolean }>,
  ): Promise<Awaited<ReturnType<typeof render>>> {
    await clearState();
    const base = newState('http://localhost:8080', await loadDeviceId());
    await saveState({
      ...base,
      accessToken: 'token-1',
      refreshToken: 'refresh-1',
      accessExpiresAt: Date.now() + 15 * 60_000,
      refreshExpiresAt: Date.now() + 30 * 24 * 60 * 60_000,
      computers: [
        { id: '1', name: 'Desktop', pairingKey: PAIRING_KEY, online: true },
      ],
      activeComputerId: '1',
    });
    const listComputers = jest.fn(async () => ({ computers }));
    const createServer = jest.fn(
      () =>
        ({
          mobile: { listComputers, listPairedDevices },
        }) as unknown as ServerClients,
    );
    return render(
      <App createServer={createServer} createRelay={() => navigationRelay()} />,
    );
  }

  it('电脑重新登录后返回新电脑 ID 时清除登录态并提示重新扫码', async () => {
    const listPairedDevices = jest.fn(async () => ({ devices: [] }));
    const view = await renderColdStart(listPairedDevices, [
      { computerId: 2n, name: 'Desktop', online: true },
    ]);

    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    expect(view.getByTestId('login-error')).toHaveTextContent(/登录状态已失效/);
    const saved = await loadState();
    expect(saved?.accessToken).toBeNull();
    expect(saved?.refreshToken).toBeNull();
    expect(saved?.computers).toEqual([]);
  });

  it('配对检查被服务端拒绝时清除登录态并提示重新扫码', async () => {
    const listPairedDevices = jest.fn(async () => {
      throw businessError(ServerErrorCode.PERMISSION_DENIED, 'permission denied');
    });
    const view = await renderColdStart(listPairedDevices, [
      { computerId: 1n, name: 'Desktop', online: true },
    ]);

    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    expect(view.getByTestId('login-error')).toHaveTextContent(/登录状态已失效/);
    const saved = await loadState();
    expect(saved?.accessToken).toBeNull();
    expect(saved?.computers).toEqual([]);
  });

  it('网络错误保留本地登录态', async () => {
    const listPairedDevices = jest.fn(async () => {
      throw new Error('network down');
    });
    const view = await renderColdStart(listPairedDevices, [
      { computerId: 1n, name: 'Desktop', online: true },
    ]);

    await waitFor(() => expect(view.getByTestId('sessions-screen')).toBeTruthy());
    expect(view.queryByTestId('login-screen')).toBeNull();
    const saved = await loadState();
    expect(saved?.accessToken).toBe('token-1');
    expect(saved?.computers).toHaveLength(1);
  });
});

describe('[mobile-remote-access/relink-on-relay-loss] App 中继失效恢复', () => {
  async function renderWithCapturedRelay(): Promise<{
    view: Awaited<ReturnType<typeof render>>;
    holder: { current: MobileRelayOptions | null };
  }> {
    const holder: { current: MobileRelayOptions | null } = { current: null };
    const { view } = await renderLoggedIn(navigationRelay(), (options) => {
      holder.current = options;
      return navigationRelay();
    });
    return { view, holder };
  }

  it('中继配对失效时清除登录态并提示重新扫码', async () => {
    const { view, holder } = await renderWithCapturedRelay();
    await act(async () => {
      holder.current?.onPairingLost?.();
    });

    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    expect(view.getByTestId('login-error')).toHaveTextContent(/登录状态已失效/);
    const saved = await loadState();
    expect(saved?.accessToken).toBeNull();
    expect(saved?.refreshToken).toBeNull();
    expect(saved?.computers).toEqual([]);
  });

  it('中继鉴权失效时清除登录态并提示重新扫码', async () => {
    const { view, holder } = await renderWithCapturedRelay();
    await act(async () => {
      holder.current?.onAuthLost?.();
    });

    await waitFor(() => expect(view.getByTestId('login-screen')).toBeTruthy());
    expect(view.getByTestId('login-error')).toHaveTextContent(/登录状态已失效/);
    const saved = await loadState();
    expect(saved?.accessToken).toBeNull();
    expect(saved?.computers).toEqual([]);
  });
});
