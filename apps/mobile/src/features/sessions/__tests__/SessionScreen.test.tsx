import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Alert, BackHandler, Keyboard, ScrollView, StyleSheet } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { AgentCommand, AgentCommandState } from '@agentgo/core/agent-command';
import type { MobileEvent } from '@agentgo/core/mobile';
import { workspaceUnavailableMessage } from '@agentgo/core/projects';
import type { MobileRelayClient, MobileRelayOptions } from '../../../platform/relay';
import { RelayProvider } from '../../../platform/relay-provider';
import type { PreviewCache, PreviewCacheEntry } from '../../../platform/preview-cache';
import {
  MemorySessionCacheStore,
  SessionCache,
  sessionCacheProfileKey,
} from '../../../platform/session-cache';
import { catalogCacheKeys } from '../../../platform/catalog-cache';
import type { WorkspaceTransferPort } from '../../../platform/workspace-transfer';
import { BackActionsProvider, createBackActions, type BackActions } from '../../../ui/back-actions';
import { AiSharingProvider } from '../../privacy/AiSharing';
import { SessionScreen as Screen } from '../SessionScreen';

function SessionScreen(props: React.ComponentProps<typeof Screen>) {
  return (
    <AiSharingProvider>
      <Screen {...props} />
    </AiSharingProvider>
  );
}

const relayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

// Scroll anchoring uses requestAnimationFrame; let any final frame fire before
// Jest tears down the environment.
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
});

function deriveDirEntries(directory: string): Array<Record<string, unknown>> {
  const prefix = directory.length === 0 ? '' : `${directory}/`;
  const dirs = new Set<string>();
  const files: Array<Record<string, unknown>> = [];
  for (const item of FakeRelay.files) {
    const path = String(item.path);
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (rest.length === 0) continue;
    const slash = rest.indexOf('/');
    if (slash < 0) {
      files.push({
        path,
        name: rest,
        directory: false,
        size: Number(item.size ?? 0),
        updatedAt: Number(item.updatedAt ?? 0),
      });
    } else {
      dirs.add(rest.slice(0, slash));
    }
  }
  return [
    ...[...dirs]
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
      .map((name) => ({
        path: `${prefix}${name}`,
        name,
        directory: true,
        size: 0,
        updatedAt: 0,
      })),
    ...files.sort((left, right) =>
      String(left.name) < String(right.name)
        ? -1
        : String(left.name) > String(right.name)
          ? 1
          : 0,
    ),
  ];
}

class FakeRelay {
  static latest: FakeRelay | null = null;
  static projectPath: string | undefined;
  static projectId: string | undefined;
  static projectName = 'Demo Project';
  static sessionGate: Promise<void> | null = null;
  static projectGate: Promise<void> | null = null;
  static desiredMode: string | undefined = 'default';
  static desiredModel: { providerId: string; modelId: string } | undefined;
  static desiredEffort: 'low' | 'medium' | 'high' | undefined;
  static models: Array<Record<string, unknown>> = [];
  static providerDefaults: Array<Record<string, unknown>> = [];
  static commands: AgentCommand[] = [];
  static commandState: AgentCommandState = 'unsupported';
  static commandCode: string | undefined;
  static changes: Array<Record<string, unknown>> = [];
  static changesRevision = 'r1';
  static changesUnchanged = false;
  static files: Array<Record<string, unknown>> = [];
  static filesRevision = 'r1';
  static filesUnchanged = false;
  static dirListings: Record<
    string,
    {
      entries?: Array<Record<string, unknown>>;
      revision?: string;
      error?: string;
      unchanged?: boolean;
      hasMore?: boolean;
      nextAfter?: string;
    }
  > = {};
  static dirGate: Promise<void> | null = null;
  static dirPageSize: number | null = null;
  static changeDiffs: Record<
    string,
    {
      diff?: string;
      binary?: boolean;
      truncated?: boolean;
      revision?: string;
      error?: string;
      size?: number;
      sha256?: string;
      transfer?: boolean;
      transferMaxBytes?: number;
    }
  > = {};
  static fileContents: Record<
    string,
    {
      content?: string;
      size?: number;
      binary?: boolean;
      truncated?: boolean;
      error?: string;
      sha256?: string;
      transfer?: boolean;
      transferMaxBytes?: number;
    }
  > = {};
  static diffRequests: string[] = [];
  static contentRequests: string[] = [];
  static changesCalls: Array<{ knownRevision?: string }> = [];
  static filesCalls: Array<{
    directory?: string;
    knownRevision?: string;
    after?: string;
  }> = [];
  static startTurnError: string | undefined;
  static steerTurnError: string | undefined;
  static switchResponse: Record<string, unknown> = {};
  static switchError: string | undefined;
  static planApprovalError: string | undefined;
  static connectFailure: Error | null = null;
  static sessionTitle = 'Demo';
  static sessionUpdatedAt = 1;
  static sessionLastSeq = 0;
  static storeEpoch = 'epoch-1';
  static listFailures = 0;
  static listGate: Promise<void> | null = null;
  static listCalls: Array<{ afterSeq?: number; beforeSeq?: number; limit?: number }> = [];
  static subscribeCalls: string[] = [];
  static unsubscribeCalls = 0;
  static events: MobileEvent[] = [];
  static calls: string[] = [];
  static readonly defaultAgents: Array<Record<string, unknown>> = [
    {
      id: 'fake-agent',
      name: 'Fake Agent',
      version: '1.0.0',
      inboundProtocol: 'fake',
      switchMode: 'perTurn',
      toolCalling: true,
      vision: false,
      reasoning: false,
      modelSwitch: true,
      modes: ['default', 'plan', 'auto', 'acceptEdits'],
    },
  ];
  static agents = FakeRelay.defaultAgents.map((agent) => ({ ...agent }));
  options: MobileRelayOptions;
  connected = true;
  requests: Array<{ method: string; params: Record<string, unknown> }> = [];

  constructor(options: MobileRelayOptions) {
    this.options = options;
    FakeRelay.latest = this;
  }

  connect(): Promise<void> {
    if (FakeRelay.connectFailure !== null) return Promise.reject(FakeRelay.connectFailure);
    return Promise.resolve().then(() => this.options.onConnected?.());
  }

  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    this.requests.push({ method, params });
    FakeRelay.calls.push(method);
    if (method === 'get_ai_recipient') {
      return { id: 'a'.repeat(64), provider: 'Fake', model: 'demo', origin: '', idle: false };
    }
    if (method === 'get_session') {
      if (FakeRelay.sessionGate !== null) await FakeRelay.sessionGate;
      return Promise.resolve({
        session: {
          id: 's1',
          agentId: 'fake-agent',
          status: 'completed',
          title: FakeRelay.sessionTitle,
          createdAt: 1,
          updatedAt: FakeRelay.sessionUpdatedAt,
          lastUserMessageAt: 1,
          lastSeq: FakeRelay.sessionLastSeq,
          ...(FakeRelay.projectId === undefined ? {} : { projectId: FakeRelay.projectId }),
          ...(FakeRelay.projectPath === undefined
            ? {}
            : { projectPath: FakeRelay.projectPath }),
          ...(FakeRelay.desiredMode === undefined
            ? {}
            : { desiredMode: FakeRelay.desiredMode }),
          ...(FakeRelay.desiredModel === undefined
            ? {}
            : { desiredModel: FakeRelay.desiredModel }),
          ...(FakeRelay.desiredEffort === undefined
            ? {}
            : { desiredEffort: FakeRelay.desiredEffort }),
        },
        storeEpoch: FakeRelay.storeEpoch,
      });
    }
    if (method === 'get_project') {
      if (FakeRelay.projectGate !== null) await FakeRelay.projectGate;
      return Promise.resolve({
        project: {
          id: String(params.projectId ?? FakeRelay.projectId ?? 'p1'),
          name: FakeRelay.projectName,
          path: '/demo',
          currentBranch: 'main',
          isGit: true,
          sessionCount: 1,
          branchCount: 1,
          worktreeCount: 0,
        },
      });
    }
    if (method === 'list_agents') {
      return Promise.resolve({ agents: FakeRelay.agents });
    }
    if (method === 'list_models') {
      return Promise.resolve({
        models: FakeRelay.models,
        providerDefaults: FakeRelay.providerDefaults,
      });
    }
    if (method === 'list_commands') {
      return Promise.resolve({
        commands: FakeRelay.commands,
        state: FakeRelay.commandState,
        ...(FakeRelay.commandCode === undefined ? {} : { code: FakeRelay.commandCode }),
      });
    }
    if (method === 'get_changes') {
      FakeRelay.changesCalls.push({
        ...(typeof params.knownRevision === 'string'
          ? { knownRevision: params.knownRevision }
          : {}),
      });
      if (FakeRelay.changesUnchanged) {
        return Promise.resolve({
          changes: [],
          error: '',
          revision: FakeRelay.changesRevision,
          unchanged: true,
          truncated: false,
        });
      }
      return Promise.resolve({
        changes: FakeRelay.changes,
        error: '',
        revision: FakeRelay.changesRevision,
        unchanged: false,
        truncated: false,
      });
    }
    if (method === 'list_dir') {
      const directory = typeof params.directory === 'string' ? params.directory : '';
      FakeRelay.filesCalls.push({
        directory,
        ...(typeof params.knownRevision === 'string'
          ? { knownRevision: params.knownRevision }
          : {}),
        ...(typeof params.after === 'string' ? { after: params.after } : {}),
      });
      const explicit = FakeRelay.dirListings[directory];
      if (FakeRelay.dirGate !== null) await FakeRelay.dirGate;
      if (explicit?.error !== undefined) {
        return Promise.resolve({
          entries: [],
          error: explicit.error,
          revision: explicit.revision ?? `${FakeRelay.filesRevision}:${directory}`,
          unchanged: false,
          hasMore: false,
          nextAfter: '',
        });
      }
      const revision = explicit?.revision ?? `${FakeRelay.filesRevision}:${directory}`;
      const hasChildren =
        directory !== '' &&
        FakeRelay.files.some((item) => String(item.path).startsWith(`${directory}/`));
      if (directory !== '' && explicit === undefined && !hasChildren) {
        return Promise.resolve({
          entries: [],
          error: 'not a directory',
          revision,
          unchanged: false,
          hasMore: false,
          nextAfter: '',
        });
      }
      if (explicit?.unchanged === true || (FakeRelay.filesUnchanged && directory === '')) {
        return Promise.resolve({
          entries: [],
          error: '',
          revision,
          unchanged: true,
          hasMore: false,
          nextAfter: '',
        });
      }
      const allEntries = explicit?.entries ?? deriveDirEntries(directory);
      const after = typeof params.after === 'string' ? params.after : '';
      const limit = FakeRelay.dirPageSize ?? 500;
      let start = 0;
      if (after.length > 0) {
        const index = allEntries.findIndex((entry) => String(entry.name) === after);
        start = index >= 0 ? index + 1 : allEntries.length;
      }
      const entries = allEntries.slice(start, start + limit);
      const hasMore = explicit?.hasMore ?? start + entries.length < allEntries.length;
      return Promise.resolve({
        entries,
        error: '',
        revision: after.length > 0 ? '' : revision,
        unchanged: false,
        hasMore,
        nextAfter:
          explicit?.nextAfter ??
          (hasMore && entries.length > 0 ? String(entries[entries.length - 1]?.name ?? '') : ''),
      });
    }
    if (method === 'get_change_diff') {
      const path = String(params.path);
      FakeRelay.diffRequests.push(path);
      const entry = FakeRelay.changeDiffs[path] ?? {};
      return Promise.resolve({
        path,
        diff: entry.diff ?? '',
        binary: entry.binary ?? false,
        truncated: entry.truncated ?? false,
        revision: entry.revision ?? FakeRelay.changesRevision,
        ...(entry.error === undefined ? {} : { error: entry.error }),
        ...(entry.size === undefined ? {} : { size: entry.size }),
        ...(entry.sha256 === undefined ? {} : { sha256: entry.sha256 }),
        ...(entry.transfer === true ? { transfer: true } : {}),
        ...(entry.transferMaxBytes === undefined
          ? {}
          : { transferMaxBytes: entry.transferMaxBytes }),
      });
    }
    if (method === 'open_url_on_computer') {
      FakeRelay.calls.push(method);
      return Promise.resolve({ ok: true });
    }
    if (method === 'read_workspace_file') {
      const path = String(params.path);
      FakeRelay.contentRequests.push(path);
      const entry = FakeRelay.fileContents[path] ?? {};
      return Promise.resolve({
        path,
        content: entry.content ?? '',
        size: entry.size ?? 0,
        binary: entry.binary ?? false,
        truncated: entry.truncated ?? false,
        ...(entry.error === undefined ? {} : { error: entry.error }),
        ...(entry.sha256 === undefined ? {} : { sha256: entry.sha256 }),
        ...(entry.transfer === true ? { transfer: true } : {}),
        ...(entry.transferMaxBytes === undefined
          ? {}
          : { transferMaxBytes: entry.transferMaxBytes }),
      });
    }
    if (method === 'stage_workspace_content') {
      return Promise.resolve({ sha256: 'a'.repeat(64), size: 0, binary: false, error: '' });
    }
    if (method === 'start_turn' && FakeRelay.startTurnError !== undefined) {
      return Promise.reject(new Error(FakeRelay.startTurnError));
    }
    if (method === 'steer_turn' && FakeRelay.steerTurnError !== undefined) {
      return Promise.reject(new Error(FakeRelay.steerTurnError));
    }
    if (method === 'respond_plan_approval') {
      if (FakeRelay.planApprovalError !== undefined) {
        return Promise.reject(new Error(FakeRelay.planApprovalError));
      }
      return Promise.resolve({ accepted: true, turnId: 'turn-impl', error: '' });
    }
    if (method === 'set_session_mode' || method === 'set_session_model') {
      if (FakeRelay.switchError !== undefined) {
        return Promise.reject(new Error(FakeRelay.switchError));
      }
      return Promise.resolve(FakeRelay.switchResponse);
    }
    if (method === 'list_session_events') {
      FakeRelay.calls.push(method);
      FakeRelay.listCalls.push({
        afterSeq: Number(params.afterSeq ?? 0),
        ...(params.beforeSeq === undefined
          ? {}
          : { beforeSeq: Number(params.beforeSeq) }),
        ...(params.limit === undefined ? {} : { limit: Number(params.limit) }),
      });
      if (FakeRelay.listFailures > 0) {
        FakeRelay.listFailures -= 1;
        return Promise.reject(new Error('history unavailable'));
      }
      return Promise.resolve({ events: [], lastSeq: FakeRelay.sessionLastSeq });
    }
    return Promise.resolve({});
  }

  subscribeSession(sessionId: string): void {
    FakeRelay.calls.push('subscribe');
    FakeRelay.subscribeCalls.push(sessionId);
  }

  unsubscribeSession(): void {
    FakeRelay.calls.push('unsubscribe');
    FakeRelay.unsubscribeCalls += 1;
  }

  async listSessionEvents(
    _sessionId: string,
    params: { afterSeq?: number; beforeSeq?: number; limit?: number } = {},
  ): Promise<{ events: MobileEvent[]; lastSeq: number; firstSeq: number }> {
    FakeRelay.calls.push('list_session_events');
    FakeRelay.listCalls.push({ ...params });
    if (FakeRelay.listGate !== null) await FakeRelay.listGate;
    if (FakeRelay.listFailures > 0) {
      FakeRelay.listFailures -= 1;
      throw new Error('history unavailable');
    }
    const all = [...FakeRelay.events].sort((left, right) => left.seq - right.seq);
    const lastSeq = Math.max(
      FakeRelay.sessionLastSeq,
      ...all.map((event) => event.seq),
    );
    const firstSeq = all[0]?.seq ?? 0;
    const limit = Math.max(1, Math.floor(params.limit ?? 500));
    const events =
      params.beforeSeq === undefined
        ? all.filter((event) => event.seq > (params.afterSeq ?? 0)).slice(0, limit)
        : all.filter((event) => event.seq < params.beforeSeq!).slice(-limit);
    return { events, lastSeq, firstSeq };
  }

  close(): void {
    FakeRelay.calls.push('close');
  }
}

function relay(): FakeRelay {
  return FakeRelay.latest ?? (() => {
    throw new Error('relay not created');
  })();
}

afterEach(() => jest.restoreAllMocks());

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _body, buttons) => {
    buttons?.find(({ text }) => text === '允许共享')?.onPress?.();
  });
  FakeRelay.models = [];
  FakeRelay.providerDefaults = [];
  FakeRelay.projectPath = undefined;
  FakeRelay.projectId = undefined;
  FakeRelay.projectName = 'Demo Project';
  FakeRelay.sessionGate = null;
  FakeRelay.projectGate = null;
  FakeRelay.desiredModel = undefined;
  FakeRelay.desiredEffort = undefined;
  FakeRelay.changes = [];
  FakeRelay.changesRevision = 'r1';
  FakeRelay.changesUnchanged = false;
  FakeRelay.files = [];
  FakeRelay.filesRevision = 'r1';
  FakeRelay.filesUnchanged = false;
  FakeRelay.dirListings = {};
  FakeRelay.dirGate = null;
  FakeRelay.dirPageSize = null;
  FakeRelay.changeDiffs = {};
  FakeRelay.fileContents = {};
  FakeRelay.diffRequests = [];
  FakeRelay.contentRequests = [];
  FakeRelay.changesCalls = [];
  FakeRelay.filesCalls = [];
  FakeRelay.sessionLastSeq = 0;
  FakeRelay.storeEpoch = 'epoch-1';
  FakeRelay.listFailures = 0;
  FakeRelay.listGate = null;
  FakeRelay.listCalls = [];
  FakeRelay.subscribeCalls = [];
  FakeRelay.unsubscribeCalls = 0;
  FakeRelay.events = [];
  FakeRelay.calls = [];
  FakeRelay.connectFailure = null;
  FakeRelay.sessionTitle = 'Demo';
  FakeRelay.sessionUpdatedAt = 1;
  FakeRelay.startTurnError = undefined;
  FakeRelay.steerTurnError = undefined;
  FakeRelay.switchResponse = {};
  FakeRelay.switchError = undefined;
  FakeRelay.planApprovalError = undefined;
  FakeRelay.agents = FakeRelay.defaultAgents.map((agent) => ({ ...agent }));
});

const LIVE_TYPES = new Set([
  'turn.delta',
  'turn.snapshot',
  'turn.item.started',
  'turn.item.completed',
  'turn.usage',
  'workspace.summary',
  'workspace.transfer_progress',
  'session.prompt_suggestion',
]);

async function event(
  payload: Omit<MobileEvent, 'sessionId' | 'payloadJson' | 'createdAt'> & {
    payload?: Record<string, unknown>;
    createdAt?: number;
    sessionId?: string;
  },
): Promise<void> {
  const options = relay().options;
  await act(async () => {
    const frame = {
      sessionId: payload.sessionId ?? 's1',
      type: payload.type,
      payloadJson: JSON.stringify(payload.payload ?? {}),
      createdAt: payload.createdAt ?? payload.seq,
      ...(payload.turnId === undefined ? {} : { turnId: payload.turnId }),
      ...(payload.rowKind === undefined ? {} : { rowKind: payload.rowKind }),
    };
    if (LIVE_TYPES.has(payload.type)) {
      options.onLiveEvent?.(frame);
    } else {
      const durable = { ...frame, seq: payload.seq };
      FakeRelay.events.push(durable);
      FakeRelay.sessionLastSeq = Math.max(FakeRelay.sessionLastSeq, durable.seq);
      options.onSessionEventsChanged?.({
        sessionId: durable.sessionId,
        lastSeq: durable.seq,
      });
    }
  });
}

describe('[mobile-remote-access/continue-chat] SessionScreen', () => {
  it('显示历史、发送消息并应用流式事件', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));

    await fireEvent.changeText(view.getByTestId('chat-input'), 'hello');
    await fireEvent.press(view.getByTestId('send'));
    expect(view.getByText('hello')).toBeTruthy();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'start_turn')).toBe(true),
    );

    await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    await event({ seq: 2, type: 'turn.delta', payload: { text: 'Hel' } });
    await event({ seq: 3, type: 'turn.delta', payload: { text: 'lo' } });
    expect(view.getByText('Hello')).toBeTruthy();
    await event({ seq: 4, type: 'turn.completed', payload: { text: 'Hello' } });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
  });

  it('发送成功后收起键盘', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    try {
      const view = await render(
        <SessionScreen
          sessionId="s1"
          relayOptions={relayOptions}
          createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        />,
      );
      await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
      await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));

      await fireEvent.changeText(view.getByTestId('chat-input'), 'hello');
      await fireEvent.press(view.getByTestId('send'));
      await waitFor(() =>
        expect(relay().requests.some((req) => req.method === 'start_turn')).toBe(true),
      );
      expect(dismiss).toHaveBeenCalledTimes(1);
    } finally {
      dismiss.mockRestore();
    }
  });

  it('发送校验失败时不收起键盘', async () => {
    FakeRelay.agents = FakeRelay.defaultAgents.map((agent) => ({
      ...agent,
      steering: true,
    }));
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    try {
      const view = await render(
        <SessionScreen
          sessionId="s1"
          relayOptions={relayOptions}
          createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        />,
      );
      await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
      await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
      await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('running'));

      await fireEvent.changeText(view.getByTestId('chat-input'), '/compact');
      await waitFor(() => expect(view.getByTestId('send')).toBeTruthy());
      await fireEvent.press(view.getByTestId('send'));

      await waitFor(() => expect(view.getByText('本轮结束后才能发送命令')).toBeTruthy());
      expect(dismiss).not.toHaveBeenCalled();
    } finally {
      dismiss.mockRestore();
    }
  });

  it('[mobile-workspace/composer-interrupt] 运行中按钮原位变为中断并保留草稿', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('running'),
    );

    await fireEvent.changeText(view.getByTestId('chat-input'), 'draft while running');
    expect(view.queryByTestId('send')).toBeNull();
    const interrupt = view.getByTestId('interrupt');
    expect(interrupt.props.accessibilityLabel).toBe('中断');
    expect(interrupt.props.accessibilityState.disabled).toBe(false);

    await fireEvent.press(interrupt);
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'interrupt_turn')).toBe(true),
    );
    expect(relay().requests.some((req) => req.method === 'start_turn')).toBe(false);
    expect(relay().requests.some((req) => req.method === 'steer_turn')).toBe(false);
    expect(view.getByTestId('chat-input').props.value).toBe('draft while running');

    await event({ seq: 2, type: 'turn.canceled', turnId: 't1', payload: {} });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
    expect(view.getByTestId('send')).toBeTruthy();
    expect(view.queryByTestId('interrupt')).toBeNull();
  });

  it('[mobile-workspace/composer-steer] 运行中输入切换为发送并注入', async () => {
    FakeRelay.agents = FakeRelay.defaultAgents.map((agent) => ({
      ...agent,
      steering: true,
    }));
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('running'));
    expect(view.getByTestId('interrupt')).toBeTruthy();

    await fireEvent.changeText(view.getByTestId('chat-input'), 'more context');
    await waitFor(() => expect(view.getByTestId('send')).toBeTruthy());
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'steer_turn')).toBe(true),
    );
    const request = relay().requests.find((req) => req.method === 'steer_turn');
    expect(request?.params).toMatchObject({ sessionId: 's1', input: 'more context' });
    expect(String(request?.params.clientMessageId)).toMatch(/^mobile-msg-/);
    expect(relay().requests.some((req) => req.method === 'start_turn')).toBe(false);
    expect(view.getByTestId('chat-input').props.value).toBe('');
    expect(view.getByTestId('interrupt')).toBeTruthy();
    expect(view.getByText('more context')).toBeTruthy();
    expect(view.getAllByTestId('steered-tag')).toHaveLength(1);
    expect(view.getByTestId('steered-tag')).toHaveTextContent('运行中追加');

    await event({ seq: 2, type: 'turn.completed', turnId: 't1', payload: { turnId: 't1' } });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
  });

  it('运行中斜杠命令在声明 steering 时也不注入', async () => {
    FakeRelay.agents = FakeRelay.defaultAgents.map((agent) => ({
      ...agent,
      steering: true,
    }));
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('running'));

    await fireEvent.changeText(view.getByTestId('chat-input'), '/compact');
    await waitFor(() => expect(view.getByTestId('send')).toBeTruthy());
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() => expect(view.getByText('本轮结束后才能发送命令')).toBeTruthy());
    expect(relay().requests.some((req) => req.method === 'steer_turn')).toBe(false);
    expect(view.getByTestId('chat-input').props.value).toBe('/compact');

    await event({ seq: 2, type: 'turn.canceled', turnId: 't1', payload: {} });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
  });

  it('[mobile-workspace/composer-steer-turn-ended] 本轮结束时不发送并提示', async () => {
    FakeRelay.agents = FakeRelay.defaultAgents.map((agent) => ({
      ...agent,
      steering: true,
    }));
    FakeRelay.steerTurnError = 'failed_precondition: steering_not_delivered';
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('running'));

    await fireEvent.changeText(view.getByTestId('chat-input'), 'too late');
    await waitFor(() => expect(view.getByTestId('send')).toBeTruthy());
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'steer_turn')).toBe(true),
    );
    await waitFor(() => expect(view.getByTestId('chat-input').props.value).toBe('too late'));
    expect(view.getByTestId('session-toast')).toHaveTextContent('本轮已结束，消息未发送');
    expect(view.queryByTestId('session-error')).toBeNull();
    expect(view.queryByText('too late')).toBeNull();
    expect(view.getByTestId('session-status').props.children).toBe('running');

    await event({ seq: 2, type: 'turn.completed', turnId: 't1', payload: { turnId: 't1' } });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
  });

  it('[mobile-workspace/composer-steer-failure] 注入失败恢复草稿', async () => {
    FakeRelay.agents = FakeRelay.defaultAgents.map((agent) => ({
      ...agent,
      steering: true,
    }));
    FakeRelay.steerTurnError = 'steer failed';
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('running'));

    await fireEvent.changeText(view.getByTestId('chat-input'), 'rollback me');
    await waitFor(() => expect(view.getByTestId('send')).toBeTruthy());
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'steer_turn')).toBe(true),
    );
    await waitFor(() => expect(view.getByTestId('chat-input').props.value).toBe('rollback me'));
    expect(view.getByTestId('session-toast')).toBeTruthy();
    expect(view.queryByTestId('session-error')).toBeNull();
    expect(view.queryByText('rollback me')).toBeNull();
    expect(view.getByTestId('session-status').props.children).toBe('running');

    await event({ seq: 2, type: 'turn.completed', turnId: 't1', payload: { turnId: 't1' } });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
  });

  it('[mobile-workspace/composer-steer-pending] 权限等待中注入且权限保持', async () => {
    FakeRelay.agents = FakeRelay.defaultAgents.map((agent) => ({
      ...agent,
      steering: true,
    }));
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    await event({
      seq: 2,
      type: 'permission.requested',
      turnId: 't1',
      payload: { permissionId: 'p-steer', detail: 'Write file' },
    });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('pending'));

    await fireEvent.changeText(view.getByTestId('chat-input'), 'use the other file');
    await waitFor(() => expect(view.getByTestId('send')).toBeTruthy());
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'steer_turn')).toBe(true),
    );
    expect(view.getByTestId('session-status').props.children).toBe('pending');
    expect(view.getByTestId('permission-card')).toBeTruthy();
    expect(view.getByText('use the other file')).toBeTruthy();

    await event({ seq: 3, type: 'turn.canceled', turnId: 't1', payload: {} });
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
  });

  it('权限请求允许后回传 Daemon', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    await event({
      seq: 1,
      type: 'permission.requested',
      payload: { permissionId: 'p1', detail: 'run tests' },
    });
    expect(view.getByTestId('permission-card')).toBeTruthy();
    await fireEvent.press(view.getByTestId('perm-allow'));
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'respond_permission')).toBe(true),
    );
    expect(
      relay().requests.find((req) => req.method === 'respond_permission')?.params,
    ).toMatchObject({ sessionId: 's1', permissionId: 'p1', allow: true });
  });

  it('[mobile-workspace/permission-detail-crop] 权限详情默认裁剪并可展开', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));
    const detail = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n');
    await event({
      seq: 1,
      type: 'permission.requested',
      payload: { permissionId: 'p1', detail },
    });

    expect(view.getByTestId('permission-card')).toBeTruthy();
    expect(view.queryByText('line 12')).toBeNull();
    expect(view.getByTestId('permission-detail-toggle')).toBeTruthy();
    await fireEvent.press(view.getByTestId('permission-detail-toggle'));
    expect(view.getByText('line 12')).toBeTruthy();
    expect(view.getByTestId('perm-allow')).toBeTruthy();
    expect(view.getByTestId('perm-deny')).toBeTruthy();
  });
});

function change(path: string, additions: number, deletions: number, status = 'M') {
  return { path, status, additions, deletions, binary: false, truncated: false };
}

function file(path: string, size: number, updatedAt = 1_700_000_000_000) {
  return { path, size, updatedAt };
}

function visibleTreeRows(view: Awaited<ReturnType<typeof render>>): string[] {
  return view
    .getAllByTestId(/^(folder|file-row)-/)
    .map((node) => String(node.props.testID));
}

function renderWorkspaceSession(backActions?: BackActions) {
  const screen = (
    <SessionScreen
      sessionId="s1"
      relayOptions={relayOptions}
      createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
    />
  );
  return render(
    backActions === undefined ? (
      screen
    ) : (
      <BackActionsProvider value={backActions}>{screen}</BackActionsProvider>
    ),
  );
}

async function summaryEvent(changesCount: number, revision: string): Promise<void> {
  await event({
    seq: 0,
    type: 'workspace.summary',
    payload: { changesCount, revision },
  });
}

describe('[mobile-workspace/view-counts-eager] 变更数量未选中视图也显示', () => {
  it('摘要推送更新变更数，且不触发列表请求', async () => {
    FakeRelay.changes = [change('src/a.ts', 1, 0)];
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    expect(FakeRelay.calls).not.toContain('get_changes');
    expect(FakeRelay.calls).not.toContain('list_dir');

    await summaryEvent(1, 'r1');
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await waitFor(() =>
      expect(within(view.getByTestId('session-tab-changes')).getByText('1')).toBeTruthy(),
    );
    expect(FakeRelay.calls).not.toContain('get_changes');
  });
});

describe('[mobile-workspace/files-count-lazy] 文件数量打开视图后显示', () => {
  it('未打开文件视图前不显示文件数，打开后显示真实数量', async () => {
    FakeRelay.files = [file('src/a.ts', 12), file('src/b.ts', 34)];
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    expect(within(view.getByTestId('session-tab-files')).queryByText('2')).toBeNull();
    expect(FakeRelay.calls).not.toContain('list_dir');

    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('0'));
    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('2'));
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await waitFor(() =>
      expect(within(view.getByTestId('session-tab-files')).getByText('2')).toBeTruthy(),
    );
  });
});

describe('[mobile-workspace/changes-list-lazy] 打开变更视图才读取列表', () => {
  it('事件推进不请求列表，打开视图时才读取元数据', async () => {
    FakeRelay.changes = [change('src/a.ts', 1, 0)];
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await summaryEvent(1, 'r1');
    expect(FakeRelay.calls).not.toContain('get_changes');

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() => expect(FakeRelay.calls).toContain('get_changes'));
    await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('1'));
  });
});

describe('[mobile-workspace/session-view-selector] 标题栏下拉切换视图', () => {
  it('从会话切换到变更并返回会话', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );

    await waitFor(() => expect(view.getByTestId('session-view-trigger')).toBeTruthy());
    expect(within(view.getByTestId('session-view-trigger')).getByText('会话')).toBeTruthy();

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    expect(view.getByTestId('session-view-menu')).toBeTruthy();
    await fireEvent.press(view.getByTestId('session-tab-changes'));

    expect(within(view.getByTestId('session-view-trigger')).getByText('变更')).toBeTruthy();
    expect(view.queryByTestId('session-view-menu')).toBeNull();
    await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('0'));
    expect(view.queryByText('当前工作区的文件改动')).toBeNull();

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-chat'));
    expect(within(view.getByTestId('session-view-trigger')).getByText('会话')).toBeTruthy();
    expect(view.getByTestId('chat-input')).toBeTruthy();
  });
});

describe('[mobile-workspace/session-view-menu-dismiss] 点击外部关闭菜单', () => {
  it('点击遮罩关闭且保持当前视图', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    expect(view.getByTestId('session-view-menu')).toBeTruthy();
    await fireEvent.press(view.getByTestId('session-view-backdrop'));

    expect(view.queryByTestId('session-view-menu')).toBeNull();
    expect(within(view.getByTestId('session-view-trigger')).getByText('会话')).toBeTruthy();
    expect(view.getByTestId('chat-input')).toBeTruthy();
  });
});

describe('[mobile-workspace/changes-files-title] 变更与文件标题显示总数', () => {
  it('标题同行显示总数且无描述副标题', async () => {
    FakeRelay.changes = [change('src/a.ts', 1, 0), change('src/b.ts', 2, 0)];
    FakeRelay.files = [file('src/a.ts', 1), file('src/b.ts', 2), file('src/c.ts', 3)];
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() =>
      expect(view.getByTestId('changes-total')).toHaveTextContent('2'),
    );
    expect(view.queryByText('当前工作区的文件改动')).toBeNull();

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() =>
      expect(view.getByTestId('files-total')).toHaveTextContent('0'),
    );
    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() =>
      expect(view.getByTestId('files-total')).toHaveTextContent('3'),
    );
    expect(view.queryByText('会话工作区中的文件')).toBeNull();
  });
});

describe('[mobile-workspace/changes-line-totals] 标题显示合计增删行数', () => {
  it('汇总所有变更文件的新增与删除行数', async () => {
    FakeRelay.changes = [change('a.txt', 3, 2), change('b.txt', 1, 0)];
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() =>
      expect(view.getByTestId('changes-total')).toHaveTextContent('2'),
    );
    expect(view.getByTestId('changes-additions')).toHaveTextContent('+4');
    expect(view.getByTestId('changes-removals')).toHaveTextContent('-2');
  });
});

describe('[mobile-workspace/changes-line-counts] 变更行数来自真实 diff', () => {
  it('未跟踪文件显示真实新增行数，不显示 0', async () => {
    FakeRelay.changes = [change('hello_world.py', 2, 0, 'untracked')];
    FakeRelay.changeDiffs['hello_world.py'] = {
      diff: [
        'diff --git a/hello_world.py b/hello_world.py',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/hello_world.py',
        '@@ -0,0 +1,2 @@',
        '+print(1)',
        '+print(2)',
      ].join('\n'),
    };
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() =>
      expect(view.getByTestId('changes-additions')).toHaveTextContent('+2'),
    );
    expect(view.queryByTestId('changes-removals')).toBeNull();
    expect(view.getAllByText('+2')).toHaveLength(2);
    expect(view.queryByText('+0')).toBeNull();
    expect(view.queryByText('-0')).toBeNull();

    await fireEvent.press(view.getByText('hello_world.py'));
    await waitFor(() => expect(view.getByText('+print(1)')).toBeTruthy());
    expect(view.queryByText('@@ -0,0 +1,2 @@')).toBeNull();
    expect(view.queryByText('diff --git a/hello_world.py b/hello_world.py')).toBeNull();
  });
});

describe('[mobile-workspace/changes-diff-lazy] 展开文件才读取 diff', () => {
  it('打开预览只请求一次，关闭后再次打开使用缓存', async () => {
    FakeRelay.changes = [change('src/a.ts', 1, 0)];
    FakeRelay.changeDiffs['src/a.ts'] = {
      diff: [
        'diff --git a/src/a.ts b/src/a.ts',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1 +1,2 @@',
        ' keep',
        '+added-line',
      ].join('\n'),
    };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('1'));
    expect(FakeRelay.diffRequests).toEqual([]);
    expect(view.queryByText('+added-line')).toBeNull();

    await fireEvent.press(view.getByTestId('change-row-src/a.ts'));
    await waitFor(() =>
      expect(
        within(view.getByTestId('workspace-preview-screen')).getByText('+added-line'),
      ).toBeTruthy(),
    );
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('src/a.ts');
    expect(view.queryByTestId('file-actions-src/a.ts')).toBeNull();
    expect(FakeRelay.diffRequests).toEqual(['src/a.ts']);

    await fireEvent.press(view.getByTestId('app-bar-back'));
    expect(view.queryByTestId('workspace-preview-screen')).toBeNull();
    await fireEvent.press(view.getByTestId('change-row-src/a.ts'));
    await waitFor(() => expect(view.getByText('+added-line')).toBeTruthy());
    expect(FakeRelay.diffRequests).toEqual(['src/a.ts']);
  });
});

describe('[mobile-workspace/changes-diff-error] 变更 diff 失败可重试', () => {
  it('预览页面内错误与重试不影响计数', async () => {
    FakeRelay.changes = [change('src/a.ts', 1, 0)];
    FakeRelay.changeDiffs['src/a.ts'] = { error: '读取失败' };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('1'));

    await fireEvent.press(view.getByTestId('change-row-src/a.ts'));
    await waitFor(() =>
      expect(view.getByTestId('change-diff-error-src/a.ts')).toBeTruthy(),
    );

    FakeRelay.changeDiffs['src/a.ts'] = {
      diff: ['@@ -1 +1,2 @@', ' keep', '+added-line'].join('\n'),
    };
    await fireEvent.press(view.getByTestId('change-diff-retry-src/a.ts'));
    await waitFor(() => expect(view.getByText('+added-line')).toBeTruthy());
    expect(FakeRelay.diffRequests).toEqual(['src/a.ts', 'src/a.ts']);

    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('1'));
  });
});

describe('[mobile-workspace/changes-list-refresh-on-revision] 摘要 revision 变化刷新当前视图', () => {
  it('只刷新一次并携带已知 revision', async () => {
    FakeRelay.changes = [change('a.ts', 1, 0)];
    FakeRelay.changesRevision = 'r1';
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('1'));
    expect(FakeRelay.changesCalls.at(-1)?.knownRevision).toBeUndefined();

    FakeRelay.changes = [change('a.ts', 1, 0), change('b.ts', 2, 0)];
    FakeRelay.changesRevision = 'r2';
    await summaryEvent(2, 'r2');
    await waitFor(
      () => expect(view.getByTestId('changes-total')).toHaveTextContent('2'),
      { timeout: 3_000 },
    );
    expect(FakeRelay.changesCalls.at(-1)?.knownRevision).toBe('r1');
  });
});

describe('[mobile-workspace/files-content-lazy] 点开文件才读取全文', () => {
  it('打开文件视图不读取内容，打开预览才请求并缓存', async () => {
    FakeRelay.files = [file('src/a.ts', 12)];
    FakeRelay.fileContents['src/a.ts'] = { content: 'hello file', size: 12 };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('0'));
    expect(view.getByTestId('folder-src')).toBeTruthy();
    expect(view.queryByTestId('file-row-src/a.ts')).toBeNull();
    expect(FakeRelay.contentRequests).toEqual([]);

    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    expect(view.queryByText('hello file')).toBeNull();
    await fireEvent.press(view.getByTestId('file-row-src/a.ts'));
    await waitFor(() =>
      expect(
        within(view.getByTestId('workspace-preview-screen')).getByText('hello file'),
      ).toBeTruthy(),
    );
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('src/a.ts');
    expect(FakeRelay.contentRequests).toEqual(['src/a.ts']);

    await fireEvent.press(view.getByTestId('app-bar-back'));
    expect(view.queryByTestId('workspace-preview-screen')).toBeNull();
    await fireEvent.press(view.getByTestId('file-row-src/a.ts'));
    await waitFor(() => expect(view.getByText('hello file')).toBeTruthy());
    expect(FakeRelay.contentRequests).toEqual(['src/a.ts']);
  });
});

describe('[mobile-workspace/files-content-error] 文件读取失败可重试', () => {
  it('预览页面内错误与重试不影响列表', async () => {
    FakeRelay.files = [file('src/a.ts', 12)];
    FakeRelay.fileContents['src/a.ts'] = { error: '读取失败' };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('0'));

    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    await fireEvent.press(view.getByTestId('file-row-src/a.ts'));
    await waitFor(() =>
      expect(view.getByTestId('file-content-error-src/a.ts')).toBeTruthy(),
    );
    expect(view.queryByTestId('file-actions-src/a.ts')).toBeNull();

    FakeRelay.fileContents['src/a.ts'] = { content: 'hello file', size: 12 };
    await fireEvent.press(view.getByTestId('file-content-retry-src/a.ts'));
    await waitFor(() => expect(view.getByText('hello file')).toBeTruthy());
    expect(FakeRelay.contentRequests).toEqual(['src/a.ts', 'src/a.ts']);

    await fireEvent.press(view.getByTestId('app-bar-back'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('1'));
  });
});

describe('[mobile-workspace/files-size-format] 文件大小按量级显示', () => {
  it('文件行与预览头部使用 B/KB/MB 自适应单位', async () => {
    FakeRelay.files = [
      file('tiny.txt', 3),
      file('half.txt', 1536),
      file('big.mp4', 123107516),
      file('empty.txt', 0),
    ];
    FakeRelay.fileContents['tiny.txt'] = { content: 'abc', size: 3 };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('4'));

    expect(within(view.getByTestId('file-row-tiny.txt')).getByText('3 B')).toBeTruthy();
    expect(within(view.getByTestId('file-row-half.txt')).getByText('1.5 KB')).toBeTruthy();
    expect(within(view.getByTestId('file-row-big.mp4')).getByText('117 MB')).toBeTruthy();
    expect(within(view.getByTestId('file-row-empty.txt')).getByText('0 B')).toBeTruthy();

    await fireEvent.press(view.getByTestId('file-row-tiny.txt'));
    await waitFor(() =>
      expect(view.getByTestId('app-bar-title')).toHaveTextContent('tiny.txt'),
    );
    expect(
      within(view.getByTestId('workspace-preview-screen')).getByText('3 B'),
    ).toBeTruthy();
  });
});

describe('[mobile-workspace/preview-page-open] 点击文件行打开预览页面', () => {
  it('变更与文件都不再在列表行内展开', async () => {
    FakeRelay.changes = [change('src/a.ts', 1, 0)];
    FakeRelay.changeDiffs['src/a.ts'] = {
      diff: ['@@ -1 +1,2 @@', ' keep', '+added-line'].join('\n'),
    };
    FakeRelay.files = [file('src/a.ts', 12)];
    FakeRelay.fileContents['src/a.ts'] = { content: 'hello file', size: 12 };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('1'));
    expect(view.queryByText('+added-line')).toBeNull();
    await fireEvent.press(view.getByTestId('change-row-src/a.ts'));
    await waitFor(() =>
      expect(view.getByTestId('app-bar-title')).toHaveTextContent('src/a.ts'),
    );
    expect(
      within(view.getByTestId('workspace-preview-screen')).getByText('+added-line'),
    ).toBeTruthy();
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('src/a.ts');
    expect(view.getByTestId('app-bar-subtitle')).toHaveTextContent(/M\s*\+1/);
    expect(view.getByTestId('workspace-preview-scroll')).toBeTruthy();
    expect(view.queryByTestId('session-view-trigger')).toBeNull();
    await fireEvent.press(view.getByTestId('app-bar-back'));
    expect(view.queryByTestId('workspace-preview-screen')).toBeNull();
    expect(view.getByTestId('session-view-trigger')).toBeTruthy();

    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('0'));
    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    expect(view.queryByText('hello file')).toBeNull();
    await fireEvent.press(view.getByTestId('file-row-src/a.ts'));
    await waitFor(() =>
      expect(view.getByTestId('app-bar-title')).toHaveTextContent('src/a.ts'),
    );
    expect(
      within(view.getByTestId('workspace-preview-screen')).getByText('hello file'),
    ).toBeTruthy();
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('src/a.ts');
    expect(view.getByTestId('app-bar-subtitle')).toHaveTextContent('12 B');
    expect(view.queryByTestId('session-view-trigger')).toBeNull();
  });
});

describe('[mobile-workspace/files-tree-grouped] 文件树默认折叠与展开', () => {
  it('只显示顶层条目，目录在前，切换目录不读取全文', async () => {
    FakeRelay.files = [file('lib/c.ts', 1), file('src/a.ts', 1), file('README.md', 1)];
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('1'));

    expect(visibleTreeRows(view)).toEqual(['folder-lib', 'folder-src', 'file-row-README.md']);
    expect(view.queryByTestId('file-row-src/a.ts')).toBeNull();
    expect(FakeRelay.contentRequests).toEqual([]);

    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    expect(visibleTreeRows(view)).toEqual([
      'folder-lib',
      'folder-src',
      'file-row-src/a.ts',
      'file-row-README.md',
    ]);

    await fireEvent.press(view.getByTestId('folder-lib'));
    await waitFor(() => expect(view.getByTestId('file-row-lib/c.ts')).toBeTruthy());
    expect(visibleTreeRows(view)).toEqual([
      'folder-lib',
      'file-row-lib/c.ts',
      'folder-src',
      'file-row-src/a.ts',
      'file-row-README.md',
    ]);

    await fireEvent.press(view.getByTestId('folder-src'));
    expect(view.queryByTestId('file-row-src/a.ts')).toBeNull();
    expect(FakeRelay.contentRequests).toEqual([]);
  });
});

describe('[mobile-workspace/files-tree-session-reset] 切换会话重置展开状态', () => {
  it('切换会话后目录恢复默认折叠', async () => {
    FakeRelay.files = [file('src/a.ts', 1)];
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('0'));
    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());

    view.rerender(
      <SessionScreen
        sessionId="s2"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );

    await waitFor(() => expect(view.queryByTestId('file-row-src/a.ts')).toBeNull());
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('0'));
    expect(view.getByTestId('folder-src')).toBeTruthy();
    expect(view.queryByTestId('file-row-src/a.ts')).toBeNull();
  });
});

describe('[mobile-workspace/preview-page-back] 返回关闭预览页面', () => {
  it('点击返回关闭后列表与目录展开状态保留', async () => {
    FakeRelay.files = [file('src/a.ts', 12), file('README.md', 1)];
    FakeRelay.fileContents['src/a.ts'] = { content: 'hello file', size: 12 };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('1'));

    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    await fireEvent.press(view.getByTestId('file-row-src/a.ts'));
    await waitFor(() => expect(view.getByTestId('workspace-preview-screen')).toBeTruthy());

    await fireEvent.press(view.getByTestId('app-bar-back'));
    expect(view.queryByTestId('workspace-preview-screen')).toBeNull();
    expect(view.getByTestId('files-total')).toHaveTextContent('2');
    expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy();
    expect(view.queryByText('hello file')).toBeNull();
  });

  it('Android 返回键关闭预览页面并保留列表', async () => {
    FakeRelay.files = [file('src/a.ts', 12)];
    FakeRelay.fileContents['src/a.ts'] = { content: 'hello file', size: 12 };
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
      const view = await renderWorkspaceSession();
      await waitFor(() =>
        expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
      );
      await fireEvent.press(view.getByTestId('session-view-trigger'));
      await fireEvent.press(view.getByTestId('session-tab-files'));
      await waitFor(() => expect(view.getByTestId('folder-src')).toBeTruthy());
      await fireEvent.press(view.getByTestId('folder-src'));
      await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
      await fireEvent.press(view.getByTestId('file-row-src/a.ts'));
      await waitFor(() => expect(view.getByTestId('workspace-preview-screen')).toBeTruthy());

      await openFileActions(view, 'src/a.ts');
      await act(async () => {
        expect(handlers.at(-1)?.()).toBe(true);
      });
      expect(view.queryByTestId('file-actions-menu')).toBeNull();
      expect(view.getByTestId('workspace-preview-screen')).toBeTruthy();

      let consumed = false;
      await act(async () => {
        consumed = handlers[handlers.length - 1]?.() ?? false;
      });
      expect(consumed).toBe(true);
      expect(view.queryByTestId('workspace-preview-screen')).toBeNull();
      expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy();
      expect(view.queryByText('hello file')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('[mobile-workspace/swipe-back-inner-layer] 手势返回先关闭会话内层', () => {
  it('文件预览打开时关闭预览并保留会话', async () => {
    FakeRelay.files = [file('src/a.ts', 12)];
    FakeRelay.fileContents['src/a.ts'] = { content: 'hello file', size: 12 };
    const backActions = createBackActions();
    const view = await renderWorkspaceSession(backActions);
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('folder-src')).toBeTruthy());
    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    await fireEvent.press(view.getByTestId('file-row-src/a.ts'));
    await waitFor(() => expect(view.getByTestId('workspace-preview-screen')).toBeTruthy());

    await openFileActions(view, 'src/a.ts');
    await act(async () => {
      expect(backActions.dispatch()).toBe(true);
    });
    expect(view.queryByTestId('file-actions-menu')).toBeNull();
    expect(view.getByTestId('workspace-preview-screen')).toBeTruthy();
    await act(async () => {
      expect(backActions.dispatch()).toBe(true);
    });
    expect(view.queryByTestId('workspace-preview-screen')).toBeNull();
    expect(view.getByTestId('session-screen')).toBeTruthy();

    await act(async () => {
      expect(backActions.dispatch()).toBe(true);
    });
    expect(view.getByTestId('chat-input')).toBeTruthy();
    expect(backActions.dispatch()).toBe(false);
  });

  it('视图菜单打开时关闭菜单并保留会话', async () => {
    const backActions = createBackActions();
    const view = await renderWorkspaceSession(backActions);
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await waitFor(() => expect(view.getByTestId('session-view-menu')).toBeTruthy());

    await act(async () => {
      expect(backActions.dispatch()).toBe(true);
    });
    expect(view.queryByTestId('session-view-menu')).toBeNull();
    expect(view.getByTestId('session-screen')).toBeTruthy();
    expect(backActions.dispatch()).toBe(false);
  });
});

describe('[mobile-workspace/preview-page-session-reset] 切换会话关闭预览', () => {
  it('切换会话后预览页面关闭', async () => {
    FakeRelay.files = [file('src/a.ts', 1)];
    FakeRelay.fileContents['src/a.ts'] = { content: 'hello file', size: 12 };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('0'));
    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    await fireEvent.press(view.getByTestId('file-row-src/a.ts'));
    await waitFor(() => expect(view.getByTestId('workspace-preview-screen')).toBeTruthy());

    view.rerender(
      <SessionScreen
        sessionId="s2"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );

    await waitFor(() => expect(view.queryByTestId('workspace-preview-screen')).toBeNull());
    expect(view.queryByText('hello file')).toBeNull();
  });
});

describe('[mobile-workspace/transcript-render] 工具与 thinking', () => {
  it('渲染工具结果与 thinking 签名/密文', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        showToolCallBlocks
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true));

    await event({
      seq: 1,
      type: 'turn.item.completed',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'completed',
          input: { path: 'a' },
          result: 'file body',
        },
      },
    });
    expect(view.getByText('已读取 1 个文件')).toBeTruthy();
    expect(view.queryByTestId('tool-tool-1')).toBeNull();
    await fireEvent.press(view.getByTestId('tool-group-group-tool-1'));
    expect(view.getByTestId('tool-tool-1')).toBeTruthy();
    expect(view.getByText('已读取 1 行')).toBeTruthy();
    await fireEvent.press(view.getByTestId('tool-tool-1'));
    await waitFor(() => expect(view.getByText('file body')).toBeTruthy());

    await event({
      seq: 2,
      type: 'turn.item.completed',
      payload: {
        turnId: 't1',
        item: {
          type: 'reasoning',
          id: 'think-1',
          provider: 'fake',
          status: 'completed',
          summary: ['summary'],
          content: ['content'],
          signature: 'sig-1',
          encrypted: 'enc-1',
        },
      },
    });
    expect(view.getByTestId('thinking-think-1')).toBeTruthy();
    await fireEvent.press(view.getByTestId('thinking-think-1'));
    await waitFor(() => expect(view.getByText(/sig-1/)).toBeTruthy());
    expect(view.getByText(/enc-1/)).toBeTruthy();
  });
});

describe('[mobile-workspace/process-group-merge] 过程组合并', () => {
  it('合并工具、thinking 与 raw 并展示摘要', async () => {
    const view = await renderSession(false);
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'cmd-1',
          name: 'exec_command',
          kind: 'command',
          provider: 'fake',
          status: 'completed',
          input: { command: 'ls' },
          result: 'a',
        },
      },
    });
    await event({
      seq: 2,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'reasoning',
          id: 'think-1',
          provider: 'fake',
          status: 'completed',
          summary: ['summary'],
          content: ['content'],
        },
      },
    });
    await event({
      seq: 3,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'search-1',
          name: 'web_search',
          kind: 'webSearch',
          provider: 'fake',
          status: 'completed',
          input: { query: 'agentgo' },
          result: 'r',
        },
      },
    });
    await event({
      seq: 4,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'raw',
          id: 'raw-1',
          provider: 'fake',
          status: 'completed',
          item: { type: 'agentgo_raw' },
        },
      },
    });

    const group = view.getByTestId('process-group-process-cmd-1');
    expect(view.queryByTestId('tool-cmd-1')).toBeNull();
    expect(group).toHaveTextContent(/过程 · 4 项/);
    expect(group).toHaveTextContent(/命令 1/);
    expect(group).toHaveTextContent(/搜索 1/);
    expect(group).toHaveTextContent(/思考 1/);
    expect(group).toHaveTextContent(/其他 1/);

    await fireEvent.press(group);
    expect(within(group).getByText('▾')).toBeTruthy();
    expect(view.getByTestId('tool-cmd-1')).toBeTruthy();
    expect(view.getByTestId('thinking-think-1')).toBeTruthy();
    expect(view.getByTestId('tool-search-1')).toBeTruthy();
    expect(view.getByTestId('raw-raw-1')).toBeTruthy();
  });
});

describe('[mobile-workspace/process-group-summary] 过程组摘要', () => {
  it('运行中原地显示活动标题与命令预览，完成后原地显示计数与失败且不显示预览行', async () => {
    const view = await renderSession(false);
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'cmd-fail',
          name: 'exec_command',
          kind: 'command',
          provider: 'fake',
          status: 'failed',
          isError: true,
          input: { command: 'false', description: 'Run failing script' },
          result: { content: 'err' },
        },
      },
    });
    await event({
      seq: 2,
      type: 'turn.item.started',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'cmd-run',
          name: 'exec_command',
          kind: 'command',
          provider: 'fake',
          status: 'inProgress',
          input: { command: 'npm test', description: 'Run tests' },
        },
      },
    });
    await event({
      seq: 3,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'reasoning',
          id: 'think-1',
          provider: 'fake',
          status: 'completed',
          summary: [],
          content: ['working'],
        },
      },
    });

    const group = view.getByTestId('process-group-process-cmd-fail');
    expect(group).toHaveTextContent(/Run tests/);
    expect(group).toHaveTextContent(/1 失败/);
    expect(group.props.accessibilityState).toMatchObject({ expanded: false });
    expect(within(group).queryByText('✻')).not.toBeNull();
    expect(view.getByTestId('group-leading-process-cmd-fail')).toBeTruthy();
    expect(group).toHaveTextContent(/^✻.*Run tests.*▸$/);
    expect(view.queryByTestId('process-group-items-process-cmd-fail')).toBeNull();
    expect(view.queryByTestId('tool-cmd-run')).toBeNull();
    const runningPreview = view.getByTestId('process-group-preview-process-cmd-fail');
    expect(runningPreview).toHaveTextContent(/└ \$/);
    expect(runningPreview).toHaveTextContent(/npm test/);

    await event({
      seq: 4,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'cmd-run',
          name: 'exec_command',
          kind: 'command',
          provider: 'fake',
          status: 'completed',
          input: { command: 'npm test', description: 'Run tests' },
          result: { content: 'all green' },
        },
      },
    });
    await waitFor(() =>
      expect(view.getByTestId('process-group-process-cmd-fail')).toHaveTextContent(
        /过程 · 3 项/,
      ),
    );
    const settled = view.getByTestId('process-group-process-cmd-fail');
    expect(settled).toBe(group);
    expect(settled).toHaveTextContent(/1 失败/);
    expect(settled).not.toHaveTextContent(/Run tests/);
    expect(within(settled).queryByText('✻')).toBeNull();
    expect(view.getByTestId('group-leading-process-cmd-fail')).toBeTruthy();
    expect(settled).toHaveTextContent(/▸$/);
    expect(view.queryByTestId('process-group-preview-process-cmd-fail')).toBeNull();
    expect(view.queryByTestId('process-group-items-process-cmd-fail')).toBeNull();
    expect(view.queryByTestId('tool-cmd-run')).toBeNull();
  });

  it('取消结束的过程组折叠态不显示预览行，展开后显示成员', async () => {
    const view = await renderSession(false);
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'cmd-canceled',
          name: 'exec_command',
          kind: 'command',
          provider: 'fake',
          status: 'canceled',
          input: { command: 'sleep 99', description: 'Sleep' },
        },
      },
    });

    const group = await waitFor(() =>
      view.getByTestId('process-group-process-cmd-canceled'),
    );
    expect(group).toHaveTextContent(/过程 · 1 项/);
    expect(view.queryByTestId('process-group-preview-process-cmd-canceled')).toBeNull();

    await fireEvent.press(group);
    expect(view.getByTestId('process-group-items-process-cmd-canceled')).toBeTruthy();
    expect(view.getByTestId('tool-cmd-canceled')).toBeTruthy();
  });
});

describe('[mobile-workspace/process-group-expand] 过程组展开', () => {
  it('点按过程组展开与折叠成员，展开成员保留运行中活动块', async () => {
    const view = await renderSession(false);
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'cmd-1',
          name: 'exec_command',
          kind: 'command',
          provider: 'fake',
          status: 'completed',
          input: { command: 'echo a' },
          result: 'a',
        },
      },
    });
    await event({
      seq: 2,
      type: 'turn.item.started',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'cmd-2',
          name: 'exec_command',
          kind: 'command',
          provider: 'fake',
          status: 'inProgress',
          input: { command: 'npm test', description: 'Run tests' },
        },
      },
    });
    await event({
      seq: 3,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'reasoning',
          id: 'think-1',
          provider: 'fake',
          status: 'completed',
          summary: [],
          content: ['working'],
        },
      },
    });

    const group = view.getByTestId('process-group-process-cmd-1');
    expect(within(group).getByText('▸')).toBeTruthy();
    expect(view.queryByTestId('tool-cmd-1')).toBeNull();
    expect(view.queryByTestId('transcript-expand-all')).toBeNull();
    expect(view.getByTestId('process-group-preview-process-cmd-1')).toHaveTextContent(
      /npm test/,
    );

    await fireEvent.press(group);
    expect(within(group).getByText('▾')).toBeTruthy();
    expect(view.getByTestId('tool-cmd-1')).toBeTruthy();
    expect(view.getByTestId('thinking-think-1')).toBeTruthy();
    const activity = view.getByTestId('tool-cmd-2');
    expect(activity).toHaveTextContent(/Run tests/);
    expect(view.getByTestId('tool-command-cmd-2')).toHaveTextContent(/npm test/);
    expect(view.queryByTestId('process-group-preview-process-cmd-1')).toBeNull();

    await fireEvent.press(group);
    expect(view.queryByTestId('tool-cmd-1')).toBeNull();
    expect(view.getByTestId('process-group-preview-process-cmd-1')).toBeTruthy();
    expect(group).toHaveTextContent(/Run tests/);
  });
});

describe('[mobile-workspace/context-usage-ring] 上下文窗口进度', () => {
  it('显示环、点击详情与阈值', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    expect(view.queryByTestId('context-usage-ring')).toBeNull();

    await event({
      seq: 1,
      type: 'turn.usage',
      turnId: 't1',
      payload: {
        turnId: 't1',
        contextUsage: { usedTokens: 50, windowTokens: 200 },
      },
    });
    const ring = view.getByTestId('context-usage-ring');
    expect(ring.props.accessibilityLabel).toContain('25%');

    await fireEvent.press(ring);
    const details = view.getByTestId('context-usage-details');
    expect(details).toHaveTextContent(/已用 50 \/ 200 tokens/);
    expect(details).toHaveTextContent(/25%/);
    expect(details).toHaveTextContent(/模型/);

    await event({
      seq: 2,
      type: 'turn.usage',
      turnId: 't1',
      payload: {
        turnId: 't1',
        contextUsage: { usedTokens: 120, windowTokens: 200 },
      },
    });
    expect(view.getByTestId('context-usage-ring').props.accessibilityLabel).toContain('60%');

    await event({
      seq: 3,
      type: 'turn.usage',
      turnId: 't1',
      payload: {
        turnId: 't1',
        contextUsage: { usedTokens: 170, windowTokens: 200 },
      },
    });
    expect(view.getByTestId('context-usage-ring').props.accessibilityLabel).toContain('85%');
    expect(view.getByTestId('context-usage-details')).toHaveTextContent(/\/compact/);

    await event({
      seq: 4,
      type: 'turn.usage',
      turnId: 't1',
      payload: {
        turnId: 't1',
        contextUsage: { usedTokens: 250, windowTokens: 200 },
      },
    });
    expect(view.getByTestId('context-usage-details')).toHaveTextContent(/已超窗口/);
  });
});

describe('[mobile-workspace/context-usage-unavailable] 无数据隐藏', () => {
  it('没有 contextUsage 时不显示环', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    expect(view.queryByTestId('context-usage-ring')).toBeNull();
  });
});

describe('[mobile-workspace/settings-tool-blocks-live] 显示工具调用块设置即时生效', () => {
  it('prop 变化后立即重新分组', async () => {
    const view = await renderSession(false);
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'cmd-1',
          name: 'exec_command',
          kind: 'command',
          provider: 'fake',
          status: 'completed',
          result: 'a',
        },
      },
    });
    await event({
      seq: 2,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'reasoning',
          id: 'think-1',
          provider: 'fake',
          status: 'completed',
          summary: [],
          content: ['working'],
        },
      },
    });
    expect(view.getByTestId('process-group-process-cmd-1')).toBeTruthy();

    view.rerender(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        showToolCallBlocks
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );

    await waitFor(() => expect(view.getByTestId('tool-cmd-1')).toBeTruthy());
    expect(view.queryByTestId('process-group-process-cmd-1')).toBeNull();
  });
});

describe('[mobile-workspace/transcript-cli-render] CLI 风格消息流', () => {
  async function renderSession() {
    return render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        showToolCallBlocks
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
  }

  it('工具结果默认预览，展开后完整显示', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'preview-1',
          name: 'Bash',
          kind: 'command',
          provider: 'fake',
          status: 'completed',
          input: { command: 'printf lines' },
          result: 'line 1\nline 2\nline 3\nline 4\nline 5',
        },
      },
    });

    expect(view.getByText('line 1')).toBeTruthy();
    expect(view.getByText('line 2')).toBeTruthy();
    expect(view.queryByText('line 5')).toBeNull();
    await fireEvent.press(view.getByTestId('tool-more-preview-1'));
    await waitFor(() => expect(view.getByText(/line 5/)).toBeTruthy());
    expect(view.getByTestId('tool-input')).toBeTruthy();
  });

  it('文件变更显示 diff 与增删计数', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'edit-1',
          name: 'Edit',
          kind: 'fileChange',
          provider: 'fake',
          status: 'completed',
          input: { file_path: 'src/a.ts' },
          result: {
            content: 'updated',
            structured: {
              filePath: 'src/a.ts',
              structuredPatch: [
                { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] },
              ],
            },
          },
        },
      },
    });

    expect(view.getByText('+1')).toBeTruthy();
    expect(view.getByText('−1')).toBeTruthy();
    await fireEvent.press(view.getByTestId('tool-edit-1'));
    expect(view.getByTestId('tool-diff-edit-1')).toBeTruthy();
    expect(view.getByText(/new/)).toBeTruthy();
    expect(view.getByText('src/a.ts')).toBeTruthy();
  });

  it('助手 Markdown 渲染，原始 HTML 不执行', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: {
        text: '**bold** [bad](javascript:alert(1)) <script>x</script>',
      },
    });

    expect(view.getByTestId('assistant-markdown')).toBeTruthy();
    expect(view.getByText('bold')).toBeTruthy();
    expect(view.getByText(/<script>x<\/script>/)).toBeTruthy();
  });

  it('[mobile-workspace/chat-local-file-link-preview] 点击本地链接打开工作区预览', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.fileContents = { 'videos/out.mp4': { content: 'media', size: 10 } };
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[打开成片](/Users/a/proj/videos/out.mp4)' },
    });
    await fireEvent.press(view.getByText(/打开成片/));
    await waitFor(() => expect(FakeRelay.contentRequests).toContain('videos/out.mp4'));
  });

  it('[mobile-workspace/chat-local-file-relative-link-preview] 相对 Markdown 链接按工作区根打开预览', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.fileContents = {
      'videos/阿切尔比/阿切尔比-退役特辑.mp4': { content: 'media', size: 10 },
    };
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[▶ 查看成片](videos/阿切尔比/阿切尔比-退役特辑.mp4)' },
    });
    await fireEvent.press(view.getByText(/查看成片/));
    await waitFor(() =>
      expect(FakeRelay.contentRequests).toContain('videos/阿切尔比/阿切尔比-退役特辑.mp4'),
    );
  });

  it('[mobile-workspace/chat-local-file-path-preview] 纯文本路径同样打开预览', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.fileContents = { 'videos/out.mp4': { content: 'media', size: 10 } };
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '成片路径：/Users/a/proj/videos/out.mp4' },
    });
    await fireEvent.press(view.getByText('/Users/a/proj/videos/out.mp4'));
    await waitFor(() => expect(FakeRelay.contentRequests).toContain('videos/out.mp4'));
  });

  it('[mobile-workspace/chat-local-file-outside-workspace] 工作区外路径只提示', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[打开](/tmp/secret.mp4)' },
    });
    await fireEvent.press(view.getByText(/打开/));
    expect(view.getByTestId('local-path-notice').props.children).toContain(
      '不在当前会话工作区',
    );
    expect(FakeRelay.contentRequests).toEqual([]);
  });

  it('完成回合显示耗时与 token', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.started',
      turnId: 't1',
      createdAt: 1000,
      payload: { turnId: 't1' },
    });
    await event({
      seq: 2,
      type: 'assistant',
      turnId: 't1',
      rowKind: 'line',
      createdAt: 12000,
      payload: {
        type: 'assistant',
        uuid: 'a1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
      },
    });
    await event({
      seq: 3,
      type: 'turn.completed',
      turnId: 't1',
      createdAt: 13000,
      payload: { turnId: 't1', usage: { inputTokens: 3, outputTokens: 2 } },
    });

    await waitFor(() => expect(view.getByTestId('turn-summary-t1')).toBeTruthy());
    expect(view.getByText(/12s/)).toBeTruthy();
    expect(view.getByText(/5 tokens/)).toBeTruthy();
  });

  it('tool_result 更新不覆盖工具身份', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.item.started',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'identity-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'inProgress',
          input: { file_path: 'a.ts' },
        },
      },
    });
    await event({
      seq: 2,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'identity-1',
          name: 'tool',
          kind: 'other',
          provider: 'fake',
          status: 'completed',
          result: 'file body',
        },
      },
    });

    await waitFor(() =>
      expect(view.getByTestId('tool-group-group-identity-1')).toBeTruthy(),
    );
    await fireEvent.press(view.getByTestId('tool-group-group-identity-1'));
    await waitFor(() => expect(view.getByText('Read')).toBeTruthy());
    expect(view.getByText('已读取 1 行')).toBeTruthy();
    await fireEvent.press(view.getByTestId('tool-identity-1'));
    expect(view.getByText('file body')).toBeTruthy();
  });

  it('[mobile-workspace/running-status-line] 固定文案与元信息顺序，工具活动在对话中显示', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.changeText(view.getByTestId('chat-input'), 'inspect');
    await fireEvent.press(view.getByTestId('send'));
    await event({
      seq: 1,
      type: 'turn.started',
      turnId: 't1',
      createdAt: Date.now() - 2_000,
      payload: { turnId: 't1' },
    });
    let line = view.getByTestId('running-line');
    expect(line).toHaveTextContent(/思考中/);
    expect(within(view.getByTestId('messages')).queryByTestId('running-line')).toBeNull();
    await event({
      seq: 2,
      type: 'turn.item.started',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'tool-read',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'inProgress',
          input: { file_path: 'src/app.ts' },
        },
      },
    });
    await waitFor(() => expect(view.getByText('正在读取 src/app.ts')).toBeTruthy());
    line = view.getByTestId('running-line');
    expect(line).toHaveTextContent(/思考中/);
    expect(line).not.toHaveTextContent(/正在读取/);

    await event({
      seq: 3,
      type: 'turn.usage',
      turnId: 't1',
      payload: { turnId: 't1', usage: { inputTokens: 1_000, outputTokens: 322 } },
    });
    await waitFor(() =>
      expect(view.getByTestId('running-line')).toHaveTextContent(/\(\d+s · ↓ 322 tokens\)/),
    );
    await event({
      seq: 4,
      type: 'turn.usage',
      turnId: 't1',
      payload: { turnId: 't1', contextUsage: { usedTokens: 42, windowTokens: 200 } },
    });
    expect(view.getByTestId('running-line')).toHaveTextContent(/↓ 322 tokens/);

    await event({
      seq: 5,
      type: 'turn.item.started',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'tool-bash',
          name: 'Bash',
          kind: 'command',
          provider: 'fake',
          status: 'inProgress',
          input: {
            command: "sed -n '1,200p' dev-ios.sh",
            description: 'Inspect script',
          },
        },
      },
    });
    await waitFor(() => expect(view.getByText('Inspect script')).toBeTruthy());
    expect(view.getByText("sed -n '1,200p' dev-ios.sh")).toBeTruthy();
    line = view.getByTestId('running-line');
    expect(line).toHaveTextContent(/思考中/);
    expect(line).not.toHaveTextContent(/Inspect script/);
    expect(line).not.toHaveTextContent(/sed -n '1,200p' dev-ios.sh/);

    await event({
      seq: 6,
      type: 'turn.completed',
      turnId: 't1',
      payload: { turnId: 't1' },
    });
    await waitFor(() => expect(view.queryByTestId('running-line')).toBeNull());
  });

  it('[mobile-workspace/running-status-pinned] 固定在输入区上方且 turn 终态隐藏', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.changeText(view.getByTestId('chat-input'), 'finish');
    await fireEvent.press(view.getByTestId('send'));
    await event({
      seq: 1,
      type: 'turn.started',
      turnId: 't1',
      createdAt: Date.now() - 1_000,
      payload: { turnId: 't1' },
    });
    const line = view.getByTestId('running-line');
    expect(line).toHaveTextContent(/思考中/);
    expect(line).toHaveTextContent(/\(\d+s\)/);
    expect(line).not.toHaveTextContent(/esc/);
    expect(within(view.getByTestId('messages')).queryByTestId('running-line')).toBeNull();
    await event({
      seq: 2,
      type: 'turn.completed',
      turnId: 't1',
      payload: { turnId: 't1' },
    });
    await waitFor(() => expect(view.queryByTestId('running-line')).toBeNull());
  });

  it('[mobile-workspace/running-status-stable] 星号槽位固定宽度，文案起点不随帧字形变化', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.changeText(view.getByTestId('chat-input'), 'inspect');
    await fireEvent.press(view.getByTestId('send'));
    await event({
      seq: 1,
      type: 'turn.started',
      turnId: 't1',
      createdAt: Date.now() - 1_000,
      payload: { turnId: 't1' },
    });
    const star = view.getByTestId('running-line-star', { includeHiddenElements: true });
    expect(StyleSheet.flatten(star.props.style)).toMatchObject({
      width: 14,
      flexShrink: 0,
      textAlign: 'center',
    });
    expect(typeof star.props.children).toBe('string');
    expect(view.getByTestId('running-line')).toHaveTextContent(/思考中/);
  });

  it('运行中显示 running 行；取消只显示一条状态行', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.changeText(view.getByTestId('chat-input'), 'run');
    await fireEvent.press(view.getByTestId('send'));
    await event({ seq: 1, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    expect(view.getByTestId('running-line')).toBeTruthy();
    await event({
      seq: 2,
      type: 'turn.canceled',
      turnId: 't1',
      payload: { turnId: 't1', message: 'interrupted' },
    });
    await waitFor(() => expect(view.queryByTestId('running-line')).toBeNull());
    expect(view.getByTestId('turn-status-t1')).toBeTruthy();
    expect(view.queryByTestId('chat-notice')).toBeNull();
  });
});

describe('[mobile-workspace/running-after-user] 工作指示位于用户消息之后', () => {
  it('远端状态先到时不显示工作行，durable 用户行后显示在其后', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );

    await event({
      seq: 1,
      type: 'turn.started',
      turnId: 't1',
      createdAt: Date.now() - 1_000,
      payload: { turnId: 't1', clientTurnId: 'remote-1' },
    });
    await event({
      seq: 2,
      type: 'turn.delta',
      turnId: 't1',
      payload: { turnId: 't1', itemId: 'm1', text: 'working' },
    });
    expect(view.queryByTestId('running-line')).toBeNull();

    await event({
      seq: 3,
      type: 'user',
      turnId: 't1',
      rowKind: 'line',
      payload: { type: 'user', message: { role: 'user', content: 'hello' } },
    });
    await waitFor(() => expect(view.getByTestId('running-line')).toBeTruthy());
    expect(view.getByText('hello')).toBeTruthy();
    expect(view.getByTestId('running-line')).toHaveTextContent(/思考中/);
    expect(within(view.getByTestId('messages')).queryByTestId('running-line')).toBeNull();
    const serialized = JSON.stringify(view.toJSON());
    expect(serialized.indexOf('hello')).toBeLessThan(serialized.indexOf('running-line'));
  });
});

describe('[mobile-workspace/tool-summary-in-place] 摘要行原地更新', () => {
  it('读/搜索摘要运行中显示活动标题，完成后同一摘要行显示计数且不显示预览行', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'read-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'completed',
          input: { file_path: 'a.ts' },
          result: { content: 'l1\nl2', structured: { filePath: 'a.ts' } },
        },
      },
    });
    const group = await waitFor(() => view.getByTestId('tool-group-group-read-1'));
    expect(group).toHaveTextContent(/已读取 1 个文件/);
    expect(group.props.accessibilityState).toMatchObject({ expanded: false });
    expect(view.queryByTestId('tool-read-1')).toBeNull();
    expect(view.queryByTestId('tool-group-items-group-read-1')).toBeNull();
    expect(view.queryByTestId('tool-group-preview-group-read-1')).toBeNull();

    await event({
      seq: 2,
      type: 'turn.item.started',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'read-2',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'inProgress',
          input: { file_path: 'b.ts' },
        },
      },
    });
    await waitFor(() =>
      expect(view.getByTestId('tool-group-group-read-1')).toHaveTextContent(/正在读取 b.ts/),
    );
    const running = view.getByTestId('tool-group-group-read-1');
    expect(running).toBe(group);
    expect(within(running).queryByText('✻')).not.toBeNull();
    expect(view.getByTestId('group-leading-group-read-1')).toBeTruthy();
    expect(running).toHaveTextContent(/^✻.*正在读取 b\.ts.*▸$/);
    const runningPreview = view.getByTestId('tool-group-preview-group-read-1');
    expect(runningPreview).toHaveTextContent(/⎿/);
    expect(runningPreview).toHaveTextContent(/已读取 2 行/);
    expect(view.queryByTestId('tool-group-items-group-read-1')).toBeNull();
    expect(view.queryByTestId('tool-read-2')).toBeNull();

    await event({
      seq: 3,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'read-2',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'completed',
          input: { file_path: 'b.ts' },
          result: { content: 'b1\nb2\nb3', structured: { filePath: 'b.ts' } },
        },
      },
    });
    await waitFor(() =>
      expect(view.getByTestId('tool-group-group-read-1')).toHaveTextContent(
        /已读取 2 个文件/,
      ),
    );
    const settled = view.getByTestId('tool-group-group-read-1');
    expect(settled).toBe(group);
    expect(within(settled).queryByText('✻')).toBeNull();
    expect(view.getByTestId('group-leading-group-read-1')).toBeTruthy();
    expect(settled).toHaveTextContent(/▸$/);
    expect(view.queryByTestId('tool-group-preview-group-read-1')).toBeNull();
    expect(view.queryByTestId('tool-group-items-group-read-1')).toBeNull();
    expect(view.queryByTestId('tool-read-2')).toBeNull();

    await fireEvent.press(settled);
    await waitFor(() => expect(view.getByTestId('tool-read-1')).toBeTruthy());
    expect(view.getByTestId('tool-read-2')).toBeTruthy();
    expect(view.queryByTestId('tool-group-preview-group-read-1')).toBeNull();
  });

  it('[mobile-workspace/tool-activity-block] 摘要在场时后续运行中命令作为独立活动块展示', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.item.completed',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'read-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'completed',
          input: { file_path: 'a.ts' },
          result: { content: 'l1', structured: { filePath: 'a.ts' } },
        },
      },
    });
    await event({
      seq: 2,
      type: 'turn.item.started',
      turnId: 't1',
      payload: {
        turnId: 't1',
        item: {
          type: 'toolCall',
          id: 'tool-bash',
          name: 'Bash',
          kind: 'command',
          provider: 'fake',
          status: 'inProgress',
          input: { command: 'npm test', description: 'Run tests' },
        },
      },
    });

    const group = await waitFor(() => view.getByTestId('tool-group-group-read-1'));
    expect(group).not.toHaveTextContent(/Run tests/);
    expect(view.queryByTestId('tool-group-items-group-read-1')).toBeNull();
    const activity = view.getByTestId('tool-tool-bash');
    expect(activity).toHaveTextContent(/Run tests/);
    expect(activity).not.toHaveTextContent(/Bash/);
    expect(view.getByTestId('tool-command-tool-bash')).toHaveTextContent(/npm test/);
  });
});

describe('[mobile-remote-access/mode-selector] 会话模式选择', () => {
  async function renderSession() {
    return render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
  }

  it('在 Agent 与模型之间显示模式选项', async () => {
    FakeRelay.desiredMode = 'default';
    FakeRelay.agents = [
      {
        id: 'fake-agent',
        name: 'Fake Agent',
        version: '1.0.0',
        inboundProtocol: 'fake',
        switchMode: 'perTurn',
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
        modes: ['default', 'plan', 'auto', 'acceptEdits'],
      },
    ];
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'list_agents')).toBe(true),
    );
    expect(view.getByTestId('mode-pill')).toBeTruthy();
    expect(view.getByText('default')).toBeTruthy();

    await fireEvent.press(view.getByTestId('mode-pill'));
    expect(view.getByTestId('mode-option-plan')).toBeTruthy();
    expect(view.getByTestId('mode-option-acceptEdits')).toBeTruthy();
    expect(view.getByText('plan')).toBeTruthy();
    expect(view.getByText('acceptEdits')).toBeTruthy();
  });

  it('点击弹层外部关闭选择器', async () => {
    FakeRelay.desiredMode = 'default';
    FakeRelay.agents = [
      {
        id: 'fake-agent',
        name: 'Fake Agent',
        version: '1.0.0',
        inboundProtocol: 'fake',
        switchMode: 'perTurn',
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
        modes: ['default', 'plan'],
      },
    ];
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'list_agents')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('mode-pill'));
    expect(view.getByTestId('mode-option-plan')).toBeTruthy();

    await fireEvent.press(view.getByTestId('picker-backdrop'));
    await waitFor(() => expect(view.queryByTestId('mode-option-plan')).toBeNull());
  });

  it('选择模式发送 set_session_mode', async () => {
    FakeRelay.desiredMode = 'default';
    FakeRelay.agents = [
      {
        id: 'fake-agent',
        name: 'Fake Agent',
        version: '1.0.0',
        inboundProtocol: 'fake',
        switchMode: 'perTurn',
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
        modes: ['default', 'plan'],
      },
    ];
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'list_agents')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('mode-pill'));
    await fireEvent.press(view.getByTestId('mode-option-plan'));
    await waitFor(() =>
      expect(
        relay().requests.find((request) => request.method === 'set_session_mode')?.params,
      ).toMatchObject({ sessionId: 's1', mode: 'plan' }),
    );
  });

  it('[mobile-remote-access/set-session-mode-live] 模式切换成功不显示提示', async () => {
    FakeRelay.desiredMode = 'default';
    FakeRelay.switchResponse = {
      effectiveAt: 'current_turn',
      strategy: 'live',
      turnId: 'turn-live',
    };
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'list_agents')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('mode-pill'));
    await fireEvent.press(view.getByTestId('mode-option-plan'));
    await waitFor(() =>
      expect(
        relay().requests.find((request) => request.method === 'set_session_mode')?.params,
      ).toMatchObject({ sessionId: 's1', mode: 'plan' }),
    );
    expect(view.queryByTestId('switch-notice')).toBeNull();
  });

  it('无模式 Agent 显示无模式且不可选择', async () => {
    FakeRelay.desiredMode = undefined;
    FakeRelay.agents = [
      {
        id: 'fake-agent',
        name: 'Fake Agent',
        version: '1.0.0',
        inboundProtocol: 'fake',
        switchMode: 'perTurn',
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
        modes: [],
      },
    ];
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'list_agents')).toBe(true),
    );
    expect(view.getByText('无模式')).toBeTruthy();
  });

  it('durable session.mode.changed 更新选择器', async () => {
    FakeRelay.desiredMode = 'default';
    FakeRelay.agents = [
      {
        id: 'fake-agent',
        name: 'Fake Agent',
        version: '1.0.0',
        inboundProtocol: 'fake',
        switchMode: 'perTurn',
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
        modes: ['default', 'plan'],
      },
    ];
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'list_agents')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'session.mode.changed',
      payload: { mode: 'plan', previousMode: 'default', effectiveAt: 'next_turn' },
    });
    await waitFor(() => expect(view.getByText('plan')).toBeTruthy());
  });

  it('[mobile-workspace/session-event-isolation] 其他会话事件不串入当前会话', async () => {
    FakeRelay.desiredMode = 'default';
    FakeRelay.agents = [
      {
        id: 'fake-agent',
        name: 'Fake Agent',
        version: '1.0.0',
        inboundProtocol: 'fake',
        switchMode: 'perTurn',
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
        modes: ['default', 'plan'],
      },
    ];
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'list_agents')).toBe(true),
    );
    expect(view.getByTestId('mode-pill').props.accessibilityLabel).toBe('模式：default');

    await event({
      seq: 99,
      sessionId: 's2',
      type: 'session.mode.changed',
      payload: { mode: 'plan', previousMode: 'default', effectiveAt: 'next_turn' },
    });
    await event({ seq: 100, sessionId: 's2', type: 'turn.delta', payload: { text: 'foreign' } });

    expect(view.getByTestId('mode-pill').props.accessibilityLabel).toBe('模式：default');
    expect(view.queryByText('foreign')).toBeNull();

    await event({
      seq: 2,
      type: 'session.mode.changed',
      payload: { mode: 'plan', previousMode: 'default', effectiveAt: 'next_turn' },
    });
    await waitFor(() =>
      expect(view.getByTestId('mode-pill').props.accessibilityLabel).toBe('模式：plan'),
    );
  });

  it('[mobile-remote-access/session-relay-error] 共享中继错误显示并在重连后清除', async () => {
    FakeRelay.connectFailure = new Error('连接电脑失败');
    const createRelay = (options: MobileRelayOptions): MobileRelayClient =>
      new FakeRelay(options) as unknown as MobileRelayClient;
    const view = await render(
      <RelayProvider options={relayOptions} createRelay={createRelay}>
        <SessionScreen
          sessionId="s1"
          relayOptions={relayOptions}
          createRelay={createRelay}
        />
      </RelayProvider>,
    );
    await waitFor(() =>
      expect(view.getByTestId('session-error').props.children).toBe('连接电脑失败'),
    );
    expect(relay().requests.some((request) => request.method === 'get_session')).toBe(false);

    FakeRelay.connectFailure = null;
    await act(async () => {
      relay().options.onConnected?.();
    });

    await waitFor(() => expect(view.queryByTestId('session-error')).toBeNull());
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'get_session')).toBe(true),
    );
  });
});

describe('[mobile-workspace/session-model-tree] 模型与思考强度三段选择', () => {
  const MODELS = [
    {
      model: { providerId: 'anthropic', modelId: 'sonnet-5' },
      state: 'available',
      reasons: [],
      route: 'native',
      effectiveEffortLevels: ['low', 'medium', 'high'],
      providerName: 'Anthropic',
      providerOfficial: true,
    },
    {
      model: { providerId: 'custom-1', modelId: 'kimi-k2' },
      state: 'available',
      reasons: [],
      route: 'native',
      effectiveEffortLevels: ['low', 'high'],
      providerName: 'Kimi CN',
      providerOfficial: false,
    },
  ];

  async function renderSession(): Promise<ReturnType<typeof render>> {
    return render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
  }

  it('[mobile-workspace/model-restarted] 模型 restart 切换成功不显示提示', async () => {
    FakeRelay.models = MODELS;
    FakeRelay.desiredModel = { providerId: 'anthropic', modelId: 'sonnet-5' };
    FakeRelay.desiredEffort = 'medium';
    FakeRelay.switchResponse = {
      effectiveAt: 'current_turn',
      strategy: 'restart',
      turnId: 'turn-restart',
    };
    const view = await renderSession();
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    await fireEvent.press(view.getByTestId('model-tree-trigger'));
    await fireEvent.press(view.getByTestId('model-tree-provider-custom-1'));
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'set_session_model')).toBe(true),
    );
    expect(view.queryByTestId('switch-notice')).toBeNull();
  });

  it('切换供应商采用预设默认，显式选择后切回恢复用户选择', async () => {
    const models = [
      ...MODELS,
      {
        model: { providerId: 'custom-1', modelId: 'kimi-k3' },
        state: 'available',
        reasons: [],
        route: 'gateway',
        effectiveEffortLevels: ['low', 'medium', 'high'],
        providerName: 'Kimi CN',
        providerOfficial: false,
      },
    ];
    FakeRelay.models = models;
    FakeRelay.providerDefaults = [
      { providerId: 'custom-1', modelId: 'kimi-k3', effort: 'high' },
    ];
    FakeRelay.desiredModel = { providerId: 'anthropic', modelId: 'sonnet-5' };
    FakeRelay.desiredEffort = 'medium';
    const view = await renderSession();
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );

    await fireEvent.press(view.getByTestId('model-tree-trigger'));
    await fireEvent.press(view.getByTestId('model-tree-provider-custom-1'));
    await waitFor(() =>
      expect(
        relay().requests.find((request) => request.method === 'set_session_model')?.params,
      ).toMatchObject({
        model: { providerId: 'custom-1', modelId: 'kimi-k3' },
        effort: 'high',
        rememberModel: true,
        rememberEffort: true,
      }),
    );

    await fireEvent.press(view.getByTestId('model-tree-model-custom-1/kimi-k2'));
    await waitFor(() =>
      expect(
        relay().requests.filter((request) => request.method === 'set_session_model').at(-1)
          ?.params,
      ).toMatchObject({ model: { providerId: 'custom-1', modelId: 'kimi-k2' } }),
    );
    await fireEvent.press(view.getByTestId('model-tree-provider-anthropic'));
    await fireEvent.press(view.getByTestId('model-tree-provider-custom-1'));
    await waitFor(() =>
      expect(
        relay().requests.filter((request) => request.method === 'set_session_model').at(-1)
          ?.params,
      ).toMatchObject({
        model: { providerId: 'custom-1', modelId: 'kimi-k2' },
        effort: 'high',
      }),
    );
  });

  it('打开三段级联，供应商/模型保持打开，强度关闭', async () => {
    FakeRelay.models = MODELS;
    FakeRelay.desiredModel = { providerId: 'anthropic', modelId: 'sonnet-5' };
    FakeRelay.desiredEffort = 'medium';
    const view = await renderSession();
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );

    expect(
      view.getByTestId('model-tree-trigger').props.accessibilityLabel,
    ).toContain('Anthropic · sonnet-5 · medium');

    await fireEvent.press(view.getByTestId('model-tree-trigger'));
    expect(view.getByTestId('model-tree-sheet')).toBeTruthy();
    expect(view.getByText('Anthropic（官方）')).toBeTruthy();
    expect(view.getByText('Kimi CN（已添加）')).toBeTruthy();
    expect(view.getByTestId('model-tree-model-anthropic/sonnet-5')).toBeTruthy();
    expect(
      view.getByTestId('model-tree-effort-medium').props.accessibilityState.selected,
    ).toBe(true);

    await fireEvent.press(view.getByTestId('model-tree-provider-custom-1'));
    await waitFor(() =>
      expect(
        relay().requests.find((request) => request.method === 'set_session_model')
          ?.params,
      ).toMatchObject({
        sessionId: 's1',
        model: { providerId: 'custom-1', modelId: 'kimi-k2' },
        effort: 'low',
      }),
    );
    expect(view.getByTestId('model-tree-sheet')).toBeTruthy();
    expect(view.queryByTestId('model-tree-model-anthropic/sonnet-5')).toBeNull();
    expect(view.queryByTestId('model-tree-effort-medium')).toBeNull();

    await fireEvent.press(view.getByTestId('model-tree-effort-high'));
    await waitFor(() =>
      expect(
        relay()
          .requests.filter((request) => request.method === 'set_session_model')
          .at(-1)?.params,
      ).toMatchObject({
        model: { providerId: 'custom-1', modelId: 'kimi-k2' },
        effort: 'high',
      }),
    );
    await waitFor(() => expect(view.queryByTestId('model-tree-sheet')).toBeNull());
    expect(
      view.getByTestId('model-tree-trigger').props.accessibilityLabel,
    ).toContain('Kimi CN · kimi-k2 · high');
  });

  it('[mobile-workspace/session-model-cli-catalog] 展示 CLI 具体模型且无 default', async () => {
    FakeRelay.models = [
      {
        model: { providerId: 'openai', modelId: 'gpt-6.2-sol' },
        state: 'available',
        reasons: [],
        route: 'native',
        effectiveEffortLevels: ['low', 'medium', 'high'],
        providerName: 'OpenAI',
        providerOfficial: true,
      },
      {
        model: { providerId: 'openai', modelId: 'gpt-6.2-astra' },
        state: 'available',
        reasons: [],
        route: 'native',
        effectiveEffortLevels: ['low', 'medium', 'high'],
        providerName: 'OpenAI',
        providerOfficial: true,
      },
    ];
    FakeRelay.desiredModel = { providerId: 'openai', modelId: 'gpt-6.2-sol' };
    FakeRelay.desiredEffort = 'medium';
    const view = await renderSession();
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    await fireEvent.press(view.getByTestId('model-tree-trigger'));
    expect(view.getByText('OpenAI（官方）')).toBeTruthy();
    expect(view.getByTestId('model-tree-model-openai/gpt-6.2-sol')).toBeTruthy();
    expect(view.getByTestId('model-tree-model-openai/gpt-6.2-astra')).toBeTruthy();
    expect(view.queryByTestId('model-tree-model-openai/default')).toBeNull();
  });

  it('[mobile-workspace/session-model-tree-empty] 空模型仍可调整思考强度', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    expect(
      view.getByTestId('model-tree-trigger').props.accessibilityLabel,
    ).toContain('默认模型 · medium');

    await fireEvent.press(view.getByTestId('model-tree-trigger'));
    expect(view.getByTestId('model-tree-empty-providers')).toBeTruthy();
    expect(view.getByTestId('model-tree-empty-models')).toBeTruthy();

    await fireEvent.press(view.getByTestId('model-tree-effort-high'));
    await waitFor(() => expect(view.queryByTestId('model-tree-sheet')).toBeNull());
    expect(
      view.getByTestId('model-tree-trigger').props.accessibilityLabel,
    ).toContain('high');
    expect(
      relay().requests.some((request) => request.method === 'set_session_model'),
    ).toBe(false);
  });

  it('[mobile-workspace/session-model-tree-unavailable] 不可用模型禁用', async () => {
    FakeRelay.models = [
      {
        model: { providerId: 'fake', modelId: 'broken' },
        state: 'unavailable',
        reasons: ['no_credential'],
        route: 'native',
        effectiveEffortLevels: ['low', 'medium', 'high'],
        providerName: 'Fake',
        providerOfficial: true,
      },
    ];
    const view = await renderSession();
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    await fireEvent.press(view.getByTestId('model-tree-trigger'));

    const option = view.getByTestId('model-tree-model-fake/broken');
    expect(option.props.accessibilityState.disabled).toBe(true);
    expect(view.getByText(/不可用/)).toBeTruthy();
    await fireEvent.press(option);
    expect(
      relay().requests.some((request) => request.method === 'set_session_model'),
    ).toBe(false);
  });

  it('ended 时禁用模型选择入口', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    await event({
      seq: 1,
      type: 'session.status.changed',
      payload: { status: 'ended' },
    });
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('ended'),
    );
    const trigger = view.getByTestId('model-tree-trigger');
    expect(trigger.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(trigger);
    expect(view.queryByTestId('model-tree-sheet')).toBeNull();
  });
});

function scrollEvent(y: number, contentHeight: number, viewportHeight: number) {
  return {
    nativeEvent: {
      contentOffset: { y },
      contentSize: { height: contentHeight, width: 400 },
      layoutMeasurement: { height: viewportHeight, width: 400 },
    },
  };
}

function layoutEvent(height: number) {
  return {
    nativeEvent: {
      layout: { x: 0, y: 0, width: 400, height },
    },
  };
}

/** 先离开顶部再滚回顶部，触发真实上翻自动加载（首次观测不触发）。 */
async function scrollMessagesToTop(
  view: Awaited<ReturnType<typeof render>>,
): Promise<void> {
  const messages = view.getByTestId('messages');
  await fireEvent(messages, 'scroll', scrollEvent(500, 1200, 400));
  await fireEvent(messages, 'scroll', scrollEvent(0, 1200, 400));
}

function renderScreen(sessionId = 's1') {
  return render(
    <SessionScreen
      sessionId={sessionId}
      relayOptions={relayOptions}
      createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
    />,
  );
}

describe('[mobile-workspace/auto-scroll-follow] 滚动跟随', () => {
  it('位于底部时内容变化滚到底部', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;
    scrollToEnd.mockClear();

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    await fireEvent(messages, 'contentSizeChange', 400, 1100);

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('内容增长但 offset 未变化时保持底部跟随', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    scrollToEnd.mockClear();

    // A layout-induced scroll after content growth: contentSize changed but the
    // offset did not. It must not clear the follow intent.
    await fireEvent(messages, 'scroll', scrollEvent(700, 1100, 300));
    await fireEvent(messages, 'contentSizeChange', 400, 1100);

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('内容尺寸变化后在下一帧重新锚定底部', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    scrollToEnd.mockClear();

    // Fabric may deliver the content-size event before the pending layout
    // mount items are applied, so the immediate scrollToEnd can no-op.
    await fireEvent(messages, 'contentSizeChange', 400, 1100);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
  });

  it('离开底部后内容尺寸变化的下一帧不滚动', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(100, 1000, 300));
    scrollToEnd.mockClear();

    await fireEvent(messages, 'contentSizeChange', 400, 1100);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('手势结束后按最终位置判定底部跟随', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    // The throttled onScroll stream stopped short of the bottom; the gesture
    // actually settled at the bottom.
    await fireEvent(messages, 'scroll', scrollEvent(600, 1000, 300));
    await fireEvent(messages, 'momentumScrollEnd', scrollEvent(700, 1000, 300));
    scrollToEnd.mockClear();

    await fireEvent(messages, 'contentSizeChange', 400, 1100);

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('内容增长但 offset 未变化时保持已离开状态', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(100, 1000, 300));
    scrollToEnd.mockClear();

    await fireEvent(messages, 'scroll', scrollEvent(100, 1100, 300));
    await fireEvent(messages, 'contentSizeChange', 400, 1100);

    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('远端 durable 用户消息到达时跟随到底部', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    scrollToEnd.mockClear();

    await event({
      seq: 1,
      type: 'user',
      turnId: 't1',
      rowKind: 'line',
      payload: { type: 'user', message: { role: 'user', content: 'remote hello' } },
    });
    await waitFor(() => expect(view.getByText('remote hello')).toBeTruthy());

    await fireEvent(messages, 'scroll', scrollEvent(700, 1100, 300));
    await fireEvent(messages, 'contentSizeChange', 400, 1100);

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('离开底部后内容变化不滚动', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;
    scrollToEnd.mockClear();

    await fireEvent(messages, 'scroll', scrollEvent(100, 1000, 300));
    await fireEvent(messages, 'contentSizeChange', 400, 1100);

    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('切换会话后重置为跟随', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(100, 1000, 300));
    scrollToEnd.mockClear();

    view.rerender(
      <SessionScreen
        sessionId="s2"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );

    await waitFor(() => expect(scrollToEnd).toHaveBeenCalled());
  });
});

describe('[mobile-workspace/auto-scroll-viewport-anchor] 视口高度变化保持底部', () => {
  it('首次 layout 只记录基线，不滚动', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;
    scrollToEnd.mockClear();

    await fireEvent(messages, 'layout', layoutEvent(300));

    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('位于底部时视口缩小重新锚定底部', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    await fireEvent(messages, 'layout', layoutEvent(300));
    scrollToEnd.mockClear();

    // “中断”行挂载：viewport 从 300 缩到 262，offset 未变。
    await fireEvent(messages, 'layout', layoutEvent(262));

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('位于底部时视口增大仍锚定底部', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    await fireEvent(messages, 'layout', layoutEvent(300));
    scrollToEnd.mockClear();

    // “中断”行卸载：viewport 从 300 涨到 338。
    await fireEvent(messages, 'layout', layoutEvent(338));

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('离开底部时视口变化不滚动', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(100, 1000, 300));
    await fireEvent(messages, 'layout', layoutEvent(300));
    scrollToEnd.mockClear();

    await fireEvent(messages, 'layout', layoutEvent(262));

    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('视口高度差在 1dp 内不滚动', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    await fireEvent(messages, 'layout', layoutEvent(300));
    scrollToEnd.mockClear();

    await fireEvent(messages, 'layout', layoutEvent(301));

    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('补偿滚动后仍保持底部跟随', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    await fireEvent(messages, 'layout', layoutEvent(300));
    scrollToEnd.mockClear();
    await fireEvent(messages, 'layout', layoutEvent(262));

    // 程序化 scrollToEnd 后 native 回报的新底部位置。
    await fireEvent(messages, 'scroll', scrollEvent(738, 1000, 262));
    scrollToEnd.mockClear();
    await fireEvent(messages, 'contentSizeChange', 400, 1100);

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('运行状态下的布局变化仍保持底部', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(700, 1000, 300));
    await fireEvent(messages, 'layout', layoutEvent(300));
    await event({ seq: 1, type: 'session.status.changed', payload: { status: 'running' } });
    await event({ seq: 2, type: 'turn.started', turnId: 't1', payload: { turnId: 't1' } });
    scrollToEnd.mockClear();

    // 键盘/输入区布局变化导致 viewport 缩小。
    await fireEvent(messages, 'layout', layoutEvent(262));

    expect(scrollToEnd).toHaveBeenCalled();
  });
});

describe('[mobile-workspace/auto-scroll-send] 发送消息定位底部', () => {
  it('发送消息时即使已离开底部也滚到底部', async () => {
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(100, 1000, 300));
    scrollToEnd.mockClear();

    await fireEvent.changeText(view.getByTestId('chat-input'), 'hello');
    await fireEvent.press(view.getByTestId('send'));

    expect(scrollToEnd).toHaveBeenCalled();
  });
});

describe('[mobile-workspace/mobile-slash-commands] 手机命令面板', () => {
  beforeEach(() => {
    FakeRelay.commands = [
      {
        name: 'review',
        description: 'Review changes',
        argumentHint: '<path>',
        source: 'fake',
      },
      { name: 'test', description: 'Run tests', source: 'fake' },
    ];
    FakeRelay.commandState = 'ready';
    FakeRelay.commandCode = undefined;
    FakeRelay.startTurnError = undefined;
  });

  async function renderScreen(): Promise<ReturnType<typeof render>> {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    return view;
  }

  it('shows commands and inserts the selected one without sending', async () => {
    const view = await renderScreen();
    await fireEvent.changeText(view.getByTestId('chat-input'), '/');
    await waitFor(() => expect(view.getByTestId('command-item-review')).toBeTruthy());
    expect(view.getByText('Review changes')).toBeTruthy();

    await fireEvent.press(view.getByTestId('command-item-review'));
    expect(view.getByTestId('chat-input').props.value).toBe('/review ');
    expect(relay().requests.some((request) => request.method === 'start_turn')).toBe(false);
  });

  it('shows the unsupported state without blocking normal input', async () => {
    FakeRelay.commands = [];
    FakeRelay.commandState = 'unsupported';
    const view = await renderScreen();
    await fireEvent.changeText(view.getByTestId('chat-input'), '/');
    await waitFor(() => expect(view.getByText('该 Agent 不支持斜杠命令')).toBeTruthy());
  });

  it('[mobile-workspace/mobile-slash-reasons] shows the gateway reason', async () => {
    FakeRelay.commands = [];
    FakeRelay.commandState = 'unavailable';
    FakeRelay.commandCode = 'probe_requires_turn';
    const view = await renderScreen();
    await fireEvent.changeText(view.getByTestId('chat-input'), '/');
    await waitFor(() => expect(view.getByText('发送一条普通消息后可用')).toBeTruthy());
  });

  it('[mobile-workspace/mobile-slash-reasons] shows the login reason', async () => {
    FakeRelay.commands = [];
    FakeRelay.commandState = 'error';
    FakeRelay.commandCode = 'unauthenticated';
    const view = await renderScreen();
    await fireEvent.changeText(view.getByTestId('chat-input'), '/');
    await waitFor(() => expect(view.getByText('请先登录该 Agent')).toBeTruthy());
  });

  it('[mobile-workspace/mobile-slash-running] 运行中不显示发送入口并保留输入', async () => {
    const view = await renderScreen();
    await event({ type: 'turn.started', turnId: 't1', seq: 1 });
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('running'),
    );

    await fireEvent.changeText(view.getByTestId('chat-input'), '/review');
    await waitFor(() => expect(view.getByTestId('command-item-review')).toBeTruthy());
    await fireEvent.press(view.getByTestId('command-item-review'));

    expect(view.getByTestId('chat-input').props.value).toBe('/review ');
    expect(view.queryByTestId('send')).toBeNull();
    expect(view.getByTestId('interrupt')).toBeTruthy();
    expect(relay().requests.some((request) => request.method === 'start_turn')).toBe(false);
  });
});

describe('[mobile-workspace/mobile-slash-rollback] 发送失败回滚', () => {
  it('removes the optimistic message and returns to idle when start_turn is rejected', async () => {
    FakeRelay.commands = [];
    FakeRelay.commandState = 'ready';
    FakeRelay.startTurnError = 'upstream exploded';
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    await fireEvent.changeText(view.getByTestId('chat-input'), '/review');
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() =>
      expect(view.getByTestId('chat-input').props.value).toBe('/review'),
    );
    expect(view.queryByText('/review')).toBeNull();
    expect(view.getByTestId('session-toast')).toHaveTextContent(/操作失败，请重试/);
    expect(view.queryByTestId('session-error')).toBeNull();
    expect(view.getByTestId('session-status').props.children).toBe('completed');
  });
});

describe('[mobile-remote-access/desktop-offline-session-hint] 电脑离线发送提示', () => {
  it('发送时电脑离线回滚消息并显示「电脑端未连接」', async () => {
    FakeRelay.commands = [];
    FakeRelay.commandState = 'ready';
    FakeRelay.startTurnError = 'desktop offline';
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        appError="desktop offline"
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    expect(view.getByTestId('app-error')).toHaveTextContent(/电脑端未连接/);
    await fireEvent.changeText(view.getByTestId('chat-input'), 'hello desktop');
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() =>
      expect(view.getByTestId('chat-input').props.value).toBe('hello desktop'),
    );
    expect(view.queryByText('hello desktop')).toBeNull();
    expect(view.getByTestId('session-toast')).toHaveTextContent(/电脑端未连接/);
    expect(view.getByTestId('app-error')).toBeTruthy();
    expect(view.getByTestId('session-toast')).not.toHaveTextContent('服务器暂未响应');
    expect(view.getByTestId('session-toast')).not.toHaveTextContent('连接超时');
    expect(view.queryByTestId('session-error')).toBeNull();
    FakeRelay.startTurnError = undefined;
  });
});

describe('[mobile-workspace/session-model-auth-hidden] 未登录官方模型隐藏', () => {
  async function renderSession(): Promise<ReturnType<typeof render>> {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    return view;
  }

  const UNAUTHENTICATED_OFFICIAL = [
    {
      model: { providerId: 'anthropic', modelId: 'opus' },
      state: 'unavailable',
      reasons: ['agent_not_authenticated'],
      route: 'native',
      effectiveEffortLevels: ['low', 'medium', 'high'],
      providerName: 'Anthropic',
      providerOfficial: true,
    },
    {
      model: { providerId: 'anthropic', modelId: 'sonnet' },
      state: 'unavailable',
      reasons: ['agent_not_authenticated'],
      route: 'native',
      effectiveEffortLevels: ['low', 'medium', 'high'],
      providerName: 'Anthropic',
      providerOfficial: true,
    },
  ];

  const AVAILABLE_CUSTOM = {
    model: { providerId: 'custom-1', modelId: 'kimi-k2' },
    state: 'available',
    reasons: [],
    route: 'native',
    effectiveEffortLevels: ['medium', 'high'],
    providerName: 'Kimi CN',
    providerOfficial: false,
  };

  it('[mobile-workspace/session-model-auth-fallback] 自动回退到已添加供应商且只写入一次', async () => {
    FakeRelay.models = [...UNAUTHENTICATED_OFFICIAL, AVAILABLE_CUSTOM];
    FakeRelay.desiredModel = { providerId: 'anthropic', modelId: 'opus' };
    FakeRelay.desiredEffort = 'low';
    const view = await renderSession();

    await waitFor(() =>
      expect(
        view.getByTestId('model-tree-trigger').props.accessibilityLabel,
      ).toContain('Kimi CN · kimi-k2 · medium'),
    );
    const writes = relay().requests.filter(
      (request) => request.method === 'set_session_model',
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.params).toMatchObject({
      sessionId: 's1',
      model: { providerId: 'custom-1', modelId: 'kimi-k2' },
      effort: 'medium',
      autoFallback: true,
    });

    await fireEvent.press(view.getByTestId('model-tree-trigger'));
    expect(view.queryByTestId('model-tree-provider-anthropic')).toBeNull();
    expect(view.queryByTestId('model-tree-model-anthropic/opus')).toBeNull();
    expect(view.queryByTestId('model-tree-model-anthropic/sonnet')).toBeNull();
    expect(view.getByTestId('model-tree-provider-custom-1')).toBeTruthy();
    expect(view.getByTestId('model-tree-model-custom-1/kimi-k2')).toBeTruthy();

    await act(async () => {
      await Promise.resolve();
    });
    expect(
      relay().requests.filter((request) => request.method === 'set_session_model'),
    ).toHaveLength(1);
  });

  it('[mobile-workspace/model-adjusted-transcript-note] 自动调整显示为时间线分割线', async () => {
    const view = await renderSession();
    await event({
      type: 'session.model.changed',
      seq: 1,
      payload: {
        model: { providerId: 'custom-1', modelId: 'kimi-k2' },
        previousModel: { providerId: 'anthropic', modelId: 'opus' },
        reason: 'auto_fallback',
      },
    });
    await waitFor(() => expect(view.getByTestId('model-switch')).toBeTruthy());
    expect(view.getByText('模型已调整为 kimi-k2')).toBeTruthy();

    await event({
      type: 'turn.completed',
      turnId: 't1',
      seq: 2,
      payload: { turnId: 't1' },
    });
    expect(view.getByText('模型已调整为 kimi-k2')).toBeTruthy();
  });

  it('[mobile-workspace/session-model-auth-empty] 未登录空态禁用发送', async () => {
    FakeRelay.models = [...UNAUTHENTICATED_OFFICIAL];
    FakeRelay.desiredModel = { providerId: 'anthropic', modelId: 'opus' };
    FakeRelay.desiredEffort = 'low';
    const view = await renderSession();

    await waitFor(() =>
      expect(
        view.getByTestId('model-tree-trigger').props.accessibilityLabel,
      ).toContain('官方模型未登录'),
    );
    await fireEvent.press(view.getByTestId('model-tree-trigger'));
    expect(view.getByTestId('model-tree-empty-providers').props.children).toContain(
      '官方模型未登录',
    );
    expect(view.getByTestId('model-tree-empty-models').props.children).toContain(
      '官方模型未登录',
    );

    await fireEvent.press(view.getByTestId('model-tree-effort-high'));
    expect(
      view.getByTestId('model-tree-trigger').props.accessibilityLabel,
    ).toContain('· high');
    expect(
      relay().requests.filter((request) => request.method === 'set_session_model'),
    ).toHaveLength(0);
    expect(view.getByTestId('model-blocked-hint').props.children).toBe(
      '未登录，请先登录 Agent 或添加模型供应商',
    );

    const send = view.getByTestId('send');
    expect(send.props.accessibilityState.disabled).toBe(true);
    await fireEvent.changeText(view.getByTestId('chat-input'), 'hello');
    await fireEvent.press(send);
    expect(relay().requests.some((request) => request.method === 'start_turn')).toBe(false);
  });
});

async function renderSession(showToolCallBlocks = true) {
  return render(
    <SessionScreen
      sessionId="s1"
      relayOptions={relayOptions}
      showToolCallBlocks={showToolCallBlocks}
      createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
    />,
  );
}

function durableAssistantTool(seq: number, turnId = 't1'): MobileEvent {
  const id = `cmd-${seq}`;
  return {
    seq,
    sessionId: 's1',
    turnId,
    type: 'assistant',
    payloadJson: JSON.stringify({
      type: 'assistant',
      uuid: `a${seq}`,
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id,
            name: 'exec_command',
            input: { command: 'ls' },
          },
        ],
      },
    }),
    createdAt: seq,
    rowKind: 'line',
  };
}

function durableUserMessage(seq: number): MobileEvent {
  return {
    seq,
    sessionId: 's1',
    type: 'user',
    payloadJson: JSON.stringify({
      type: 'user',
      uuid: `u${seq}`,
      message: { role: 'user', content: `message ${seq}` },
    }),
    createdAt: seq,
    rowKind: 'line',
  };
}

function seedMessages(first: number, last: number): void {
  FakeRelay.events = Array.from({ length: last - first + 1 }, (_, index) =>
    durableUserMessage(first + index),
  );
  FakeRelay.sessionLastSeq = last;
}

describe('[mobile-remote-access/cold-start-hydrate] 冷启动水合', () => {
  it('只加载最新一页历史后建立订阅', async () => {
    FakeRelay.sessionLastSeq = 7;
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(FakeRelay.listCalls[0]).toEqual({ beforeSeq: 8, limit: 20 });
    expect(FakeRelay.listCalls.some((call) => call.afterSeq === 0)).toBe(false);
    expect(FakeRelay.subscribeCalls[0]).toBe('s1');
    view.unmount();
  });
});

describe('[mobile-remote-access/hydrate-failure-no-skip] 水合失败不跳过历史', () => {
  it('首次加载失败不订阅，重试仍加载最新窗口', async () => {
    FakeRelay.sessionLastSeq = 9;
    FakeRelay.listFailures = 1;
    const view = await renderSession();
    await waitFor(
      () =>
        expect(
          FakeRelay.calls.filter((call) => call === 'list_session_events'),
        ).toHaveLength(2),
      { timeout: 3_000 },
    );
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(FakeRelay.calls.indexOf('subscribe')).toBeGreaterThan(
      FakeRelay.calls.lastIndexOf('list_session_events'),
    );
    expect(FakeRelay.subscribeCalls[0]).toBe('s1');
    expect(FakeRelay.listCalls[0]).toEqual({ beforeSeq: 10, limit: 20 });
    view.unmount();
  });
});

describe('[mobile-remote-access/reconnect-resume] 重连只补游标', () => {
  it('同进程重连不再全量加载历史', async () => {
    FakeRelay.sessionLastSeq = 7;
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    const listCount = FakeRelay.listCalls.length;
    await act(async () => {
      relay().options.onDisconnected?.();
      relay().options.onConnected?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(2));
    expect(FakeRelay.listCalls).toHaveLength(listCount);
    expect(FakeRelay.subscribeCalls[1]).toBe('s1');
    view.unmount();
  });
});

describe('[mobile-remote-access/scroll-back-history] 上翻按需加载更早历史', () => {
  it('首屏只显示最新一页，上翻到顶自动前置更早消息', async () => {
    seedMessages(1, 45);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(FakeRelay.listCalls[0]).toEqual({ beforeSeq: 46, limit: 20 });
    expect(view.getByText('message 45')).toBeTruthy();
    expect(view.getByText('message 26')).toBeTruthy();
    expect(view.queryByText('message 25')).toBeNull();
    expect(view.queryByTestId('load-older')).toBeNull();

    await scrollMessagesToTop(view);
    await waitFor(() => expect(view.getByText('message 25')).toBeTruthy());
    expect(view.getByText('message 1')).toBeTruthy();
    expect(FakeRelay.listCalls[1]).toEqual({ beforeSeq: 26, limit: 40 });
    await waitFor(() => expect(view.queryByTestId('older-history')).toBeNull());
    view.unmount();
  });
});

describe('[mobile-remote-access/scroll-back-no-more] 到达最早游标停止', () => {
  it('空页后不再请求更早历史', async () => {
    seedMessages(1, 45);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(view.queryByTestId('load-older')).toBeNull();

    // The daemon no longer has rows before the loaded window.
    FakeRelay.events = [];
    await scrollMessagesToTop(view);
    await waitFor(() => expect(FakeRelay.listCalls).toHaveLength(2));
    await waitFor(() => expect(view.queryByTestId('older-history')).toBeNull());

    await scrollMessagesToTop(view);
    await act(async () => {
      await Promise.resolve();
    });
    expect(FakeRelay.listCalls).toHaveLength(2);
    view.unmount();
  });
});

describe('[mobile-remote-access/history-page-failure] 更早页失败保留内容', () => {
  it('保留已加载内容并可通过顶部错误重试', async () => {
    seedMessages(1, 45);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    FakeRelay.listFailures = 1;

    await scrollMessagesToTop(view);
    expect(await view.findByTestId('older-history-error')).toBeTruthy();
    expect(view.getByText('message 45')).toBeTruthy();
    expect(view.getByText('message 26')).toBeTruthy();
    expect(view.queryByText('message 25')).toBeNull();
    expect(view.getByTestId('older-history')).toBeTruthy();

    // The failed request used the 40-event page size; the retry must halve it.
    expect(FakeRelay.listCalls[1]).toEqual({ beforeSeq: 26, limit: 40 });
    await fireEvent.press(view.getByTestId('older-history-error-retry'));
    await waitFor(() => expect(view.getByText('message 25')).toBeTruthy());
    expect(view.getByText('message 16')).toBeTruthy();
    expect(view.queryByText('message 1')).toBeNull();
    expect(view.queryByTestId('older-history')).toBeNull();
    expect(FakeRelay.listCalls[2]).toEqual({ beforeSeq: 26, limit: 20 });

    await scrollMessagesToTop(view);
    await waitFor(() => expect(view.getByText('message 1')).toBeTruthy());
    await waitFor(() => expect(view.queryByTestId('older-history')).toBeNull());
    expect(FakeRelay.listCalls[3]).toEqual({ beforeSeq: 6, limit: 40 });
    view.unmount();
  });
});

describe('[mobile-workspace/process-group-stable-key] 前置合并保持分组标识', () => {
  it('前置过程事件并入顶部过程组后保持 process-group 标识', async () => {
    FakeRelay.events = Array.from({ length: 30 }, (_, index) =>
      durableAssistantTool(index + 1),
    );
    FakeRelay.sessionLastSeq = 30;
    const view = await renderSession(false);
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(view.getByTestId('process-group-process-cmd-11')).toBeTruthy();

    await scrollMessagesToTop(view);
    await waitFor(() => expect(FakeRelay.listCalls).toHaveLength(2));
    await waitFor(() =>
      expect(view.getByTestId('process-group-process-cmd-11')).toHaveTextContent(
        /正在运行命令/,
      ),
    );
    expect(view.queryByTestId('process-group-process-cmd-1')).toBeNull();
    await fireEvent.press(view.getByTestId('process-group-process-cmd-11'));
    const items = view.getByTestId('process-group-items-process-cmd-11');
    expect(within(items).getByTestId('tool-cmd-1')).toBeTruthy();
    expect(within(items).getByTestId('tool-cmd-30')).toBeTruthy();
    view.unmount();
  });
});

describe('[mobile-workspace/load-earlier-no-auto-continuation] 前置无可视增量不自动续拉', () => {
  it('[mobile-remote-access/scroll-back-invisible-no-auto-continuation] 前置页没有内容高度增长时只加载一页，再次顶部手势才请求下一页', async () => {
    seedMessages(1, 120);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    const messages = view.getByTestId('messages');
    await fireEvent(messages, 'layout', layoutEvent(400));
    await fireEvent(messages, 'scroll', scrollEvent(500, 1200, 400));
    await fireEvent(messages, 'scroll', scrollEvent(0, 1200, 400));
    await waitFor(() => expect(FakeRelay.listCalls).toHaveLength(2));
    expect(FakeRelay.listCalls[1]).toEqual({ beforeSeq: 101, limit: 40 });
    await waitFor(() => expect(view.getByText('message 100')).toBeTruthy());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(FakeRelay.listCalls).toHaveLength(2);

    await fireEvent(messages, 'scrollEndDrag', scrollEvent(0, 1200, 400));
    await waitFor(() => expect(FakeRelay.listCalls).toHaveLength(3));
    expect(FakeRelay.listCalls[2]).toEqual({ beforeSeq: 61, limit: 50 });
    view.unmount();
  });

  it('前置页带来内容高度增长后同样不自动续拉', async () => {
    seedMessages(1, 120);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    const messages = view.getByTestId('messages');
    await fireEvent(messages, 'layout', layoutEvent(400));
    let release!: () => void;
    FakeRelay.listGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await fireEvent(messages, 'scroll', scrollEvent(500, 1200, 400));
    await fireEvent(messages, 'scroll', scrollEvent(0, 1200, 400));
    await waitFor(() => expect(FakeRelay.listCalls).toHaveLength(2));
    await fireEvent(messages, 'contentSizeChange', 400, 1600);
    release();
    FakeRelay.listGate = null;
    await waitFor(() => expect(view.getByText('message 100')).toBeTruthy());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(FakeRelay.listCalls).toHaveLength(2);
    view.unmount();
  });

  it('更早页失败后不自动继续请求', async () => {
    seedMessages(1, 120);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    const messages = view.getByTestId('messages');
    await fireEvent(messages, 'layout', layoutEvent(400));
    FakeRelay.listFailures = 1;
    await fireEvent(messages, 'scroll', scrollEvent(500, 1200, 400));
    await fireEvent(messages, 'scroll', scrollEvent(0, 1200, 400));
    expect(await view.findByTestId('older-history-error')).toBeTruthy();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(FakeRelay.listCalls).toHaveLength(2);
    view.unmount();
  });
});

describe('[mobile-workspace/transcript-stale-cache-latest-window] 陈旧缓存优先加载最新窗口', () => {
  it('缓存落后时只反向请求最新一页并替换旧缓存窗口', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const cachedSession = {
      id: 's1',
      agentId: 'fake-agent',
      status: 'completed' as const,
      title: 'Cached',
      createdAt: 1,
      updatedAt: 20,
      lastUserMessageAt: 20,
      lastSeq: 20,
    };
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 20, session: cachedSession }],
      { afterUpdatedAt: 20, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    await cache.replaceEvents(
      profile,
      's1',
      Array.from({ length: 20 }, (_, index) => durableUserMessage(1 + index)),
      20,
      1,
    );
    seedMessages(1, 60);

    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(FakeRelay.listCalls).toEqual([{ beforeSeq: 61, limit: 20 }]);
    expect(FakeRelay.listCalls.some((call) => call.afterSeq !== undefined)).toBe(false);
    await waitFor(() => expect(view.getByText('message 60')).toBeTruthy());
    expect(view.getByText('message 41')).toBeTruthy();
    expect(view.queryByText('message 20')).toBeNull();
    const cached = await cache.loadEvents(profile, 's1');
    expect(cached.events.map((item) => item.seq)).toEqual(
      Array.from({ length: 20 }, (_, index) => 41 + index),
    );
    expect(cached.lastSeq).toBe(60);
    view.unmount();
  });
});

describe('[mobile-remote-access/cache-partial-range] 部分区间缓存', () => {
  it('只缓存最新窗口时先渲染缓存，上翻补齐更早页且高水位不变', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const cachedSession = {
      id: 's1',
      agentId: 'fake-agent',
      status: 'completed' as const,
      title: 'Cached',
      createdAt: 1,
      updatedAt: 60,
      lastUserMessageAt: 60,
      lastSeq: 60,
    };
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 60, session: cachedSession }],
      { afterUpdatedAt: 60, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    await cache.replaceEvents(
      profile,
      's1',
      Array.from({ length: 20 }, (_, index) => durableUserMessage(41 + index)),
      60,
      1,
    );
    seedMessages(1, 60);

    const renderCached = () =>
      render(
        <SessionScreen
          sessionId="s1"
          relayOptions={relayOptions}
          sessionCache={cache}
          createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        />,
      );

    const view = await renderCached();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(view.getByText('message 60')).toBeTruthy();
    expect(view.queryByText('message 40')).toBeNull();
    expect(FakeRelay.listCalls).toHaveLength(0);
    expect(view.queryByTestId('load-older')).toBeNull();

    await scrollMessagesToTop(view);
    await waitFor(() => expect(view.getByText('message 40')).toBeTruthy());
    expect(view.getByText('message 21')).toBeTruthy();
    expect(view.queryByText('message 20')).toBeNull();
    expect(FakeRelay.listCalls[0]).toEqual({ beforeSeq: 41, limit: 20 });
    const afterFirstPage = await cache.loadEvents(profile, 's1');
    expect(afterFirstPage.lastSeq).toBe(60);

    await scrollMessagesToTop(view);
    await waitFor(() => expect(view.getByText('message 1')).toBeTruthy());
    expect(FakeRelay.listCalls[1]).toEqual({ beforeSeq: 21, limit: 40 });
    await waitFor(() => expect(view.queryByTestId('older-history')).toBeNull());
    view.unmount();
  });

  it('缓存已覆盖完整区间时打开不请求历史', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const cachedSession = {
      id: 's1',
      agentId: 'fake-agent',
      status: 'completed' as const,
      title: 'Cached',
      createdAt: 1,
      updatedAt: 60,
      lastUserMessageAt: 60,
      lastSeq: 60,
    };
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 60, session: cachedSession }],
      { afterUpdatedAt: 60, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    await cache.replaceEvents(
      profile,
      's1',
      Array.from({ length: 60 }, (_, index) => durableUserMessage(index + 1)),
      60,
      1,
    );
    seedMessages(1, 60);

    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(view.getByText('message 1')).toBeTruthy();
    expect(view.getByText('message 60')).toBeTruthy();
    expect(FakeRelay.listCalls).toHaveLength(0);
    expect(view.queryByTestId('older-history')).toBeNull();

    await scrollMessagesToTop(view);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(FakeRelay.listCalls).toHaveLength(0);
    expect(view.queryByTestId('older-history')).toBeNull();
    view.unmount();
  });
});

describe('[mobile-remote-access/cache-earliest-no-refetch] 已含最早历史的缓存打开不重拉', () => {
  afterEach(() => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = true;
  });

  it('短会话缓存已含最早事件时打开不请求更早历史也不显示顶部加载', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const cachedSession = {
      id: 's1',
      agentId: 'fake-agent',
      status: 'completed' as const,
      title: 'Cached',
      createdAt: 1,
      updatedAt: 2,
      lastUserMessageAt: 2,
      lastSeq: 2,
    };
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 2, session: cachedSession }],
      { afterUpdatedAt: 2, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    await cache.replaceEvents(
      profile,
      's1',
      [durableUserMessage(1), durableUserMessage(2)],
      2,
      1,
    );
    seedMessages(1, 2);

    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(view.getByText('message 1')).toBeTruthy();
    expect(view.getByText('message 2')).toBeTruthy();

    await fireEvent(
      view.getByTestId('transcript-footer'),
      'layout',
      layoutEvent(14),
    );
    const messages = view.getByTestId('messages');
    await fireEvent(messages, 'layout', layoutEvent(800));
    await fireEvent(messages, 'contentSizeChange', 400, 814);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(FakeRelay.listCalls).toHaveLength(0);
    expect(view.queryByTestId('older-history')).toBeNull();
    expect(view.queryByTestId('older-history-loading')).toBeNull();
    view.unmount();
  });
});

describe('[mobile-workspace/scroll-to-bottom-button] 回到底部按钮', () => {
  it('上翻显示按钮，点击后回到最新消息并隐藏', async () => {
    seedMessages(1, 20);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    const messages = view.getByTestId('messages');
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;
    scrollToEnd.mockClear();

    await fireEvent(messages, 'scroll', scrollEvent(100, 1000, 400));
    expect(view.getByTestId('scroll-to-bottom')).toBeTruthy();

    await fireEvent.press(view.getByTestId('scroll-to-bottom'));
    expect(scrollToEnd).toHaveBeenCalledWith({ animated: true });
    await waitFor(() => expect(view.queryByTestId('scroll-to-bottom')).toBeNull());
    view.unmount();
  });
});

describe('[mobile-workspace/load-earlier-top-trigger] 上翻到顶触发加载', () => {
  it('只有真实滚动位移到顶部才请求一页更早事件', async () => {
    seedMessages(1, 45);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(FakeRelay.listCalls).toHaveLength(1);
    const messages = view.getByTestId('messages');

    // Opening/programmatic scroll: the first observation has no previous
    // offset and must not request history.
    await fireEvent(messages, 'scroll', scrollEvent(0, 1200, 400));
    await act(async () => {
      await Promise.resolve();
    });
    expect(FakeRelay.listCalls).toHaveLength(1);

    // Scrolling within the transcript but away from the top does nothing.
    await fireEvent(messages, 'scroll', scrollEvent(500, 1200, 400));
    expect(FakeRelay.listCalls).toHaveLength(1);

    // A real upward scroll reaches the top threshold and loads one page.
    await fireEvent(messages, 'scroll', scrollEvent(0, 1200, 400));
    await waitFor(() => expect(FakeRelay.listCalls).toHaveLength(2));
    expect(FakeRelay.listCalls[1]).toEqual({ beforeSeq: 26, limit: 40 });
    await waitFor(() => expect(view.getByText('message 1')).toBeTruthy());
    view.unmount();
  });
});

describe('[mobile-workspace/load-earlier-affordance] 顶部加载入口', () => {
  it('不足一屏自动补齐且加载期间不并发重复请求', async () => {
    seedMessages(1, 45);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    let release!: () => void;
    FakeRelay.listGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const messages = view.getByTestId('messages');
    await fireEvent(messages, 'layout', layoutEvent(900));
    await fireEvent(messages, 'contentSizeChange', 400, 400);
    await waitFor(() => expect(view.getByTestId('older-history-loading')).toBeTruthy());
    expect(view.getByText('加载中…')).toBeTruthy();
    expect(view.queryByTestId('load-older')).toBeNull();
    await fireEvent(messages, 'contentSizeChange', 400, 400);
    expect(FakeRelay.listCalls).toHaveLength(2);

    release();
    FakeRelay.listGate = null;
    await waitFor(() => expect(view.getByText('message 1')).toBeTruthy());
    await waitFor(() => expect(view.queryByTestId('older-history')).toBeNull());
    view.unmount();
  });

  it('内容变为可滚动后停止自动补齐', async () => {
    seedMessages(1, 120);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(FakeRelay.listCalls[0]).toEqual({ beforeSeq: 121, limit: 20 });
    const messages = view.getByTestId('messages');

    let release!: () => void;
    FakeRelay.listGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await fireEvent(messages, 'layout', layoutEvent(900));
    await fireEvent(messages, 'contentSizeChange', 400, 400);
    await waitFor(() => expect(FakeRelay.listCalls).toHaveLength(2));
    expect(FakeRelay.listCalls[1]).toEqual({ beforeSeq: 101, limit: 40 });

    // 加载期间内容已长于一屏，完成后不得继续请求下一页。
    await fireEvent(messages, 'contentSizeChange', 400, 2000);
    release();
    FakeRelay.listGate = null;
    await waitFor(() => expect(view.getByText('message 100')).toBeTruthy());
    await act(async () => {
      await Promise.resolve();
    });
    expect(FakeRelay.listCalls).toHaveLength(2);
    view.unmount();
  });
});

describe('[mobile-workspace/auto-scroll-prepend-anchor] 前置历史保持可视位置', () => {
  it('非虚拟化列表按内容高度差补偿滚动 offset', async () => {
    seedMessages(1, 45);
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(view.queryByTestId('load-older')).toBeNull();
    const messages = view.getByTestId('messages');
    const scrollTo = ScrollView.prototype.scrollTo as jest.Mock;
    const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

    await fireEvent(messages, 'scroll', scrollEvent(500, 1000, 400));
    scrollTo.mockClear();
    scrollToEnd.mockClear();
    await fireEvent(messages, 'scroll', scrollEvent(0, 1000, 400));
    await waitFor(() => expect(view.getByText('message 1')).toBeTruthy());

    await fireEvent(messages, 'contentSizeChange', 400, 1400);
    expect(scrollTo).toHaveBeenCalledWith({ y: 400, animated: false });
    expect(scrollToEnd).not.toHaveBeenCalled();
    view.unmount();
  });
});

describe('[mobile-remote-access/unsubscribe-live-teardown] 离开会话取消双订阅', () => {
  it('unmount 时移除 session 订阅', async () => {
    const view = await renderSession();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    await view.unmount();
    await waitFor(() => expect(FakeRelay.unsubscribeCalls).toBe(1));
  });
});


function previewEntry(path: string, overrides: Partial<PreviewCacheEntry> = {}): PreviewCacheEntry {
  return {
    sha256: 'a'.repeat(64),
    size: 12,
    binary: false,
    originalName: path.split('/').at(-1) ?? path,
    mimeType: 'text/plain',
    fileName: 'content.txt',
    lastAccess: 1,
    fileUri: 'file:///cache/content.txt',
    ...overrides,
  };
}

function previewCache(entry: () => PreviewCacheEntry | null, text: string): {
  cache: PreviewCache;
  readText: jest.Mock;
  preview: jest.Mock;
  lookupThumbnail: jest.Mock;
  storeThumbnail: jest.Mock;
} {
  const readText = jest.fn(async () => ({ text, truncated: false }));
  const preview = jest.fn(async () => undefined);
  const lookupThumbnail = jest.fn(async () => null);
  const storeThumbnail = jest.fn(
    async (
      _sha256: string,
      _uri: string,
      meta: { width: number; height: number },
    ) => ({
      fileUri: 'file:///cache/thumb.jpg',
      size: 10,
      width: meta.width,
      height: meta.height,
    }),
  );
  const cache = {
    lookup: jest.fn(async () => entry()),
    lookupThumbnail,
    storeThumbnail,
    readText,
    preview,
    storeText: jest.fn(async () => entry()),
    adopt: jest.fn(async () => entry()),
    pin: jest.fn(),
    unpin: jest.fn(),
  } as unknown as PreviewCache;
  return { cache, readText, preview, lookupThumbnail, storeThumbnail };
}

function transferPort(entry: () => PreviewCacheEntry): {
  transfer: WorkspaceTransferPort;
  stage: jest.Mock;
  download: jest.Mock;
} {
  const stage = jest.fn(async () => ({
    sha256: 'a'.repeat(64),
    size: 300_000,
    binary: false,
    error: '',
  }));
  const download = jest.fn(async () => entry());
  return {
    transfer: { stage, download } as unknown as WorkspaceTransferPort,
    stage,
    download,
  };
}

async function openFirstFile(
  view: Awaited<ReturnType<typeof render>>,
  path: string,
): Promise<void> {
  await waitFor(() =>
    expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
  );
  await fireEvent.press(view.getByTestId('session-view-trigger'));
  await fireEvent.press(view.getByTestId('session-tab-files'));
  const segments = path.split('/');
  let current = '';
  for (const segment of segments.slice(0, -1)) {
    current = current.length === 0 ? segment : `${current}/${segment}`;
    await waitFor(() => expect(view.getByTestId(`folder-${current}`)).toBeTruthy());
    await fireEvent.press(view.getByTestId(`folder-${current}`));
    await waitFor(() => expect(view.queryByTestId(`folder-loading-${current}`)).toBeNull());
  }
  await waitFor(() => expect(view.getByTestId(`file-row-${path}`)).toBeTruthy());
  await fireEvent.press(view.getByTestId(`file-row-${path}`));
}

async function openFirstChange(
  view: Awaited<ReturnType<typeof render>>,
  path: string,
): Promise<void> {
  await waitFor(() =>
    expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
  );
  await fireEvent.press(view.getByTestId('session-view-trigger'));
  await fireEvent.press(view.getByTestId('session-tab-changes'));
  await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('1'));
  await fireEvent.press(view.getByTestId(`change-row-${path}`));
}

describe('[mobile-workspace/files-content-cache-hit] 文件缓存命中', () => {
  it('命中本地缓存时不请求 relay 内容', async () => {
    FakeRelay.files = [file('src/a.ts', 12)];
    FakeRelay.fileContents['src/a.ts'] = { content: 'network content', size: 12 };
    const { cache } = previewCache(() => previewEntry('src/a.ts'), 'cached content');
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
      />,
    );
    await openFirstFile(view, 'src/a.ts');
    await waitFor(() =>
      expect(view.getByTestId('file-content-src/a.ts')).toHaveTextContent('cached content'),
    );
    expect(FakeRelay.contentRequests).toEqual([]);
    expect(
      within(view.getByTestId('workspace-preview-app-bar')).getByTestId(
        'workspace-preview-cached',
      ),
    ).toBeTruthy();
    expect(view.queryByText('完整文件已缓存')).toBeNull();
  });
});

describe('[mobile-workspace/files-large-transfer] 大文件自动中转', () => {
  it('内联预览后下载完整内容并更新缓存状态', async () => {
    FakeRelay.files = [file('src/a.ts', 300_000)];
    FakeRelay.fileContents['src/a.ts'] = {
      content: 'inline preview',
      size: 300_000,
      truncated: true,
      sha256: 'a'.repeat(64),
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache } = previewCache(() => cached, 'full file content');
    const { transfer, stage, download } = transferPort(() => {
      cached = previewEntry('src/a.ts', { size: 300_000 });
      return cached;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/a.ts');
    await waitFor(() =>
      expect(view.getByTestId('file-content-src/a.ts')).toHaveTextContent('full file content'),
    );
    expect(stage).toHaveBeenCalledWith(
      expect.anything(),
      's1',
      'file',
      'src/a.ts',
      expect.any(String),
    );
    expect(download).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('workspace-preview-cached')).toBeTruthy();
    expect(view.queryByText('完整文件已缓存')).toBeNull();
  });
});

describe('[mobile-workspace/preview-upload-progress] 上传阶段纳入预览进度', () => {
  it('上传与下载合并为 0–50–100 百分比', async () => {
    FakeRelay.files = [file('src/a.ts', 300_000)];
    FakeRelay.fileContents['src/a.ts'] = {
      content: 'inline preview',
      size: 300_000,
      truncated: true,
      sha256: 'a'.repeat(64),
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache } = previewCache(() => cached, 'full file content');
    type StageResult = {
      sha256: string;
      size: number;
      binary: boolean;
      uploaded?: boolean;
      error: string;
    };
    let resolveStage: (value: StageResult) => void = () => undefined;
    const stageArgs: unknown[][] = [];
    const stage = jest.fn((...args: unknown[]) => {
      stageArgs.push(args);
      return new Promise<StageResult>((resolve) => {
        resolveStage = resolve;
      });
    });
    let downloadProgress:
      | ((progress: { received: number; total: number }) => void)
      | undefined;
    let resolveDownload: (entry: PreviewCacheEntry) => void = () => undefined;
    const download = jest.fn((...args: unknown[]) => {
      downloadProgress = args[4] as typeof downloadProgress;
      return new Promise<PreviewCacheEntry>((resolve) => {
        resolveDownload = resolve;
      });
    });
    const transfer = { stage, download } as unknown as WorkspaceTransferPort;
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/a.ts');
    await waitFor(() =>
      expect(view.getByTestId('file-transfer-src/a.ts')).toHaveTextContent('传输中…'),
    );

    await event({
      seq: 0,
      type: 'workspace.transfer_progress',
      payload: { transferId: 'stale-transfer', received: 50, total: 100 },
    });
    expect(view.getByTestId('file-transfer-src/a.ts')).toHaveTextContent('传输中…');

    const transferId = stageArgs[0]?.[4];
    expect(typeof transferId).toBe('string');
    await event({
      seq: 0,
      type: 'workspace.transfer_progress',
      payload: { transferId, received: 50, total: 100 },
    });
    await waitFor(() =>
      expect(view.getByTestId('file-transfer-src/a.ts')).toHaveTextContent('传输中 25%'),
    );

    await act(async () => {
      resolveStage({
        sha256: 'a'.repeat(64),
        size: 300_000,
        binary: false,
        uploaded: true,
        error: '',
      });
    });
    await waitFor(() => expect(downloadProgress).toBeDefined());
    await act(async () => {
      downloadProgress?.({ received: 50, total: 100 });
    });
    await waitFor(() =>
      expect(view.getByTestId('file-transfer-src/a.ts')).toHaveTextContent('传输中 75%'),
    );

    await act(async () => {
      cached = previewEntry('src/a.ts', { size: 300_000 });
      resolveDownload(cached);
    });
    await waitFor(() =>
      expect(view.getByTestId('file-content-src/a.ts')).toHaveTextContent('full file content'),
    );
    expect(view.getByTestId('workspace-preview-cached')).toBeTruthy();
  });

  it('对象已存在时下载独占 0–100 百分比', async () => {
    FakeRelay.files = [file('src/a.ts', 300_000)];
    FakeRelay.fileContents['src/a.ts'] = {
      content: 'inline preview',
      size: 300_000,
      truncated: true,
      sha256: 'a'.repeat(64),
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache } = previewCache(() => cached, 'full file content');
    const stage = jest.fn(async () => ({
      sha256: 'a'.repeat(64),
      size: 300_000,
      binary: false,
      uploaded: false,
      error: '',
    }));
    let downloadProgress:
      | ((progress: { received: number; total: number }) => void)
      | undefined;
    let resolveDownload: (entry: PreviewCacheEntry) => void = () => undefined;
    const download = jest.fn((...args: unknown[]) => {
      downloadProgress = args[4] as typeof downloadProgress;
      return new Promise<PreviewCacheEntry>((resolve) => {
        resolveDownload = resolve;
      });
    });
    const transfer = { stage, download } as unknown as WorkspaceTransferPort;
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/a.ts');
    await waitFor(() => expect(downloadProgress).toBeDefined());
    await act(async () => {
      downloadProgress?.({ received: 50, total: 100 });
    });
    await waitFor(() =>
      expect(view.getByTestId('file-transfer-src/a.ts')).toHaveTextContent('传输中 50%'),
    );

    await act(async () => {
      cached = previewEntry('src/a.ts', { size: 300_000 });
      resolveDownload(cached);
    });
    await waitFor(() =>
      expect(view.getByTestId('file-content-src/a.ts')).toHaveTextContent('full file content'),
    );
  });
});

async function openFileActions(view: Awaited<ReturnType<typeof render>>, path: string) {
  await waitFor(() => expect(view.getByTestId(`file-actions-${path}`)).toBeTruthy());
  await fireEvent.press(view.getByTestId(`file-actions-${path}`));
}

describe('[mobile-workspace/preview-copy-path] 复制原文件路径', () => {
  it('保留电脑上的原始文件名，失败可重试，复制后仍在预览且草稿未变', async () => {
    const path = '报告/初稿 #1?完成度%20.csv';
    FakeRelay.projectPath = '/Users/a/工作区/';
    FakeRelay.files = [file(path, 12)];
    const { cache } = previewCache(() => previewEntry('duplicate.txt'), 'cached value');
    const copy = jest.mocked(Clipboard.setStringAsync);
    copy.mockClear().mockRejectedValueOnce(new Error('clipboard unavailable'));
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
      />,
    );
    await fireEvent.changeText(view.getByTestId('chat-input'), '原草稿');
    await openFirstFile(view, path);
    await openFileActions(view, path);
    await fireEvent.press(view.getByTestId(`file-copy-path-${path}`));
    await waitFor(() => expect(view.getByTestId('file-copy-status')).toHaveTextContent('复制路径失败'));
    await openFileActions(view, path);
    await fireEvent.press(view.getByTestId(`file-copy-path-${path}`));
    await waitFor(() => expect(view.getByTestId('file-copy-status')).toHaveTextContent('路径已复制'));
    expect(copy).toHaveBeenCalledTimes(2);
    expect(copy).toHaveBeenLastCalledWith(`/Users/a/工作区/${path}`);
    expect(view.getByTestId('workspace-preview-screen')).toBeTruthy();
    expect(FakeRelay.contentRequests).toEqual([]);
    await fireEvent.press(view.getByTestId('app-bar-back'));
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-chat'));
    expect(view.getByTestId('chat-input').props.value).toBe('原草稿');
  });
});

describe('[mobile-workspace/preview-send-path] 发送文件路径到当前会话', () => {
  it('从聊天链接进入时等待旧草稿加载，保留换行和附件并保存到原会话', async () => {
    const path = 'notes.md';
    FakeRelay.projectPath = '/work';
    FakeRelay.fileContents[path] = { content: '# Notes', size: 7 };
    let resume = (): void => undefined;
    const loading = new Promise<void>((resolve) => { resume = resolve; });
    const image = {
      id: 'img', name: 'pic.png', mimeType: 'image/png',
      size: 5, sha256: 'a'.repeat(64), blobRef: 'file:///draft/pic.png',
    };
    const save = jest.fn(async () => undefined);
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        draftScope="device"
        draftStore={{
          load: async () => {
            await loading;
            return { text: '请参考\n', images: [image] };
          },
          save,
          loadQueue: async () => [],
          saveQueue: jest.fn(),
          imageExists: async () => true,
          saveImage: jest.fn(),
          deleteImages: jest.fn(),
          cleanup: jest.fn(),
        }}
      />,
    );
    await waitFor(() => expect(FakeRelay.calls).toContain('get_session'));
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[笔记](/work/notes.md)' },
    });
    await fireEvent.press(view.getByText(/笔记/));
    await openFileActions(view, path);
    const send = () => view.getByTestId(`file-send-to-session-${path}`);
    expect(send()).toBeDisabled();
    await act(async () => { resume(); });
    await waitFor(() => expect(send()).toBeEnabled());
    await fireEvent.press(send());
    const text = '请参考\n/work/notes.md';
    expect(view.getByTestId('chat-input').props.value).toBe(text);
    expect(view.getByTestId('pending-images')).toBeTruthy();
    expect(save).toHaveBeenLastCalledWith('device', 's1', { text, images: [image] });
    expect(FakeRelay.calls).not.toContain('start_turn');
  });

  it('回到聊天并在草稿后补空格和带反引号的路径，不下载、上传或自动发送', async () => {
    const path = 'output/销售 汇总.pdf';
    FakeRelay.projectPath = '/Users/a/AgentGo/Inbox/task';
    const entry = previewEntry(path, { binary: true, size: 150, mimeType: 'application/pdf' });
    FakeRelay.files = [file(path, entry.size)];
    FakeRelay.fileContents[path] = {
      binary: true, transfer: true, size: entry.size, sha256: entry.sha256,
    };
    const { cache } = previewCache(() => null, '');
    const { transfer, stage, download } = transferPort(() => entry);
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await fireEvent.changeText(view.getByTestId('chat-input'), '请检查');
    await openFirstFile(view, path);
    await openFileActions(view, path);
    await fireEvent.press(view.getByTestId(`file-send-to-session-${path}`));
    await waitFor(() =>
      expect(view.getByTestId('chat-input').props.value).toBe(
        '请检查 `/Users/a/AgentGo/Inbox/task/output/销售 汇总.pdf`',
      ),
    );
    expect(view.queryByTestId('workspace-preview-screen')).toBeNull();
    expect(stage).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(FakeRelay.contentRequests).toEqual([path]);
    expect(FakeRelay.calls).not.toContain('stage_attachment_begin');
    expect(FakeRelay.calls).not.toContain('start_turn');
    expect(FakeRelay.calls).not.toContain('steer_turn');
  });

  it.each([
    ['/Users/a/proj', '/Users/a/proj/src/a.ts'],
    [undefined, 'src/a.ts'],
  ])('空草稿中插入路径 %s，缺少项目根时使用相对路径且不触发命令', async (root, expected) => {
    const path = 'src/a.ts';
    FakeRelay.projectPath = root;
    FakeRelay.files = [file(path, 12)];
    FakeRelay.fileContents[path] = { content: 'hello file', size: 12 };
    const view = await renderWorkspaceSession();
    await openFirstFile(view, path);
    await openFileActions(view, path);
    await fireEvent.press(view.getByTestId(`file-send-to-session-${path}`));
    await waitFor(() => expect(view.getByTestId('chat-input').props.value).toBe(expected));
    expect(FakeRelay.calls).not.toContain('list_commands');
    expect(FakeRelay.calls).not.toContain('start_turn');
  });
});

describe('[file-inbox/export] 分享独立会话结果', () => {
  it('通过聊天链接打开结果，不依赖项目，点击分享才下载二进制原件', async () => {
    FakeRelay.projectPath = '/Users/a/AgentGo/Inbox/task';
    const path = 'output/report.pdf';
    const entry = previewEntry(path, { binary: true, size: 150, mimeType: 'application/pdf' });
    FakeRelay.fileContents[path] = {
      binary: true, transfer: true, size: entry.size, sha256: entry.sha256,
    };
    const { cache } = previewCache(() => null, '');
    const share = jest.fn(async () => undefined);
    cache.share = share;
    const { transfer, download } = transferPort(() => entry);
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await waitFor(() => expect(FakeRelay.calls).toContain('get_session'));
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[查看报告](/Users/a/AgentGo/Inbox/task/output/report.pdf)' },
    });
    await fireEvent.press(view.getByText(/查看报告/));
    await openFileActions(view, path);
    expect(download).not.toHaveBeenCalled();
    await fireEvent.press(view.getByTestId('file-share-output/report.pdf'));
    await waitFor(() => expect(share).toHaveBeenCalledWith(entry, 'report.pdf'));
    expect(download).toHaveBeenCalledTimes(1);
    expect(FakeRelay.contentRequests).toEqual([path]);
  });

  it('缓存的文本使用当前名称，系统拒绝后可以重试', async () => {
    const path = 'output/summary.csv';
    const entry = previewEntry('duplicate.txt');
    FakeRelay.files = [file(path, entry.size)];
    const { cache } = previewCache(() => entry, 'cached value');
    const share = jest.fn(async () => undefined).mockRejectedValueOnce(new Error('unavailable'));
    cache.share = share;
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
      />,
    );
    await openFirstFile(view, path);
    await openFileActions(view, path);
    await fireEvent.press(view.getByLabelText('分享文件'));
    await waitFor(() => expect(view.getByTestId('file-share-error-output/summary.csv')).toBeTruthy());
    expect(share).toHaveBeenCalledWith(entry, 'summary.csv');
    await openFileActions(view, path);
    await fireEvent.press(view.getByLabelText('分享文件'));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    expect(view.queryByTestId('file-share-error-output/summary.csv')).toBeNull();
  });

  it('无法获取完整文件时不分享截断的预览', async () => {
    const path = 'output/large.txt';
    FakeRelay.files = [file(path, 300_000)];
    FakeRelay.fileContents[path] = { content: 'preview', size: 300_000, truncated: true };
    const { cache } = previewCache(() => null, '');
    cache.share = jest.fn(async () => undefined);
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
      />,
    );
    await openFirstFile(view, path);
    await openFileActions(view, path);
    await fireEvent.press(view.getByLabelText('分享文件'));
    await waitFor(() => expect(view.getByTestId('file-share-error-output/large.txt')).toBeTruthy());
    expect(cache.share).not.toHaveBeenCalled();
  });
});

describe('[mobile-workspace/files-binary-system-preview] 二进制系统预览', () => {
  it('非图片二进制在缓存后调用系统预览', async () => {
    FakeRelay.files = [file('src/doc.pdf', 1000)];
    FakeRelay.fileContents['src/doc.pdf'] = {
      size: 1000,
      binary: true,
      sha256: 'b'.repeat(64),
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache, preview } = previewCache(
      () => cached,
      '',
    );
    const { transfer, download } = transferPort(() => {
      cached = previewEntry('src/doc.pdf', {
        sha256: 'b'.repeat(64),
        size: 1000,
        binary: true,
        mimeType: 'application/pdf',
        fileName: 'content.pdf',
      });
      return cached;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/doc.pdf');
    await waitFor(() =>
      expect(view.getByTestId('file-content-binary-src/doc.pdf')).toBeTruthy(),
    );
    expect(FakeRelay.contentRequests).toEqual(['src/doc.pdf']);
    expect(download).not.toHaveBeenCalled();
    expect(
      within(view.getByTestId('workspace-preview-app-bar')).getByTestId(
        'file-open-external-src/doc.pdf',
      ),
    ).toBeTruthy();
    expect(view.getByLabelText('用系统打开')).toBeTruthy();
    await fireEvent.press(view.getByTestId('file-open-external-src/doc.pdf'));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: 'application/pdf', binary: true }),
      'doc.pdf',
    );
  });
});

describe('[mobile-workspace/files-image-in-app-preview] 图片内嵌预览', () => {
  it('打开图片自动缓存并直接展示，系统预览仅作次级入口', async () => {
    FakeRelay.files = [file('src/photo.png', 1000)];
    FakeRelay.fileContents['src/photo.png'] = {
      size: 1000,
      binary: true,
      sha256: 'b'.repeat(64),
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache, preview } = previewCache(
      () => cached,
      '',
    );
    const { transfer, stage, download } = transferPort(() => {
      cached = previewEntry('src/photo.png', {
        sha256: 'b'.repeat(64),
        size: 1000,
        binary: true,
        mimeType: 'image/png',
        fileName: 'content.png',
        fileUri: 'file:///cache/content.png',
      });
      return cached;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/photo.png');
    await waitFor(() =>
      expect(view.getByTestId('file-image-preview-src/photo.png')).toBeTruthy(),
    );
    expect(stage).toHaveBeenCalledWith(
      expect.anything(),
      's1',
      'file',
      'src/photo.png',
      expect.any(String),
    );
    expect(download).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalled();
    expect(view.getByTestId('file-media-preview-src/photo.png')).toBeTruthy();
    expect(view.getByTestId('file-image-preview-src/photo.png-gesture')).toBeTruthy();
    expect(view.queryByTestId('workspace-preview-scroll')).toBeNull();
    expect(view.getByTestId('workspace-preview-cached')).toBeTruthy();
    expect(view.queryByText('完整文件已缓存')).toBeNull();

    await fireEvent.press(view.getByTestId('file-open-external-src/photo.png'));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: 'image/png', binary: true }),
      'photo.png',
    );

    await fireEvent.press(view.getByTestId('app-bar-back'));
    await fireEvent.press(view.getByTestId('file-row-src/photo.png'));
    await waitFor(() =>
      expect(view.getByTestId('file-image-preview-src/photo.png')).toBeTruthy(),
    );
    expect(stage).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('图片中转失败后显示可重试错误，重试成功后展示图片', async () => {
    FakeRelay.files = [file('src/photo.png', 1000)];
    FakeRelay.fileContents['src/photo.png'] = {
      size: 1000,
      binary: true,
      sha256: 'b'.repeat(64),
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache } = previewCache(
      () => cached,
      '',
    );
    const stage = jest.fn(async () => ({
      sha256: 'b'.repeat(64),
      size: 1000,
      binary: true,
      error: '',
    }));
    const download = jest
      .fn()
      .mockRejectedValueOnce(new Error('传输失败'))
      .mockImplementation(async () => {
        cached = previewEntry('src/photo.png', {
          sha256: 'b'.repeat(64),
          size: 1000,
          binary: true,
          mimeType: 'image/png',
          fileName: 'content.png',
          fileUri: 'file:///cache/content.png',
        });
        return cached;
      });
    const transfer = { stage, download } as unknown as WorkspaceTransferPort;
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/photo.png');
    await waitFor(() =>
      expect(view.getByTestId('file-transfer-error-src/photo.png')).toBeTruthy(),
    );
    await fireEvent.press(view.getByTestId('file-transfer-retry-src/photo.png'));
    await waitFor(() =>
      expect(view.getByTestId('file-image-preview-src/photo.png')).toBeTruthy(),
    );
    expect(download).toHaveBeenCalledTimes(2);
  });
});

describe('[mobile-workspace/files-video-in-app-preview] 视频内嵌预览', () => {
  it('打开视频自动缓存并在应用内播放，系统预览仅作次级入口', async () => {
    FakeRelay.files = [file('src/clip.mp4', 1000)];
    FakeRelay.fileContents['src/clip.mp4'] = {
      size: 1000,
      binary: true,
      sha256: 'c'.repeat(64),
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache, preview } = previewCache(
      () => cached,
      '',
    );
    const { transfer, stage, download } = transferPort(() => {
      cached = previewEntry('src/clip.mp4', {
        sha256: 'c'.repeat(64),
        size: 1000,
        binary: true,
        mimeType: 'video/mp4',
        fileName: 'content.mp4',
        fileUri: 'file:///cache/content.mp4',
      });
      return cached;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/clip.mp4');
    await waitFor(() =>
      expect(view.getByTestId('file-video-preview-src/clip.mp4')).toBeTruthy(),
    );
    expect(stage).toHaveBeenCalledWith(
      expect.anything(),
      's1',
      'file',
      'src/clip.mp4',
      expect.any(String),
    );
    expect(download).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalled();
    expect(view.getByTestId('file-media-preview-src/clip.mp4')).toBeTruthy();
    const video = view.getByTestId('file-video-preview-src/clip.mp4');
    expect(video.props.nativeControls).toBe(true);
    expect(video.props.fullscreenOptions).toEqual({ enable: true });
    expect(view.queryByTestId('workspace-preview-scroll')).toBeNull();
    expect(view.getByTestId('workspace-preview-cached')).toBeTruthy();

    await fireEvent.press(view.getByTestId('file-open-external-src/clip.mp4'));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: 'video/mp4', binary: true }),
      'clip.mp4',
    );
  });

  it('[files-video-transfer-limit] 超限视频按服务端上限显示明确错误且不下载', async () => {
    FakeRelay.files = [file('src/big.mp4', 200 * 1024 * 1024)];
    FakeRelay.fileContents['src/big.mp4'] = {
      size: 200 * 1024 * 1024,
      binary: true,
      transfer: false,
      transferMaxBytes: 100 * 1024 * 1024,
    };
    const { cache } = previewCache(() => null, '');
    const { transfer, stage, download } = transferPort(() =>
      previewEntry('src/big.mp4'),
    );
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/big.mp4');
    await waitFor(() =>
      expect(view.getByTestId('file-video-loading-src/big.mp4')).toBeTruthy(),
    );
    expect(view.getByText(/100 MB/)).toBeTruthy();
    expect(stage).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(view.queryByTestId('file-video-preview-src/big.mp4')).toBeNull();
  });

  it('未取得服务端上限时不可中转显示文件存储不可用', async () => {
    FakeRelay.files = [file('src/big.mp4', 200 * 1024 * 1024)];
    FakeRelay.fileContents['src/big.mp4'] = {
      size: 200 * 1024 * 1024,
      binary: true,
      transfer: false,
    };
    const { cache } = previewCache(() => null, '');
    const { transfer, stage, download } = transferPort(() =>
      previewEntry('src/big.mp4'),
    );
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstFile(view, 'src/big.mp4');
    await waitFor(() =>
      expect(view.getByTestId('file-video-loading-src/big.mp4')).toBeTruthy(),
    );
    expect(view.getByText('文件存储不可用')).toBeTruthy();
    expect(stage).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('视频中转失败后显示可重试错误', async () => {
    FakeRelay.files = [file('src/clip.mp4', 1000)];
    FakeRelay.fileContents['src/clip.mp4'] = {
      size: 1000,
      binary: true,
      sha256: 'c'.repeat(64),
      transfer: true,
    };
    const { cache } = previewCache(() => null, '');
    const stage = jest.fn(async () => ({
      sha256: 'c'.repeat(64),
      size: 1000,
      binary: true,
      error: '',
    }));
    const download = jest
      .fn()
      .mockRejectedValueOnce(new Error('传输失败'))
      .mockImplementation(async () =>
        previewEntry('src/clip.mp4', {
          sha256: 'c'.repeat(64),
          size: 1000,
          binary: true,
          mimeType: 'video/mp4',
          fileName: 'content.mp4',
          fileUri: 'file:///cache/content.mp4',
        }),
      );
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={{ stage, download } as unknown as WorkspaceTransferPort}
      />,
    );
    await openFirstFile(view, 'src/clip.mp4');
    await waitFor(() =>
      expect(view.getByTestId('file-transfer-error-src/clip.mp4')).toBeTruthy(),
    );
    await fireEvent.press(view.getByTestId('file-transfer-retry-src/clip.mp4'));
    await waitFor(() =>
      expect(view.getByTestId('file-video-preview-src/clip.mp4')).toBeTruthy(),
    );
    expect(download).toHaveBeenCalledTimes(2);
  });
});

describe('[mobile-workspace/changes-binary-preview] 二进制变更预览', () => {
  it('图片变更自动缓存并内嵌预览', async () => {
    FakeRelay.changes = [change('src/photo.png', 0, 0)];
    FakeRelay.changeDiffs['src/photo.png'] = {
      binary: true,
      size: 1000,
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache, preview } = previewCache(
      () => cached,
      '',
    );
    const { transfer, stage, download } = transferPort(() => {
      cached = previewEntry('src/photo.png', {
        sha256: 'd'.repeat(64),
        size: 1000,
        binary: true,
        mimeType: 'image/png',
        fileName: 'content.png',
        fileUri: 'file:///cache/content.png',
      });
      return cached;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstChange(view, 'src/photo.png');
    await waitFor(() =>
      expect(view.getByTestId('change-image-preview-src/photo.png')).toBeTruthy(),
    );
    expect(stage).toHaveBeenCalledWith(
      expect.anything(),
      's1',
      'diff',
      'src/photo.png',
      expect.any(String),
    );
    expect(download).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalled();
    expect(view.getByTestId('change-media-preview-src/photo.png')).toBeTruthy();
    expect(view.getByTestId('change-image-preview-src/photo.png-gesture')).toBeTruthy();
    expect(view.queryByTestId('workspace-preview-scroll')).toBeNull();
    expect(view.getByTestId('workspace-preview-cached')).toBeTruthy();

    await fireEvent.press(view.getByTestId('change-open-external-src/photo.png'));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: 'image/png', binary: true }),
      'photo.png',
    );
  });

  it('视频变更自动缓存并内嵌预览', async () => {
    FakeRelay.changes = [change('src/clip.mp4', 0, 0)];
    FakeRelay.changeDiffs['src/clip.mp4'] = {
      binary: true,
      size: 1000,
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache } = previewCache(
      () => cached,
      '',
    );
    const { transfer, stage } = transferPort(() => {
      cached = previewEntry('src/clip.mp4', {
        sha256: 'e'.repeat(64),
        size: 1000,
        binary: true,
        mimeType: 'video/mp4',
        fileName: 'content.mp4',
        fileUri: 'file:///cache/content.mp4',
      });
      return cached;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstChange(view, 'src/clip.mp4');
    await waitFor(() =>
      expect(view.getByTestId('change-video-preview-src/clip.mp4')).toBeTruthy(),
    );
    expect(stage).toHaveBeenCalledWith(
      expect.anything(),
      's1',
      'diff',
      'src/clip.mp4',
      expect.any(String),
    );
  });

  it('非媒体二进制变更在被点击时提供系统预览', async () => {
    FakeRelay.changes = [change('src/doc.pdf', 0, 0)];
    FakeRelay.changeDiffs['src/doc.pdf'] = {
      binary: true,
      size: 1000,
      transfer: true,
    };
    let cached: PreviewCacheEntry | null = null;
    const { cache, preview } = previewCache(
      () => cached,
      '',
    );
    const { transfer, download } = transferPort(() => {
      cached = previewEntry('src/doc.pdf', {
        sha256: 'f'.repeat(64),
        size: 1000,
        binary: true,
        mimeType: 'application/pdf',
        fileName: 'content.pdf',
      });
      return cached;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstChange(view, 'src/doc.pdf');
    await waitFor(() =>
      expect(view.getByTestId('change-diff-binary-src/doc.pdf')).toBeTruthy(),
    );
    expect(download).not.toHaveBeenCalled();
    await fireEvent.press(view.getByTestId('change-open-external-src/doc.pdf'));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: 'application/pdf', binary: true }),
      'doc.pdf',
    );
  });

  it('[changes-binary-deleted] 已删除二进制变更显示占位且不下载', async () => {
    FakeRelay.changes = [change('src/gone.png', 0, 0, 'D')];
    FakeRelay.changeDiffs['src/gone.png'] = {
      binary: true,
      size: 1000,
      transfer: true,
    };
    const { cache, preview } = previewCache(() => null, '');
    const { transfer, stage, download } = transferPort(() =>
      previewEntry('src/gone.png'),
    );
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await openFirstChange(view, 'src/gone.png');
    await waitFor(() =>
      expect(view.getByTestId('change-diff-binary-src/gone.png')).toBeTruthy(),
    );
    expect(view.getByText('文件已删除')).toBeTruthy();
    expect(stage).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });
});

describe('[mobile-workspace/changes-diff-cache-hit] 变更 diff 缓存命中', () => {
  it('revision 未变化时直接使用本地缓存，不请求 relay diff', async () => {
    FakeRelay.changes = [change('src/a.ts', 1, 0)];
    const { cache } = previewCache(
      () => previewEntry('src/a.ts', { size: 20 }),
      '@@ -1 +1 @@\n-cached-old\n+cached diff\n',
    );
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-changes'));
    await waitFor(() => expect(view.getByTestId('changes-total')).toHaveTextContent('1'));
    await fireEvent.press(view.getByTestId('change-row-src/a.ts'));
    await waitFor(() =>
      expect(view.getByTestId('workspace-preview-screen')).toBeTruthy(),
    );
    expect(view.getByText('+cached diff')).toBeTruthy();
    expect(FakeRelay.diffRequests).toEqual([]);
    expect(
      within(view.getByTestId('workspace-preview-app-bar')).getByTestId(
        'workspace-preview-cached',
      ),
    ).toBeTruthy();
    expect(view.queryByText('完整 diff 已缓存')).toBeNull();
  });
});

describe('[mobile-remote-access/cache-first-session] 会话缓存优先', () => {
  it('get_session 返回前先展示缓存 transcript', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const cachedSession = {
      id: 's1',
      agentId: 'fake-agent',
      status: 'completed' as const,
      title: 'Cached',
      createdAt: 1,
      updatedAt: 1,
      lastUserMessageAt: 1,
      lastSeq: 1,
    };
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: cachedSession }],
      { afterUpdatedAt: 1, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    await cache.replaceEvents(
      profile,
      's1',
      [
        {
          seq: 1,
          sessionId: 's1',
          type: 'user',
          payloadJson: JSON.stringify({
            type: 'user',
            uuid: 'u1',
            message: { role: 'user', content: 'Cached hello' },
          }),
          createdAt: 1,
          rowKind: 'line',
        },
      ],
      1,
      1,
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let relayOptionsInput: MobileRelayOptions | null = null;
    const fake = {
      connect: jest.fn(async () => {
        relayOptionsInput?.onConnected?.();
      }),
      request: jest.fn(async (method: string) => {
        if (method === 'get_session') {
          await gate;
          return { session: { ...cachedSession }, storeEpoch: 'epoch-1' };
        }
        if (method === 'list_agents') return { agents: [] };
        if (method === 'list_models') return { models: [] };
        return {};
      }),
      subscribeSession: jest.fn(),
      unsubscribeSession: jest.fn(),
      listSessionEvents: jest.fn(async () => ({ events: [], lastSeq: 1 })),
      close: jest.fn(),
    };
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => {
          relayOptionsInput = options;
          return fake as unknown as MobileRelayClient;
        }}
      />,
    );
    expect(await view.findByText('Cached hello')).toBeTruthy();
    expect(view.getByTestId('app-bar-loading')).toBeTruthy();
    release();
    await act(async () => {
      await Promise.resolve();
    });
    view.unmount();
  });

  it('[mobile-workspace/session-detail-cache-refresh] 网络补拉期间显示 AppBar 指示', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const cachedSession = {
      id: 's1',
      agentId: 'fake-agent',
      status: 'completed' as const,
      title: 'Cached',
      createdAt: 1,
      updatedAt: 1,
      lastUserMessageAt: 1,
      lastSeq: 0,
    };
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: cachedSession }],
      { afterUpdatedAt: 1, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let relayOptionsInput: MobileRelayOptions | null = null;
    const fake = {
      connect: jest.fn(async () => {
        relayOptionsInput?.onConnected?.();
      }),
      request: jest.fn(async (method: string) => {
        if (method === 'get_session') {
          await gate;
          return { session: { ...cachedSession }, storeEpoch: 'epoch-1' };
        }
        if (method === 'list_agents') return { agents: [] };
        if (method === 'list_models') return { models: [] };
        return {};
      }),
      subscribeSession: jest.fn(),
      unsubscribeSession: jest.fn(),
      listSessionEvents: jest.fn(async () => ({ events: [], lastSeq: 0 })),
      close: jest.fn(),
    };
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => {
          relayOptionsInput = options;
          return fake as unknown as MobileRelayClient;
        }}
      />,
    );

    await waitFor(() => expect(view.getByTestId('app-bar-loading')).toBeTruthy());
    expect(view.queryByTestId('app-bar-loading-center')).toBeNull();
    expect(
      within(view.getByTestId('app-bar-loading-project')).getByTestId('app-bar-loading'),
    ).toBeTruthy();
    release();
    await waitFor(() => expect(view.queryByTestId('app-bar-loading')).toBeNull());
  });
});

describe('[mobile-workspace/plan-card] 计划审批卡', () => {
  const planPayload = {
    approvalId: 'approval-1',
    placement: 'post_turn',
    plan: '# Plan\n\n1. change code\n2. run tests',
    options: [
      { id: 'implement', kind: 'approve', targetMode: 'default' },
      {
        id: 'implement_fresh',
        kind: 'approve',
        targetMode: 'default',
        freshContext: true,
        showContextUsage: true,
      },
      { id: 'stay', kind: 'reject' },
    ],
    contextUsage: { usedTokens: 1000, windowTokens: 128000 },
    turnId: 'turn-plan',
  };

  async function renderSession(): Promise<ReturnType<typeof render>> {
    return render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
  }

  it('[mobile-workspace/plan-card] 展示正文、选项与上下文用量', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'plan.approval.requested',
      payload: planPayload,
    });
    expect(await view.findByTestId('plan-approval-card')).toBeTruthy();
    expect(view.getByTestId('plan-approval-markdown')).toBeTruthy();
    expect(view.getByTestId('plan-option-implement')).toBeTruthy();
    expect(view.getByTestId('plan-option-implement_fresh')).toBeTruthy();
    expect(view.getByTestId('plan-approval-usage').props.children).toContain('1k');
    expect(view.getByTestId('plan-approval-document')).toBeTruthy();
    expect(view.getByTestId('plan-approval-actions')).toBeTruthy();
    expect(view.getByText('是否继续？')).toBeTruthy();
  });

  it('[mobile-workspace/plan-feedback] 提交反馈', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'plan.approval.requested',
      payload: {
        ...planPayload,
        approvalId: 'approval-feedback',
        options: [
          { id: 'manual', kind: 'approve', targetMode: 'default' },
          { id: 'feedback', kind: 'feedback' },
        ],
      },
    });
    await fireEvent.press(view.getByTestId('plan-option-feedback'));
    await fireEvent.changeText(view.getByTestId('plan-feedback-input'), 'add tests');
    await fireEvent.press(view.getByTestId('plan-feedback-submit'));
    await waitFor(() =>
      expect(
        relay().requests.find((req) => req.method === 'respond_plan_approval'),
      ).toBeTruthy(),
    );
    expect(
      relay().requests.find((req) => req.method === 'respond_plan_approval')?.params,
    ).toMatchObject({
      sessionId: 's1',
      approvalId: 'approval-feedback',
      optionId: 'feedback',
      feedback: 'add tests',
    });
    await event({
      seq: 2,
      type: 'plan.approval.resolved',
      payload: {
        approvalId: 'approval-feedback',
        optionId: 'feedback',
        status: 'feedback',
        feedback: 'add tests',
      },
    });
    await waitFor(() => expect(view.getByTestId('plan-approval-status')).toBeTruthy());
    expect(view.getByTestId('plan-approval-status').props.children).toBe(
      '已选择：告诉 Claude 要修改什么',
    );
    expect(view.getByTestId('plan-feedback-text').props.children).toBe('add tests');
  });

  it('[mobile-workspace/plan-accept-edits-label] auto 不可用时展示原生回退文案', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'plan.approval.requested',
      payload: {
        ...planPayload,
        approvalId: 'approval-accept-edits',
        options: [
          { id: 'accept_edits', kind: 'approve', targetMode: 'acceptEdits' },
          { id: 'manual', kind: 'approve', targetMode: 'default' },
          { id: 'feedback', kind: 'feedback' },
        ],
      },
    });
    expect(await view.findByTestId('plan-option-accept_edits')).toBeTruthy();
    expect(view.getByText('是，自动接受编辑')).toBeTruthy();
    expect(view.getByText('告诉 Claude 要修改什么')).toBeTruthy();
    expect(view.queryByTestId('plan-feedback-input')).toBeNull();
    await fireEvent.press(view.getByTestId('plan-option-feedback'));
    expect(view.getByTestId('plan-feedback-input')).toBeTruthy();
  });

  it('[plan-approval/option-label-fallback] 未知选项回退 label 再回退 id', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'plan.approval.requested',
      payload: {
        ...planPayload,
        approvalId: 'approval-fallback',
        options: [
          { id: 'custom', label: 'Custom option', kind: 'approve', targetMode: 'default' },
          { id: 'bare', kind: 'approve' },
        ],
      },
    });
    expect(await view.findByTestId('plan-option-custom')).toBeTruthy();
    expect(within(view.getByTestId('plan-option-custom')).getByText('Custom option')).toBeTruthy();
    expect(within(view.getByTestId('plan-option-bare')).getByText('bare')).toBeTruthy();
  });

  it('[mobile-workspace/plan-card-resolved] 已处理后禁用', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({ seq: 1, type: 'plan.approval.requested', payload: planPayload });
    expect(await view.findByTestId('plan-approval-card')).toBeTruthy();
    await event({
      seq: 2,
      type: 'plan.approval.resolved',
      payload: {
        approvalId: 'approval-1',
        optionId: 'implement',
        status: 'approved',
        mode: 'default',
        turnId: 'turn-impl',
      },
    });
    await waitFor(() => expect(view.getByTestId('plan-approval-status')).toBeTruthy());
    expect(view.getByTestId('plan-approval-status').props.children).toBe(
      '已选择：是，实施此计划',
    );
    expect(view.queryByTestId('plan-option-implement')).toBeNull();
  });

  it('[mobile-workspace/plan-card-order] 计划卡按事件顺序插入并原位更新', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.started',
      turnId: 'turn-plan',
      payload: { turnId: 'turn-plan' },
    });
    await event({
      seq: 2,
      type: 'assistant',
      rowKind: 'line',
      turnId: 'turn-plan',
      payload: {
        type: 'assistant',
        uuid: 'a-before-plan',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'before plan' }],
        },
      },
    });
    await event({
      seq: 3,
      type: 'plan.approval.requested',
      turnId: 'turn-plan',
      payload: planPayload,
    });
    await event({
      seq: 4,
      type: 'assistant',
      rowKind: 'line',
      turnId: 'turn-plan',
      payload: {
        type: 'assistant',
        uuid: 'a-after-plan',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'after plan' }],
        },
      },
    });
    await event({
      seq: 5,
      type: 'turn.completed',
      turnId: 'turn-plan',
      payload: {
        turnId: 'turn-plan',
        usage: { inputTokens: 10, outputTokens: 5 },
      },
    });
    await waitFor(() => expect(view.getByTestId('plan-approval-card')).toBeTruthy());
    await waitFor(() => expect(view.getByText('after plan')).toBeTruthy());

    const serialized = JSON.stringify(view.toJSON());
    expect(serialized.indexOf('before plan')).toBeLessThan(
      serialized.indexOf('plan-approval-card'),
    );
    expect(serialized.indexOf('plan-approval-card')).toBeLessThan(
      serialized.indexOf('after plan'),
    );
    expect(serialized.indexOf('plan-approval-card')).toBeLessThan(
      serialized.indexOf('turn-summary-turn-plan'),
    );
    expect(view.getAllByTestId('plan-approval-card')).toHaveLength(1);

    await event({
      seq: 6,
      type: 'plan.approval.resolved',
      payload: {
        approvalId: 'approval-1',
        optionId: 'implement',
        status: 'approved',
        mode: 'default',
        turnId: 'turn-impl',
      },
    });
    await waitFor(() =>
      expect(view.getByTestId('plan-approval-status').props.children).toBe(
        '已选择：是，实施此计划',
      ),
    );
    expect(view.getAllByTestId('plan-approval-card')).toHaveLength(1);
    const resolved = JSON.stringify(view.toJSON());
    expect(resolved.indexOf('plan-approval-card')).toBeLessThan(
      resolved.indexOf('after plan'),
    );
  });

  it('[events/plan-approval-anchor-live-exit] ExitPlanMode 仍为 live 条目时卡片渲染在其后', async () => {
    const view = await renderSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.started',
      turnId: 'turn-plan',
      payload: { turnId: 'turn-plan' },
    });
    await event({
      seq: 2,
      type: 'turn.delta',
      payload: { turnId: 'turn-plan', itemId: 'assistant-live', text: '是否要修：' },
    });
    await event({
      seq: 3,
      type: 'turn.item.started',
      payload: {
        turnId: 'turn-plan',
        item: {
          type: 'toolCall',
          id: 'call-exit',
          turnId: 'turn-plan',
          name: 'ExitPlanMode',
          kind: 'other',
          status: 'inProgress',
          input: { plan: '# Plan' },
        },
      },
    });
    await event({
      seq: 2,
      type: 'plan.approval.requested',
      turnId: 'turn-plan',
      payload: {
        ...planPayload,
        approvalId: 'approval-live',
        placement: 'in_turn',
        options: [{ id: 'accept_edits', kind: 'approve', targetMode: 'acceptEdits' }],
      },
    });
    expect(await view.findByTestId('plan-approval-card')).toBeTruthy();
    const group = view.getByTestId('process-group-process-call-exit');
    expect(group).toHaveTextContent(/正在使用 ExitPlanMode/);
    const serialized = JSON.stringify(view.toJSON());
    expect(serialized.indexOf('process-group-process-call-exit')).toBeGreaterThanOrEqual(0);
    expect(serialized.indexOf('process-group-process-call-exit')).toBeLessThan(
      serialized.indexOf('plan-approval-card'),
    );
  });

  it('[mobile-workspace/plan-card-reconnect] 断开重连后恢复计划卡', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const first = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({ seq: 1, type: 'plan.approval.requested', payload: planPayload });
    expect(await first.findByTestId('plan-approval-card')).toBeTruthy();
    await waitFor(async () => {
      const cached = await cache.loadEvents(profile, 's1');
      expect(cached.lastSeq).toBe(1);
    });
    await first.unmount();

    FakeRelay.events = [];
    FakeRelay.sessionLastSeq = 1;
    const before = FakeRelay.listCalls.length;
    const second = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    expect(await second.findByTestId('plan-approval-card')).toBeTruthy();
    expect(FakeRelay.listCalls.length).toBe(before);
    expect(second.getAllByTestId('plan-approval-card')).toHaveLength(1);
    await second.unmount();
  });
});

describe('[mobile-remote-access/permission] 重进会话恢复选择', () => {
  it('最后是权限请求时，重新打开会话仍显示权限卡片', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const first = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'permission.requested',
      payload: { permissionId: 'p1', detail: 'run tests' },
    });
    expect(first.getByTestId('permission-card')).toBeTruthy();
    await waitFor(async () => {
      const cached = await cache.loadEvents(profile, 's1');
      expect(cached.lastSeq).toBe(1);
    });
    await first.unmount();

    // The cached cursor already covers the durable history: the re-opened
    // session must rebuild the pending permission from cache alone.
    FakeRelay.events = [];
    FakeRelay.sessionLastSeq = 1;
    const before = FakeRelay.listCalls.length;
    const second = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    expect(await second.findByTestId('permission-card')).toBeTruthy();
    expect(second.getByText('run tests')).toBeTruthy();
    expect(second.getByTestId('session-status').props.children).toBe('pending');
    expect(FakeRelay.listCalls.length).toBe(before);
    await second.unmount();
  });
});

describe('[mobile-remote-access/store-epoch-reset] 数据重置后重建', () => {
  it('epoch 变化清空缓存并应用新事件', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    await cache.applySessionChanges(
      profile,
      [
        {
          kind: 'session',
          changedAt: 5,
          session: {
            id: 's1',
            agentId: 'fake-agent',
            status: 'completed' as const,
            title: 'Old',
            createdAt: 1,
            updatedAt: 5,
            lastUserMessageAt: 5,
            lastSeq: 5,
          },
        },
      ],
      { afterUpdatedAt: 5, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    await cache.replaceEvents(
      profile,
      's1',
      [
        {
          seq: 5,
          sessionId: 's1',
          type: 'user',
          payloadJson: JSON.stringify({
            type: 'user',
            uuid: 'stale',
            message: { role: 'user', content: 'Stale' },
          }),
          createdAt: 5,
          rowKind: 'line',
        },
      ],
      5,
      5,
    );
    FakeRelay.storeEpoch = 'epoch-2';
    FakeRelay.sessionLastSeq = 1;
    FakeRelay.events = [
      {
        seq: 1,
        sessionId: 's1',
        type: 'user',
        payloadJson: JSON.stringify({
          type: 'user',
          uuid: 'fresh',
          message: { role: 'user', content: 'Fresh' },
        }),
        createdAt: 1,
        rowKind: 'line',
      },
    ];
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(view.queryByText('Stale')).toBeNull());
    expect(await view.findByText('Fresh')).toBeTruthy();
    view.unmount();
  });
});

describe('[mobile-workspace/files-directory-lazy] 展开目录才读取', () => {
  it('打开文件视图只请求根目录，展开后才请求子目录', async () => {
    FakeRelay.files = [file('src/a.ts', 1)];
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('folder-src')).toBeTruthy());
    expect(FakeRelay.filesCalls.map((call) => call.directory)).toEqual(['']);
    expect(FakeRelay.filesCalls.some((call) => call.directory === 'src')).toBe(false);

    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    expect(FakeRelay.filesCalls.map((call) => call.directory)).toEqual(['', 'src']);
  });
});

describe('[mobile-workspace/files-directory-cache] 折叠后再次展开命中缓存', () => {
  it('同一目录折叠后再次展开不重复请求', async () => {
    FakeRelay.files = [file('src/a.ts', 1)];
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('folder-src')).toBeTruthy());

    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    await fireEvent.press(view.getByTestId('folder-src'));
    expect(view.queryByTestId('file-row-src/a.ts')).toBeNull();
    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());

    expect(
      FakeRelay.filesCalls.filter((call) => call.directory === 'src'),
    ).toHaveLength(1);
  });
});

describe('[mobile-workspace/files-directory-loading] 目录加载状态', () => {
  it('请求期间显示占位，其他区域保持可用', async () => {
    FakeRelay.files = [file('src/a.ts', 1)];
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('folder-src')).toBeTruthy());

    let release: () => void = () => undefined;
    FakeRelay.dirGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('folder-loading-src')).toBeTruthy());
    expect(view.getByTestId('session-view-trigger')).toBeTruthy();

    release();
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    expect(view.queryByTestId('folder-loading-src')).toBeNull();
  });
});

describe('[mobile-workspace/files-directory-error] 目录读取失败可重试', () => {
  it('目录级错误与重试不影响其他区域', async () => {
    FakeRelay.files = [file('src/a.ts', 1)];
    FakeRelay.dirListings['src'] = { error: '目录读取失败' };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('folder-src')).toBeTruthy());

    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('folder-error-src')).toBeTruthy());
    expect(view.getByTestId('session-view-trigger')).toBeTruthy();

    FakeRelay.dirListings['src'] = {
      entries: [
        { path: 'src/a.ts', name: 'a.ts', directory: false, size: 1, updatedAt: 1 },
      ],
    };
    await fireEvent.press(view.getByTestId('folder-error-src-retry'));
    await waitFor(() => expect(view.getByTestId('file-row-src/a.ts')).toBeTruthy());
    expect(view.queryByTestId('folder-error-src')).toBeNull();
  });
});

describe('[mobile-workspace/files-directory-empty] 空目录状态', () => {
  it('展开空目录显示空状态，不显示全局空态', async () => {
    FakeRelay.files = [file('src/a.ts', 1)];
    FakeRelay.dirListings['src'] = { entries: [] };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('folder-src')).toBeTruthy());

    await fireEvent.press(view.getByTestId('folder-src'));
    await waitFor(() => expect(view.getByTestId('folder-empty-src')).toBeTruthy());
    expect(view.queryByText('没有可展示的文件')).toBeNull();
  });
});

describe('[mobile-workspace/files-directory-pagination] 加载更多', () => {
  it('点击加载更多追加下一页并保持顺序', async () => {
    FakeRelay.dirPageSize = 1;
    FakeRelay.dirListings[''] = {
      entries: [
        { path: 'a.txt', name: 'a.txt', directory: false, size: 1, updatedAt: 1 },
        { path: 'b.txt', name: 'b.txt', directory: false, size: 2, updatedAt: 2 },
      ],
    };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('file-row-a.txt')).toBeTruthy());
    expect(view.queryByTestId('file-row-b.txt')).toBeNull();
    expect(view.getByTestId('files-more')).toBeTruthy();

    await fireEvent.press(view.getByTestId('files-more'));
    await waitFor(() => expect(view.getByTestId('file-row-b.txt')).toBeTruthy());
    expect(visibleTreeRows(view)).toEqual(['file-row-a.txt', 'file-row-b.txt']);
    expect(view.queryByTestId('files-more')).toBeNull();
    expect(FakeRelay.filesCalls.map((call) => call.after ?? null)).toEqual([null, 'a.txt']);
  });
});

describe('[mobile-workspace/files-markdown-preview] Markdown 默认渲染', () => {
  it('Markdown 文件默认渲染，非 Markdown 仍为纯文本，重开恢复预览', async () => {
    FakeRelay.files = [file('README.md', 20), file('notes.txt', 5)];
    FakeRelay.fileContents['README.md'] = { content: '# Title\n\n- item', size: 20 };
    FakeRelay.fileContents['notes.txt'] = { content: 'plain text', size: 5 };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('files-total')).toHaveTextContent('2'));

    await fireEvent.press(view.getByTestId('file-row-README.md'));
    await waitFor(() =>
      expect(view.getByTestId('file-content-markdown-README.md')).toBeTruthy(),
    );
    const dialog = view.getByTestId('workspace-preview-screen');
    expect(within(dialog).getByText('Title')).toBeTruthy();
    expect(within(dialog).getByText('item')).toBeTruthy();
    expect(view.queryByTestId('file-content-README.md')).toBeNull();
    expect(view.getByTestId('file-preview-mode-preview')).toBeTruthy();

    await fireEvent.press(view.getByTestId('app-bar-back'));
    await fireEvent.press(view.getByTestId('file-row-notes.txt'));
    await waitFor(() => expect(view.getByTestId('file-content-notes.txt')).toBeTruthy());
    expect(view.getByText('plain text')).toBeTruthy();
    expect(view.queryByTestId('file-content-markdown-notes.txt')).toBeNull();

    await fireEvent.press(view.getByTestId('app-bar-back'));
    await fireEvent.press(view.getByTestId('file-row-README.md'));
    await waitFor(() =>
      expect(view.getByTestId('file-content-markdown-README.md')).toBeTruthy(),
    );
    expect(view.getByTestId('file-preview-mode-preview')).toBeTruthy();
  });
});

describe('[mobile-workspace/files-markdown-source-toggle] 预览与源码切换', () => {
  it('源码显示原始文本，切回预览不重新读取', async () => {
    FakeRelay.files = [file('README.md', 20)];
    FakeRelay.fileContents['README.md'] = { content: '# Title\n\nBody', size: 14 };
    const view = await renderWorkspaceSession();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('file-row-README.md')).toBeTruthy());
    await fireEvent.press(view.getByTestId('file-row-README.md'));
    await waitFor(() =>
      expect(view.getByTestId('file-content-markdown-README.md')).toBeTruthy(),
    );
    expect(FakeRelay.contentRequests).toEqual(['README.md']);

    await fireEvent.press(view.getByTestId('file-preview-mode-source'));
    await waitFor(() => expect(view.getByTestId('file-content-README.md')).toBeTruthy());
    expect(view.getByTestId('file-content-README.md')).toHaveTextContent(/# Title/);
    expect(view.queryByTestId('file-content-markdown-README.md')).toBeNull();

    await fireEvent.press(view.getByTestId('file-preview-mode-preview'));
    await waitFor(() =>
      expect(view.getByTestId('file-content-markdown-README.md')).toBeTruthy(),
    );
    expect(FakeRelay.contentRequests).toEqual(['README.md']);
  });
});

describe('[mobile-workspace/files-markdown-image] 工作区图片内嵌', () => {
  it('相对图片经缓存内嵌，远程与失败图片回退替代文本', async () => {
    FakeRelay.files = [
      file('README.md', 80),
      file('a.png', 100),
    ];
    FakeRelay.fileContents['README.md'] = {
      content: [
        '# Docs',
        '![diagram](a.png)',
        '![missing](missing.png)',
        '![remote](https://example.com/a.png)',
      ].join('\n\n'),
      size: 80,
    };
    FakeRelay.fileContents['a.png'] = {
      size: 100,
      binary: true,
      sha256: 'b'.repeat(64),
      transfer: true,
    };
    FakeRelay.fileContents['missing.png'] = { error: '读取失败' };
    let cached: PreviewCacheEntry | null = null;
    const { cache } = previewCache(() => cached, '');
    const { transfer, stage, download } = transferPort(() => {
      cached = previewEntry('a.png', {
        sha256: 'b'.repeat(64),
        size: 100,
        binary: true,
        mimeType: 'image/png',
        fileName: 'content.png',
        fileUri: 'file:///cache/a.png',
      });
      return cached;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await fireEvent.press(view.getByTestId('session-view-trigger'));
    await fireEvent.press(view.getByTestId('session-tab-files'));
    await waitFor(() => expect(view.getByTestId('file-row-README.md')).toBeTruthy());
    await fireEvent.press(view.getByTestId('file-row-README.md'));

    const image = await view.findByTestId('file-markdown-image-a.png');
    expect(image.props.source.uri).toBe('file:///cache/a.png');
    expect(stage).toHaveBeenCalledWith(
      expect.anything(),
      's1',
      'file',
      'a.png',
      expect.any(String),
    );
    expect(download).toHaveBeenCalledTimes(1);
    expect(await view.findByText('[missing]')).toBeTruthy();
    expect(view.getByText('[remote]')).toBeTruthy();
    expect(FakeRelay.contentRequests).not.toContain(
      'https://example.com/a.png',
    );
  });
});

describe('[mobile-workspace/chat-scroll-restore] 预览返回滚动位置', () => {
  it('关闭文件预览后恢复聊天原来的滚动位置', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.fileContents = { 'videos/out.mp4': { content: 'media', size: 10 } };
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[打开成片](/Users/a/proj/videos/out.mp4)' },
    });
    const messages = view.getByTestId('messages');
    await fireEvent(messages, 'scroll', scrollEvent(100, 1000, 400));

    const scrollTo = ScrollView.prototype.scrollTo as jest.Mock;
    scrollTo.mockClear();
    await fireEvent.press(view.getByText(/打开成片/));
    await waitFor(() => expect(view.getByTestId('workspace-preview-app-bar')).toBeTruthy());
    await fireEvent.press(view.getByTestId('app-bar-back'));

    await waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith({ y: 100, animated: false }),
    );
  });
});

describe('[mobile-workspace/chat-markdown-image] 聊天工作区图片', () => {
  it('自动加载大图，展示缩略图并点击查看原图', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.fileContents = {
      'big.png': {
        size: 2 * 1024 * 1024,
        binary: true,
        sha256: 'c'.repeat(64),
        transfer: true,
      },
    };
    const cached = previewEntry('big.png', {
      sha256: 'c'.repeat(64),
      size: 2 * 1024 * 1024,
      binary: true,
      mimeType: 'image/png',
      fileName: 'content.png',
      fileUri: 'file:///cache/big.png',
    });
    const { cache, storeThumbnail } = previewCache(() => cached, '');
    const { transfer } = transferPort(() => cached);
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '![冲刺盘带](/Users/a/proj/big.png)' },
    });

    const picture = await view.findByTestId('chat-markdown-image-picture-big.png');
    expect(picture.props.source.uri).toBe('file:///cache/thumb.jpg');
    expect(FakeRelay.contentRequests).toContain('big.png');
    expect(storeThumbnail).toHaveBeenCalledWith(
      'c'.repeat(64),
      'file:///cache/big.png-jpeg',
      { width: 1, height: 1 },
    );

    await fireEvent.press(view.getByTestId('chat-markdown-image-big.png'));
    expect(view.getByTestId('chat-image-viewer')).toBeTruthy();
    expect(view.getByTestId('chat-image-viewer-image').props.source.uri).toBe(
      'file:///cache/big.png',
    );
    await fireEvent.press(view.getByTestId('chat-image-viewer-close'));
    await waitFor(() => expect(view.queryByTestId('chat-image-viewer')).toBeNull());
  });

  it('小图直接展示原图，不可渲染图片回退替代文本', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.fileContents = {
      'small.png': { size: 100, binary: true, sha256: 'd'.repeat(64), transfer: true },
      'missing.png': { error: '读取失败' },
    };
    const cached = previewEntry('small.png', {
      sha256: 'd'.repeat(64),
      size: 100,
      binary: true,
      mimeType: 'image/png',
      fileName: 'content.png',
      fileUri: 'file:///cache/small.png',
    });
    const { cache, storeThumbnail } = previewCache(() => cached, '');
    const { transfer } = transferPort(() => cached);
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        previewCache={cache}
        transfer={transfer}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: {
        text: [
          '![小图](/Users/a/proj/small.png)',
          '![远程](https://example.com/a.png)',
          '![越界](file:///tmp/a.png)',
          '![缺失](./missing.png)',
        ].join('\n\n'),
      },
    });

    const picture = await view.findByTestId('chat-markdown-image-picture-small.png');
    expect(picture.props.source.uri).toBe('file:///cache/small.png');
    expect(storeThumbnail).not.toHaveBeenCalled();
    expect(view.getByText('[远程]')).toBeTruthy();
    expect(view.getByText('[越界]')).toBeTruthy();
    expect(FakeRelay.contentRequests).not.toContain('https://example.com/a.png');

    const fallback = await view.findByTestId('chat-markdown-image-fallback-missing.png');
    await fireEvent.press(fallback);
    await waitFor(() => expect(view.getByTestId('workspace-preview-app-bar')).toBeTruthy());
  });
});

describe('[mobile-workspace/chat-directory-link-reveal] 聊天目录链接定位', () => {
  it('点击目录链接切到文件视图并展开聚焦目录', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.files = [file('docs/a.md', 10)];
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[文档目录](/Users/a/proj/docs)' },
    });

    await fireEvent.press(await view.findByText(/文档目录/));

    const folder = await view.findByTestId('folder-docs');
    expect(folder.props.accessibilityState).toMatchObject({ expanded: true });
    expect(await view.findByTestId('file-row-docs/a.md')).toBeTruthy();
    expect(view.queryByTestId('workspace-preview-app-bar')).toBeNull();
  });

  it('目录仍进入预览时显示专用说明与打开文件页入口', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.dirListings['dir'] = { error: 'not a directory' };
    FakeRelay.fileContents['dir'] = { error: 'path is a directory' };
    const view = await renderScreen();
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[目录](/Users/a/proj/dir)' },
    });

    await fireEvent.press(await view.findByText(/目录/));

    expect(await view.findByTestId('file-directory-title-dir')).toBeTruthy();
    expect(view.queryByText(/Something went wrong/)).toBeNull();
    await fireEvent.press(view.getByTestId('file-open-directory-dir'));
    await waitFor(() => expect(view.queryByTestId('workspace-preview-app-bar')).toBeNull());
    expect(view.getByTestId('files-total')).toBeTruthy();
  });
});

describe('[mobile-workspace/session-tab-back] 会话内视图返回聊天', () => {
  it('打开目录后 AppBar 返回回到聊天而不是退出会话', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    FakeRelay.files = [file('docs/a.md', 10)];
    const onBack = jest.fn();
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
        onBack={onBack}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((request) => request.method === 'get_session')).toBe(true),
    );
    await event({
      seq: 1,
      type: 'turn.delta',
      turnId: 't1',
      payload: { text: '[文档目录](/Users/a/proj/docs)' },
    });
    await fireEvent.press(await view.findByText(/文档目录/));
    await waitFor(() => expect(view.getByTestId('folder-docs')).toBeTruthy());

    await fireEvent.press(view.getByTestId('app-bar-back'));

    expect(onBack).not.toHaveBeenCalled();
    expect(view.getByTestId('chat-input')).toBeTruthy();
  });
});

describe('[mobile-workspace/local-service-link] 本地服务地址', () => {
  it('点击回环地址时可在电脑上打开', async () => {
    FakeRelay.projectPath = '/Users/a/proj';
    const alertSpy = jest
      .spyOn(Alert, 'alert')
      .mockImplementation((_title, _message, buttons) => {
        buttons?.find((button) => button.text === '在电脑上打开')?.onPress?.();
      });
    try {
      const view = await renderScreen();
      await waitFor(() =>
        expect(relay().requests.some((request) => request.method === 'get_session')).toBe(true),
      );
      await event({
        seq: 1,
        type: 'turn.delta',
        turnId: 't1',
        payload: { text: '[本地](http://127.0.0.1:5173/)' },
      });

      await fireEvent.press(await view.findByText(/本地/));

      await waitFor(() =>
        expect(FakeRelay.calls).toContain('open_url_on_computer'),
      );
      expect(alertSpy).toHaveBeenCalled();
    } finally {
      alertSpy.mockRestore();
    }
  });
});

describe('[mobile-workspace/short-transcript-top-aligned] 短会话顶部对齐', () => {
  afterEach(() => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = true;
  });

  const FOOTER_HEIGHT = 14;

  function startRenderingFromBottom(
    view: Awaited<ReturnType<typeof render>>,
  ): boolean | undefined {
    return view.getByTestId('messages').props.maintainVisibleContentPosition
      ?.startRenderingFromBottom;
  }

  function transcriptOpacity(
    view: Awaited<ReturnType<typeof render>>,
  ): number | undefined {
    return StyleSheet.flatten(view.getByTestId('messages').props.style)?.opacity ?? 1;
  }

  /**
   * 按 FlashList 真机语义测量：贴底渲染时容器被顶部调整边距补齐，
   * onContentSizeChange 报出的高度为 viewport + footer。
   */
  async function measureTranscript(
    view: Awaited<ReturnType<typeof render>>,
    sizes: { viewportHeight: number; footerHeight: number; contentHeight: number },
  ): Promise<void> {
    await fireEvent(
      view.getByTestId('transcript-footer'),
      'layout',
      layoutEvent(sizes.footerHeight),
    );
    const messages = view.getByTestId('messages');
    await fireEvent(messages, 'layout', layoutEvent(sizes.viewportHeight));
    await fireEvent(messages, 'contentSizeChange', 400, sizes.contentHeight);
  }

  it('内容不足一屏且没有更早历史时从顶部排布', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    seedMessages(1, 2);
    const view = await renderScreen();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    // 首次测量前保持从底部开始渲染，长会话不会先顶部再跳到底部；列表同时隐藏，
    // 避免短会话先把贴底位置显示出来。
    expect(startRenderingFromBottom(view)).toBe(true);
    expect(transcriptOpacity(view)).toBe(0);

    // 真机短内容贴底时内容高度为 viewport + footer，而非裸内容高度。
    await measureTranscript(view, {
      viewportHeight: 800,
      footerHeight: FOOTER_HEIGHT,
      contentHeight: 800 + FOOTER_HEIGHT,
    });
    await waitFor(() => expect(startRenderingFromBottom(view)).toBe(false));
    expect(transcriptOpacity(view)).toBe(1);
    view.unmount();
  });

  it('footer 未测量前保持隐藏与贴底渲染', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    seedMessages(1, 2);
    const view = await renderScreen();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    const messages = view.getByTestId('messages');
    await fireEvent(messages, 'layout', layoutEvent(800));
    await fireEvent(messages, 'contentSizeChange', 400, 800 + FOOTER_HEIGHT);
    expect(startRenderingFromBottom(view)).toBe(true);
    expect(transcriptOpacity(view)).toBe(0);

    await fireEvent(
      view.getByTestId('transcript-footer'),
      'layout',
      layoutEvent(FOOTER_HEIGHT),
    );
    await waitFor(() => expect(startRenderingFromBottom(view)).toBe(false));
    expect(transcriptOpacity(view)).toBe(1);
    view.unmount();
  });

  it('footer 较大时总内容高度超过视口仍从顶部排布', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    seedMessages(1, 2);
    const view = await renderScreen();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));

    await measureTranscript(view, {
      viewportHeight: 800,
      footerHeight: 220,
      contentHeight: 800 + 220,
    });
    await waitFor(() => expect(startRenderingFromBottom(view)).toBe(false));
    expect(transcriptOpacity(view)).toBe(1);
    view.unmount();
  });

  it('内容高于视口时保持从底部开始渲染', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    seedMessages(1, 2);
    const view = await renderScreen();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    expect(startRenderingFromBottom(view)).toBe(true);
    expect(transcriptOpacity(view)).toBe(0);

    await measureTranscript(view, {
      viewportHeight: 800,
      footerHeight: FOOTER_HEIGHT,
      contentHeight: 900,
    });
    await waitFor(() => expect(startRenderingFromBottom(view)).toBe(true));
    expect(transcriptOpacity(view)).toBe(1);
    view.unmount();
  });

  it('更早历史加载中以及耗尽后短内容始终保持顶部排布', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    seedMessages(1, 45);
    const view = await renderScreen();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    let release!: () => void;
    FakeRelay.listGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await measureTranscript(view, {
      viewportHeight: 800,
      footerHeight: FOOTER_HEIGHT,
      contentHeight: 800 + FOOTER_HEIGHT,
    });
    await waitFor(() => expect(FakeRelay.listCalls).toHaveLength(2));
    // 更早历史仍在加载（hasOlder=true）时，首次可见即为顶部排布。
    expect(startRenderingFromBottom(view)).toBe(false);
    expect(transcriptOpacity(view)).toBe(1);
    expect(view.getByTestId('older-history-loading')).toBeTruthy();

    release();
    FakeRelay.listGate = null;
    await waitFor(() => expect(view.getByText('message 1')).toBeTruthy());
    await waitFor(() => expect(view.queryByTestId('older-history')).toBeNull());
    // hasOlder 翻为 false 后不得重新贴底或再次切换对齐。
    expect(startRenderingFromBottom(view)).toBe(false);
    expect(transcriptOpacity(view)).toBe(1);
    view.unmount();
  });

  it('更早历史加载失败且内容不足一屏时保持顶部排布', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    seedMessages(1, 45);
    const view = await renderScreen();
    await waitFor(() => expect(FakeRelay.subscribeCalls).toHaveLength(1));
    FakeRelay.listFailures = 1;
    await measureTranscript(view, {
      viewportHeight: 800,
      footerHeight: FOOTER_HEIGHT,
      contentHeight: 800 + FOOTER_HEIGHT,
    });
    await waitFor(() => expect(view.getByTestId('older-history-error')).toBeTruthy());
    expect(startRenderingFromBottom(view)).toBe(false);
    expect(transcriptOpacity(view)).toBe(1);
    view.unmount();
  });

  it('缓存打开时 firstSeq 未知导致 hasOlder 短暂为 true，首帧仍为顶部排布', async () => {
    globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = false;
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    const cachedSession = {
      id: 's1',
      agentId: 'fake-agent',
      status: 'completed' as const,
      title: 'Cached',
      createdAt: 1,
      updatedAt: 1,
      lastUserMessageAt: 1,
      lastSeq: 1,
    };
    await cache.applySessionChanges(
      profile,
      [{ kind: 'session', changedAt: 1, session: cachedSession }],
      { afterUpdatedAt: 1, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    await cache.replaceEvents(
      profile,
      's1',
      [
        {
          seq: 1,
          sessionId: 's1',
          type: 'user',
          payloadJson: JSON.stringify({
            type: 'user',
            uuid: 'u1',
            message: { role: 'user', content: 'Cached hello' },
          }),
          createdAt: 1,
          rowKind: 'line',
        },
      ],
      1,
      0,
    );
    let releaseSession!: () => void;
    const sessionGate = new Promise<void>((resolve) => {
      releaseSession = resolve;
    });
    let releaseOlder!: () => void;
    const olderGate = new Promise<void>((resolve) => {
      releaseOlder = resolve;
    });
    const listSessionEvents = jest.fn(async () => {
      await olderGate;
      return { events: [], lastSeq: 1, firstSeq: 1 };
    });
    const fake = {
      connect: jest.fn(async () => undefined),
      request: jest.fn(async (method: string) => {
        if (method === 'get_session') {
          await sessionGate;
          return { session: { ...cachedSession }, storeEpoch: 'epoch-1' };
        }
        if (method === 'list_agents') return { agents: [] };
        if (method === 'list_models') return { models: [] };
        return {};
      }),
      subscribeSession: jest.fn(),
      unsubscribeSession: jest.fn(),
      listSessionEvents,
      close: jest.fn(),
    };
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        sessionCache={cache}
        createRelay={() => fake as unknown as MobileRelayClient}
      />,
    );
    expect(await view.findByText('Cached hello')).toBeTruthy();

    await measureTranscript(view, {
      viewportHeight: 800,
      footerHeight: FOOTER_HEIGHT,
      contentHeight: 800 + FOOTER_HEIGHT,
    });
    // 缓存路径 firstSeq 未知时 hasOlder=true，触发自动补齐但尚未返回。
    await waitFor(() => expect(listSessionEvents).toHaveBeenCalled());
    expect(startRenderingFromBottom(view)).toBe(false);
    expect(transcriptOpacity(view)).toBe(1);

    releaseOlder();
    releaseSession();
    await act(async () => {
      await Promise.resolve();
    });
    expect(startRenderingFromBottom(view)).toBe(false);
    expect(transcriptOpacity(view)).toBe(1);
    view.unmount();
  });
});

describe('[mobile-workspace/session-header-stable] 会话页 AppBar 布局稳定', () => {
  function titleFontSize(view: Awaited<ReturnType<typeof render>>): number | undefined {
    return StyleSheet.flatten(view.getByTestId('app-bar-title').props.style).fontSize;
  }

  it('[mobile-workspace/session-header-stable] 项目名延迟返回时首帧即紧凑标题并保留项目行', async () => {
    FakeRelay.projectId = 'p1';
    FakeRelay.projectName = 'Demo Project';
    let releaseProject!: () => void;
    FakeRelay.projectGate = new Promise<void>((resolve) => {
      releaseProject = resolve;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        initialHeader={{ title: 'Seed Title', projectId: 'p1' }}
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    expect(titleFontSize(view)).toBe(16);
    expect(view.getByTestId('app-bar-project').props.children).toBe('');
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_project')).toBe(true),
    );
    expect(titleFontSize(view)).toBe(16);
    expect(view.getByTestId('app-bar-project').props.children).toBe('');

    await act(async () => {
      releaseProject();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(view.getByTestId('app-bar-project')).toHaveTextContent('Demo Project'),
    );
    expect(titleFontSize(view)).toBe(16);
    view.unmount();
  });

  it('[mobile-workspace/session-header-seed] 从入口快照首帧显示已知标题与项目名', async () => {
    let releaseSession!: () => void;
    let releaseProject!: () => void;
    FakeRelay.sessionGate = new Promise<void>((resolve) => {
      releaseSession = resolve;
    });
    FakeRelay.projectGate = new Promise<void>((resolve) => {
      releaseProject = resolve;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        initialHeader={{ title: 'Seed Title', projectId: 'p1', projectName: 'Seed Project' }}
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('Seed Title');
    expect(view.getByTestId('app-bar-project')).toHaveTextContent('Seed Project');
    expect(titleFontSize(view)).toBe(16);
    await act(async () => {
      releaseSession();
      releaseProject();
      await Promise.resolve();
    });
    view.unmount();
  });

  it('缓存水合时从项目缓存解析项目名且标题保持紧凑', async () => {
    const cache = new SessionCache(new MemorySessionCacheStore());
    const profile = sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
    await cache.applySessionChanges(
      profile,
      [
        {
          kind: 'session',
          changedAt: 20,
          session: {
            id: 's1',
            agentId: 'fake-agent',
            status: 'completed',
            title: 'Cached Title',
            createdAt: 1,
            updatedAt: 20,
            lastUserMessageAt: 20,
            lastSeq: 20,
            projectId: 'p1',
          },
        },
      ],
      { afterUpdatedAt: 20, afterSessionId: 's1', storeEpoch: 'epoch-1' },
    );
    await cache.saveDocument(profile, catalogCacheKeys.projectSummary('p1'), {
      project: {
        id: 'p1',
        name: 'Cached Project',
        path: '/demo',
        currentBranch: 'main',
        isGit: true,
        sessionCount: 1,
        branchCount: 1,
        worktreeCount: 0,
      },
    });
    let releaseSession!: () => void;
    let releaseProject!: () => void;
    FakeRelay.sessionGate = new Promise<void>((resolve) => {
      releaseSession = resolve;
    });
    FakeRelay.projectGate = new Promise<void>((resolve) => {
      releaseProject = resolve;
    });
    const view = await render(
      <SessionScreen
        sessionId="s1"
        sessionCache={cache}
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    expect(titleFontSize(view)).toBe(16);
    expect(view.getByTestId('app-bar-project')).toBeTruthy();
    await waitFor(() =>
      expect(view.getByTestId('app-bar-title')).toHaveTextContent('Cached Title'),
    );
    await waitFor(() =>
      expect(view.getByTestId('app-bar-project')).toHaveTextContent('Cached Project'),
    );
    expect(titleFontSize(view)).toBe(16);
    await act(async () => {
      releaseSession();
      releaseProject();
      await Promise.resolve();
    });
    view.unmount();
  });

  it('同会话同步 effect 重跑不清空已解析的项目名', async () => {
    FakeRelay.projectId = 'p1';
    FakeRelay.projectName = 'Demo Project';
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(view.getByTestId('app-bar-title')).toHaveTextContent('Demo'));
    await waitFor(() =>
      expect(view.getByTestId('app-bar-project')).toHaveTextContent('Demo Project'),
    );
    let releaseProject!: () => void;
    FakeRelay.projectGate = new Promise<void>((resolve) => {
      releaseProject = resolve;
    });
    view.rerender(
      <SessionScreen
        sessionId="s1"
        relayOptions={{ ...relayOptions }}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(true),
    );
    expect(view.getByTestId('app-bar-project')).toHaveTextContent('Demo Project');
    expect(titleFontSize(view)).toBe(16);
    await act(async () => {
      releaseProject();
      await Promise.resolve();
    });
    view.unmount();
  });
});

describe('[mobile-workspace/session-title-live-update] 会话页标题实时更新', () => {
  it('[mobile-workspace/session-title-live-update] 首条消息生成标题后立即更新且不重新拉取会话', async () => {
    FakeRelay.sessionTitle = '';
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(view.getByTestId('app-bar-title')).toHaveTextContent(/s1/));
    const sessionRequests = (): number =>
      relay().requests.filter((request) => request.method === 'get_session').length;
    const before = sessionRequests();

    await event({
      seq: 1,
      type: 'session.updated',
      payload: {
        session: { id: 's1', title: 'Generated Title', updatedAt: 20 },
      },
    });

    await waitFor(() =>
      expect(view.getByTestId('app-bar-title')).toHaveTextContent('Generated Title'),
    );
    expect(sessionRequests()).toBe(before);
    view.unmount();
  });

  it('[mobile-workspace/session-title-update-isolation] 其他会话、非法与更旧更新不改变标题', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(view.getByTestId('app-bar-title')).toHaveTextContent('Demo'));

    let releasePull!: () => void;
    FakeRelay.listGate = new Promise<void>((resolve) => {
      releasePull = resolve;
    });
    await event({
      seq: 1,
      type: 'session.updated',
      payload: { session: { id: 's1' } },
    });
    await event({
      seq: 2,
      type: 'session.updated',
      payload: { session: { id: 's2', title: 'Wrong Session', updatedAt: 20 } },
    });
    await event({
      seq: 3,
      type: 'session.updated',
      payload: { session: { id: 's1', title: 'Older Title', updatedAt: 0 } },
    });
    await waitFor(() => expect(FakeRelay.listCalls.length).toBeGreaterThan(0));
    await act(async () => {
      releasePull();
      await Promise.resolve();
      await Promise.resolve();
    });
    FakeRelay.listGate = null;
    expect(view.getByTestId('app-bar-title')).toHaveTextContent('Demo');

    await event({
      seq: 4,
      type: 'session.updated',
      payload: { session: { id: 's1', title: 'Newer Title', updatedAt: 30 } },
    });
    await waitFor(() =>
      expect(view.getByTestId('app-bar-title')).toHaveTextContent('Newer Title'),
    );
    view.unmount();
  });
});

describe('[mobile-remote-access/desktop-offline-session-hint] 电脑离线时底部不重复', () => {
  it('会话加载因电脑离线失败时只保留顶部横幅', async () => {
    FakeRelay.connectFailure = new Error('desktop offline');
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        appError="desktop offline"
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(view.getByTestId('app-error')).toBeTruthy());
    await waitFor(() =>
      expect(relay().requests.some((req) => req.method === 'get_session')).toBe(false),
    );
    expect(view.getByTestId('app-error')).toHaveTextContent(/电脑端未连接/);
    expect(view.queryByTestId('session-error')).toBeNull();
    FakeRelay.connectFailure = null;
  });
});


describe('[prompt-suggestions/mobile-accept] 轮次结束后的快捷输入建议', () => {
  it('显示建议条，点按只填入不发送', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));

    await event({
      seq: 1,
      type: 'session.prompt_suggestion',
      payload: { turnId: 't1', suggestion: '运行测试' },
    });
    const bar = view.getByTestId('prompt-suggestion');
    expect(bar).toBeTruthy();
    expect(view.getByText('运行测试')).toBeTruthy();

    await fireEvent.press(bar);
    expect(view.getByTestId('chat-input').props.value).toBe('运行测试');
    expect(view.queryByTestId('prompt-suggestion')).toBeNull();
    expect(relay().requests.some((req) => req.method === 'start_turn')).toBe(false);

    await fireEvent.changeText(view.getByTestId('chat-input'), '');
    expect(view.getByTestId('prompt-suggestion')).toBeTruthy();
  });

  it('输入时隐藏建议，清空后恢复', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
    await event({
      seq: 1,
      type: 'session.prompt_suggestion',
      payload: { turnId: 't1', suggestion: '查看 diff' },
    });
    expect(view.getByTestId('prompt-suggestion')).toBeTruthy();

    await fireEvent.changeText(view.getByTestId('chat-input'), '自');
    expect(view.queryByTestId('prompt-suggestion')).toBeNull();
    await fireEvent.changeText(view.getByTestId('chat-input'), '');
    expect(view.getByTestId('prompt-suggestion')).toBeTruthy();
  });

  it('有建议时发送按钮可用，点按直接发送建议', async () => {
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() => expect(view.getByTestId('session-status').props.children).toBe('completed'));
    await event({
      seq: 1,
      type: 'session.prompt_suggestion',
      payload: { turnId: 't1', suggestion: '运行测试' },
    });
    const send = view.getByTestId('send');
    expect(send.props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(send);
    await waitFor(() =>
      expect(
        relay().requests.some(
          (req) =>
            req.method === 'start_turn' &&
            (req.params as { input?: string }).input === '运行测试',
        ),
      ).toBe(true),
    );
  });
});

describe('[mobile-workspace/start-turn-workspace-unavailable] 工作目录不可用的发送提示', () => {
  it('提示工作目录不可用并恢复草稿', async () => {
    FakeRelay.commands = [];
    FakeRelay.commandState = 'ready';
    const path = '/Users/me/projects/demo-app';
    FakeRelay.startTurnError = workspaceUnavailableMessage('not_found', path);
    const view = await render(
      <SessionScreen
        sessionId="s1"
        relayOptions={relayOptions}
        createRelay={(options) => new FakeRelay(options) as unknown as MobileRelayClient}
      />,
    );
    await waitFor(() =>
      expect(view.getByTestId('session-status').props.children).toBe('completed'),
    );
    await fireEvent.changeText(view.getByTestId('chat-input'), '收录一下');
    await fireEvent.press(view.getByTestId('send'));

    await waitFor(() =>
      expect(view.getByTestId('chat-input').props.value).toBe('收录一下'),
    );
    expect(view.queryByText('收录一下')).toBeNull();
    const toast = view.getByTestId('session-toast');
    const escapedPath = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(toast).toHaveTextContent(new RegExp(`项目工作目录不可用：${escapedPath}`));
    expect(toast).toHaveTextContent(/恢复到原位置后重试/);
    expect(toast).not.toHaveTextContent(/codex app-server is not running/);
    FakeRelay.startTurnError = undefined;
  });
});
