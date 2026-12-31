import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import type { DaemonClient, DaemonCloudSession } from '@agentgo/client/daemon';
import {
  CommandListState,
  HostSleepPolicy,
  ProviderOauthStatus,
  ProviderUsageKind,
  ProviderUsageState,
  SwitchEffectiveAt,
  SwitchStrategy,
} from '@agentgo/proto/daemon';
import type { AgentCommandInfo, AgentInfo, BranchInfo, CustomProvider, EffortLevel, ModelAvailability, OfficialSubscription, ProviderUsage, ProviderUsageConfig, ImportableAgent } from '@agentgo/proto/daemon';
import type { Event, LiveEvent, Project, Session, ImportProject, ImportSessionSummary } from '@agentgo/client/daemon';
import {
  LoginStatus,
  type GetProviderPresetsReply,
} from '@agentgo/proto/server';
import type { DesktopSettings } from './lib/settings.js';
import type { CloudUi } from './lib/cloud-ui.js';

export class MemoryStorage {
  private readonly values = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.values.set(key, value);
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

export class EventQueue {
  private items: Event[] = [];
  private waiting: ((event: Event | undefined) => void)[] = [];
  private closed = false;

  push(event: Event): void {
    const waiter = this.waiting.shift();
    if (waiter !== undefined) waiter(event);
    else this.items.push(event);
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.waiting.splice(0)) waiter(undefined);
  }

  next(): Promise<Event | undefined> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve(item);
    if (this.closed) return Promise.resolve(undefined);
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  async *iterate(signal?: AbortSignal): AsyncGenerator<{ event: Event }> {
    while (signal?.aborted !== true) {
      const event = await this.next();
      if (event === undefined) return;
      yield { event };
    }
  }
}

export interface FakeTraySummary {
  running: number;
  pending: number;
}

/** Each active subscription receives the current summary and live pushes. */
export class TraySummaryQueue {
  private current: FakeTraySummary | null;
  private readonly listeners = new Set<(outcome: FakeTraySummary | 'closed') => void>();

  constructor(initial: FakeTraySummary | null) {
    this.current = initial;
  }

  push(summary: FakeTraySummary): void {
    this.current = summary;
    for (const listener of [...this.listeners]) listener(summary);
  }

  disconnect(): void {
    this.current = null;
    for (const listener of [...this.listeners]) listener('closed');
  }

  async *iterate(signal?: AbortSignal): AsyncGenerator<FakeTraySummary> {
    if (this.current !== null) yield this.current;
    while (signal?.aborted !== true) {
      const outcome = await new Promise<FakeTraySummary | 'closed' | 'aborted'>((resolve) => {
        const listener = (value: FakeTraySummary | 'closed'): void => {
          this.listeners.delete(listener);
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
        };
        const onAbort = (): void => {
          this.listeners.delete(listener);
          resolve('aborted');
        };
        this.listeners.add(listener);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted === true) onAbort();
      });
      if (outcome === 'closed' || outcome === 'aborted') return;
      yield outcome;
    }
  }
}

export class LiveEventQueue {
  private items: LiveEvent[] = [];
  private waiting: ((event: LiveEvent | undefined) => void)[] = [];
  private closed = false;

  push(event: LiveEvent): void {
    const waiter = this.waiting.shift();
    if (waiter !== undefined) waiter(event);
    else this.items.push(event);
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.waiting.splice(0)) waiter(undefined);
  }

  next(): Promise<LiveEvent | undefined> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve(item);
    if (this.closed) return Promise.resolve(undefined);
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  async *iterate(signal?: AbortSignal): AsyncGenerator<{ event: LiveEvent }> {
    while (signal?.aborted !== true) {
      const event = await this.next();
      if (event === undefined) return;
      yield { event };
    }
  }
}

export const fakeAgent = {
  id: 'fake-agent',
  name: 'Fake Agent',
  version: '1.0.0',
  inboundProtocol: 'fake',
  switchMode: 'in-session',
  toolCalling: true,
  vision: false,
  reasoning: false,
  modelSwitch: true,
  installed: true,
  latestVersion: '1.0.0',
  executablePath: '/usr/local/bin/fake-agent',
  loginStatus: 'unknown',
  updateAvailable: false,
  isDefault: false,
  modes: ['default', 'plan', 'auto', 'acceptEdits'],
} as unknown as AgentInfo;

export const fakeProject = {
  id: 'project-1',
  name: 'Demo',
  path: '/tmp/demo',
  currentBranch: 'main',
  sessionCount: 0,
  branchCount: 1,
  worktreeCount: 0,
  isGit: true,
  available: true,
  unavailableReason: '',
} as unknown as Project;

export const fakeSession = {
  id: 'session-1',
  agentId: 'fake-agent',
  status: 1,
  title: '',
  createdAt: 0n,
  updatedAt: 0n,
  lastUserMessageAt: 0n,
  desiredEffort: 2,
  desiredMode: 'default',
} as unknown as Session;

let seq = 0;

const fakeModels = [
  {
    model: { providerId: 'fake', modelId: 'one' },
    providerName: 'Fake',
    providerOfficial: true,
    state: 1,
    effectiveEffortLevels: [1, 2, 3],
    reasons: [],
  },
  {
    model: { providerId: 'fake', modelId: 'two' },
    providerName: 'Fake',
    providerOfficial: true,
    state: 1,
    effectiveEffortLevels: [1, 2, 3],
    reasons: [],
  },
] as unknown as ModelAvailability[];

export interface FakeDaemon {
  client: DaemonClient;
  queue: EventQueue;
  liveQueue: LiveEventQueue;
  pushTraySummary(summary: FakeTraySummary): void;
  disconnectTraySummary(): void;
  /** 与该 fake daemon 联动的 fake server，可用 createServer 注入给 App。 */
  server: FakeServer;
  /** 当前 cloud.getCloudSession() 返回的会话语义。 */
  cloudSession(): DaemonCloudSession;
  setCloudSession(session: Partial<DaemonCloudSession> | null): void;
  setMobileRelayState(
    state: Partial<{
      enabled: boolean;
      connected: boolean;
      authLost: boolean;
      lastError: string;
    }>,
  ): void;
  calls: {
    listProviders: ReturnType<typeof vi.fn>;
    listProviderUsages: ReturnType<typeof vi.fn>;
    listOfficialSubscriptions: ReturnType<typeof vi.fn>;
    listOfficialSubscriptionUsages: ReturnType<typeof vi.fn>;
    getProviderUsage: ReturnType<typeof vi.fn>;
    getProviderUsageConfig: ReturnType<typeof vi.fn>;
    setProviderUsageConfig: ReturnType<typeof vi.fn>;
    getUsageStats: ReturnType<typeof vi.fn>;
    getStorageSettings: ReturnType<typeof vi.fn>;
    updateStorageSettings: ReturnType<typeof vi.fn>;
    startTurn: ReturnType<typeof vi.fn>;
    steerTurn: ReturnType<typeof vi.fn>;
    interruptTurn: ReturnType<typeof vi.fn>;
    respondPermission: ReturnType<typeof vi.fn>;
    respondPlanApproval: ReturnType<typeof vi.fn>;
    setSessionModel: ReturnType<typeof vi.fn>;
    setSessionMode: ReturnType<typeof vi.fn>;
    setSessionTitle: ReturnType<typeof vi.fn>;
    setSessionAgent: ReturnType<typeof vi.fn>;
    upsertCustomProvider: ReturnType<typeof vi.fn>;
    deleteCustomProvider: ReturnType<typeof vi.fn>;
    startProviderOAuth: ReturnType<typeof vi.fn>;
    pollProviderOAuth: ReturnType<typeof vi.fn>;
    getDefaultModel: ReturnType<typeof vi.fn>;
    setDefaultModel: ReturnType<typeof vi.fn>;
    clearDefaultModel: ReturnType<typeof vi.fn>;
    setMobileRelay: ReturnType<typeof vi.fn>;
    setDefaultAgent: ReturnType<typeof vi.fn>;
    clearDefaultAgent: ReturnType<typeof vi.fn>;
    deleteProject: ReturnType<typeof vi.fn>;
    deleteSession: ReturnType<typeof vi.fn>;
    listSessionCommands: ReturnType<typeof vi.fn>;
    listImportAgents: ReturnType<typeof vi.fn>;
    listImportProjects: ReturnType<typeof vi.fn>;
    listImportSessions: ReturnType<typeof vi.fn>;
    importSession: ReturnType<typeof vi.fn>;
  };
}

const fakeCloudUser = { id: 'user-1', email: 'me@example.com', name: 'Me' };

export function loggedInCloudSession(
  overrides: {
    user?: { id: string; email: string; name: string };
    serverUrl?: string;
  } = {},
): DaemonCloudSession {
  return {
    loggedIn: true,
    user: overrides.user ?? fakeCloudUser,
    serverUrl: overrides.serverUrl ?? 'http://127.0.0.1:1',
    offline: false,
    hasServerUrlPreference: false,
    preferenceServerUrl: '',
  };
}

const defaultCloudSession: DaemonCloudSession = {
  loggedIn: false,
  serverUrl: 'http://127.0.0.1:1',
  offline: false,
  hasServerUrlPreference: false,
  preferenceServerUrl: '',
};

function summarizeSessions(sessions: readonly Session[]): FakeTraySummary {
  let running = 0;
  let pending = 0;
  for (const session of sessions) {
    if (Number(session.status) === 2) running += 1;
    else if (Number(session.status) === 3) pending += 1;
  }
  return { running, pending };
}

export function createFakeDaemon(options: {
  providers?: CustomProvider[];
  models?: ModelAvailability[];
  providerDefaults?: Array<{ providerId: string; modelId: string; defaultEffort?: EffortLevel }>;
  modelsByAgent?: Record<string, ModelAvailability[]>;
  projects?: Project[];
  branchesByProject?: Record<string, BranchInfo[]>;
  addProjectIsGit?: boolean;
  agents?: AgentInfo[];
  session?: Session;
  sessions?: Session[];
  commands?: AgentCommandInfo[];
  commandState?: CommandListState;
  commandCode?: string;
  commandDetail?: string;
  usageStats?: unknown;
  usageRetentionMonths?: number;
  sessionRetentionMonths?: number;
  officialSubscriptions?: OfficialSubscription[];
  providerUsages?: ProviderUsage[];
  officialUsages?: ProviderUsage[];
  usageConfig?: ProviderUsageConfig;
  /** 已配置的默认模型；默认未配置。 */
  defaultModel?: {
    model: { providerId: string; modelId: string };
    effort: number;
  } | null;
  /** 初始云会话；默认未登录。 */
  cloudSession?: Partial<DaemonCloudSession> | null;
  /** 复用外部 fake server，使 createServer 注入与 daemon.cloud 看到同一组调用。 */
  server?: FakeServer;
  importAgents?: ImportableAgent[];
  importProjects?: ImportProject[];
  importSessions?: ImportSessionSummary[];
  importedSession?: Session;
} = {}): FakeDaemon {
  const queue = new EventQueue();
  const liveQueue = new LiveEventQueue();
  const fakeServer = options.server ?? createFakeServer();
  let cloudSessionState: DaemonCloudSession =
    options.cloudSession === null
      ? { ...defaultCloudSession }
      : { ...defaultCloudSession, ...(options.cloudSession ?? {}) };
  let relayState = {
    enabled: false,
    connected: false,
    authLost: false,
    lastError: '',
  };
  let defaultModelState = options.defaultModel ?? null;
  let usageRetentionMonthsState = options.usageRetentionMonths ?? 0;
  let sessionRetentionMonthsState = options.sessionRetentionMonths ?? 0;
  const uploads = new Map<
    string,
    { name: string; mimeType: string; size: number; sha256: string }
  >();
  let uploadSeq = 0;
  let attachmentSeq = 0;
  const sessions: Session[] = [...(options.sessions ?? [])];
  const traySummaryQueue = new TraySummaryQueue(summarizeSessions(sessions));
  const activeSession: Session = options.session ?? fakeSession;
  const providers = options.providers ?? [];
  const models = options.models ?? fakeModels;
  const projects = [...(options.projects ?? [fakeProject])];
  const agentList: AgentInfo[] = (options.agents ?? [fakeAgent]).map(
    (agent) => ({ ...agent }) as AgentInfo,
  );
  const unsupportedUsage = (
    id: string,
    kind: number = ProviderUsageKind.ADDED_PROVIDER,
  ): ProviderUsage =>
    ({
      ref: { kind, id },
      state: ProviderUsageState.UNSUPPORTED,
      reason: '',
      planName: '',
      amounts: [],
      windows: [],
      fetchedAt: 0n,
      stale: false,
      staleReason: '',
    }) as unknown as ProviderUsage;
  let usageConfig: ProviderUsageConfig =
    options.usageConfig ??
    ({
      enabled: true,
      adapter: '',
      baseUrl: '',
      variant: '',
      organizationId: '',
      projectId: '',
      hasExtraCredentials: false,
      detectedAdapter: 'deepseek-balance',
      adapters: [
        { id: 'deepseek-balance', label: 'DeepSeek 余额' },
        { id: 'opencode-go', label: 'OpenCode Go 额度' },
        { id: 'volcengine-plan', label: '火山方舟套餐额度' },
      ],
      template: '',
      customRecipeJson: '',
      templates: [],
    } as unknown as ProviderUsageConfig);
  const calls = {
    listImportAgents: vi.fn(async () => ({ agents: options.importAgents ?? [] })),
    listImportProjects: vi.fn(async (request?: { cursor?: string }) => {
      const all = options.importProjects ?? [];
      const start = request?.cursor === undefined ? 0 : Number(request.cursor) || 0;
      const page = all.slice(start, start + 2);
      const end = start + page.length;
      return {
        projects: page,
        hasMore: end < all.length,
        nextCursor: end < all.length ? String(end) : '',
      };
    }),
    listImportSessions: vi.fn(async (request?: { cursor?: string }) => {
      const all = options.importSessions ?? [];
      const start = request?.cursor === undefined ? 0 : Number(request.cursor) || 0;
      const page = all.slice(start, start + 2);
      const end = start + page.length;
      return {
        sessions: page,
        hasMore: end < all.length,
        nextCursor: end < all.length ? String(end) : '',
      };
    }),
    importSession: vi.fn(async () => ({
      session: options.importedSession ?? activeSession,
      created: true,
      projectId: options.importedSession?.projectId ?? '',
    })),
    listProviders: vi.fn(async () => ({ providers })),
    listProviderUsages: vi.fn(async () => ({
      entries: options.providerUsages ?? providers.map((provider) => unsupportedUsage(provider.providerId)),
    })),
    listOfficialSubscriptions: vi.fn(async () => ({
      subscriptions: options.officialSubscriptions ?? [],
    })),
    listOfficialSubscriptionUsages: vi.fn(async () => ({
      entries: options.officialUsages ?? [],
    })),
    getProviderUsage: vi.fn(
      async (request: {
        target?: { kind?: number; id?: string };
        refresh?: boolean;
      }) => {
        const id = request.target?.id ?? '';
        const official = request.target?.kind === ProviderUsageKind.OFFICIAL_SUBSCRIPTION;
        const pool = official ? options.officialUsages : options.providerUsages;
        const found = pool?.find((entry) => entry.ref?.id === id);
        return {
          usage:
            found ??
            unsupportedUsage(
              id,
              request.target?.kind ?? ProviderUsageKind.ADDED_PROVIDER,
            ),
        };
      },
    ),
    getProviderUsageConfig: vi.fn(async () => ({ config: usageConfig })),
    setProviderUsageConfig: vi.fn(
      async (request: {
        providerId: string;
        enabled: boolean;
        adapter: string;
        baseUrl: string;
        variant: string;
        organizationId: string;
        projectId: string;
        accessKeyId: string;
        secretAccessKey: string;
        clearExtraCredentials: boolean;
        template?: string;
        customRecipeJson?: string;
      }) => {
        usageConfig = {
          ...usageConfig,
          enabled: request.enabled,
          adapter: request.adapter,
          baseUrl: request.baseUrl,
          variant: request.variant,
          organizationId: request.organizationId,
          projectId: request.projectId,
          template: request.template ?? '',
          customRecipeJson: request.customRecipeJson ?? '',
          hasExtraCredentials:
            request.clearExtraCredentials
              ? false
              : request.accessKeyId.length > 0 && request.secretAccessKey.length > 0
                ? true
                : usageConfig.hasExtraCredentials,
        };
        return { config: usageConfig };
      },
    ),
    getUsageStats: vi.fn(
      async () =>
        options.usageStats ?? {
          buckets: [],
          totals: {
            inputCachedTokens: 0n,
            inputUncachedTokens: 0n,
            outputTokens: 0n,
            turnCount: 0n,
            modelRequestCount: 0n,
            turnsWithUsage: 0n,
          },
          agents: [],
          providers: [],
          models: [],
        },
    ),
    getStorageSettings: vi.fn(async () => ({
      settings: {
        usageRetentionMonths: usageRetentionMonthsState,
        sessionRetentionMonths: sessionRetentionMonthsState,
      },
    })),
    updateStorageSettings: vi.fn(
      async (request: {
        usageRetentionMonths?: number;
        sessionRetentionMonths?: number;
      }) => {
        if (
          request.usageRetentionMonths === undefined &&
          request.sessionRetentionMonths === undefined
        ) {
          throw new Error('at least one retention setting is required');
        }
        if (request.usageRetentionMonths !== undefined) {
          usageRetentionMonthsState = request.usageRetentionMonths;
        }
        if (request.sessionRetentionMonths !== undefined) {
          sessionRetentionMonthsState = request.sessionRetentionMonths;
        }
        return {
          settings: {
            usageRetentionMonths: usageRetentionMonthsState,
            sessionRetentionMonths: sessionRetentionMonthsState,
          },
        };
      },
    ),
    startTurn: vi.fn(async () => ({ turn: {} })),
    steerTurn: vi.fn(async (request: { sessionId: string; turnId?: string }) => ({
      turnId: request.turnId ?? 'turn-1',
      messageId: 'message-1',
    })),
    interruptTurn: vi.fn(async () => ({})),
    respondPermission: vi.fn(async () => ({})),
    respondPlanApproval: vi.fn(async () => ({ accepted: true, turnId: '', error: '' })),
    setSessionModel: vi.fn(
      async (request: {
        sessionId?: string;
        model?: { providerId: string; modelId: string };
        effort?: number;
        autoFallback?: boolean;
      }) => {
        if (request.model !== undefined) {
          queue.push(
            daemonEvent('session.model.changed', {
              model: request.model,
              ...(activeSession.desiredModel === undefined
                ? {}
                : { previousModel: activeSession.desiredModel }),
              reason: request.autoFallback === true ? 'auto_fallback' : 'user',
            }),
          );
        }
        return {
          effortAdjusted: false,
          effectiveAt: SwitchEffectiveAt.CURRENT_TURN,
          strategy: SwitchStrategy.LIVE,
          turnId: 'turn-1',
        };
      },
    ),
    setSessionMode: vi.fn(async () => ({
      effectiveAt: SwitchEffectiveAt.CURRENT_TURN,
      strategy: SwitchStrategy.LIVE,
      turnId: 'turn-1',
    })),
    setSessionTitle: vi.fn(async (request: { sessionId: string; title: string }) => {
      const index = sessions.findIndex((session) => session.id === request.sessionId);
      const target = index < 0 ? undefined : sessions[index];
      if (target === undefined) throw new Error(`session not found: ${request.sessionId}`);
      const updated = { ...target, title: request.title };
      sessions[index] = updated;
      return { session: updated };
    }),
    setSessionAgent: vi.fn(
      async (request: {
        sessionId: string;
        agentId: string;
        model?: { providerId: string; modelId: string };
        effort?: number;
      }) => {
        if (request.model !== undefined) {
          queue.push(
            daemonEvent('session.model.changed', {
              model: request.model,
              ...(activeSession.desiredModel === undefined
                ? {}
                : { previousModel: activeSession.desiredModel }),
              reason: 'agent_switch',
            }),
          );
        }
        return {
          session: {
            ...activeSession,
            agentId: request.agentId,
            ...(request.model === undefined ? {} : { desiredModel: request.model }),
            ...(request.effort === undefined ? {} : { desiredEffort: request.effort }),
          },
        };
      },
    ),
    upsertCustomProvider: vi.fn(
      async (request: {
        providerId?: string;
        name: string;
        credentialRef?: string;
        endpoints: CustomProvider['endpoints'];
        models: CustomProvider['models'];
        presetId?: string;
        regionId?: string;
        category?: string;
      }) => {
        const index =
          request.providerId === undefined
            ? -1
            : providers.findIndex((item) => item.providerId === request.providerId);
        const provider = {
          providerId: request.providerId ?? `custom-${providers.length + 1}`,
          name: request.name,
          keyRef: request.credentialRef ?? 'key-ref-1',
          endpoints: request.endpoints,
          models: request.models,
          presetId: request.presetId ?? '',
          regionId: request.regionId ?? '',
          category: request.category ?? '',
        } as unknown as CustomProvider;
        if (index >= 0) providers[index] = provider;
        else providers.push(provider);
        return { provider };
      },
    ),
    deleteCustomProvider: vi.fn(async (request: { providerId: string }) => {
      const index = providers.findIndex((item) => item.providerId === request.providerId);
      if (index >= 0) providers.splice(index, 1);
      return {};
    }),
    startProviderOAuth: vi.fn(async (request: { presetId: string }) => ({
      loginId: `oauth-login-${request.presetId}`,
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://github.com/login/device',
      expiresAt: BigInt(Date.now() + 900_000),
      intervalSeconds: 5,
    })),
    pollProviderOAuth: vi.fn(async () => ({
      status: ProviderOauthStatus.AUTHORIZED,
      credentialRef: 'oauth-credential-1',
      intervalSeconds: 0,
    })),
    getDefaultModel: vi.fn(async () =>
      defaultModelState === null
        ? { configured: false }
        : {
            configured: true,
            model: { ...defaultModelState.model },
            effort: defaultModelState.effort,
          },
    ),
    setDefaultModel: vi.fn(
      async (request: {
        model?: { providerId?: string; modelId?: string };
        effort?: number;
      }) => {
        if (
          request.model?.providerId !== undefined &&
          request.model.modelId !== undefined
        ) {
          defaultModelState = {
            model: {
              providerId: request.model.providerId,
              modelId: request.model.modelId,
            },
            effort: request.effort ?? 0,
          };
        }
        return {};
      },
    ),
    clearDefaultModel: vi.fn(async () => {
      defaultModelState = null;
      return {};
    }),
    setMobileRelay: vi.fn(async (request: { enabled?: boolean }) => {
      relayState = {
        ...relayState,
        enabled: request.enabled === true,
        connected: request.enabled === true,
        authLost: false,
        lastError: '',
      };
      return { enabled: request.enabled === true };
    }),
    setDefaultAgent: vi.fn(async (request: { agentId: string }) => {
      for (const agent of agentList) {
        agent.isDefault = agent.id === request.agentId;
      }
      return {};
    }),
    clearDefaultAgent: vi.fn(async () => {
      for (const agent of agentList) agent.isDefault = false;
      return {};
    }),
    deleteProject: vi.fn(
      async (request: {
        projectId: string;
        deleteDirectory: boolean;
        deleteResources: boolean;
      }) => {
        const index = projects.findIndex((project) => project.id === request.projectId);
        if (index >= 0) projects.splice(index, 1);
        const affected = sessions.filter(
          (session) => session.projectId === request.projectId,
        );
        if (request.deleteResources) {
          for (let i = sessions.length - 1; i >= 0; i -= 1) {
            if (sessions[i]?.projectId === request.projectId) sessions.splice(i, 1);
          }
        } else {
          for (const session of affected) session.projectId = '';
        }
        return {
          projectId: request.projectId,
          unlinkedSessionCount: request.deleteResources ? 0 : affected.length,
          deletedSessionCount: request.deleteResources ? affected.length : 0,
          localDirectoryRemoved: request.deleteDirectory,
          worktreesRemoved: request.deleteResources,
          warnings: [],
        };
      },
    ),
    deleteSession: vi.fn(async (request: { sessionId: string }) => {
      const index = sessions.findIndex((session) => session.id === request.sessionId);
      if (index < 0) throw new Error(`session not found: ${request.sessionId}`);
      sessions.splice(index, 1);
      return { sessionId: request.sessionId, warnings: [] };
    }),
    listSessionCommands: vi.fn(async () => ({
      commands: options.commands ?? [],
      state:
        options.commandState ??
        (options.commands === undefined
          ? CommandListState.UNSUPPORTED
          : CommandListState.READY),
      code: options.commandCode ?? '',
      detail: options.commandDetail ?? '',
    })),
  };
  let pairingKey = `${'A'.repeat(43)}=`;
  const client = {
    listAgents: vi.fn(async () => ({ agents: agentList })),
    listSessions: vi.fn(async () => ({ sessions })),
    listModels: vi.fn(async (request?: { agentId?: string }) => ({
      models:
        options.modelsByAgent?.[request?.agentId ?? ''] ?? models,
      providerDefaults: options.providerDefaults ?? [],
    })),
    getMobileRelayInfo: vi.fn(async () => ({
      computerId: 1n,
      pairingKey,
      enabled: relayState.enabled,
      connected: relayState.connected,
      authLost: relayState.authLost,
      lastError: relayState.lastError,
    })),
    getPowerStatus: vi.fn(async () => ({
      platform: 'darwin',
      policy: HostSleepPolicy.NEVER,
      idleSleepSeconds: 0,
      inhibited: false,
      onBattery: false,
      portable: false,
    })),
    resetMobilePairingKey: vi.fn(async () => {
      pairingKey = `${'B'.repeat(43)}=`;
      return {
        computerId: 1n,
        pairingKey,
        allRevoked: true,
        revokedDevices: 1,
        revocationError: '',
      };
    }),
    listProjects: vi.fn(async () => ({ projects })),
    recordProjectSelection: vi.fn(async () => ({ lastSelectedAt: 9_000_000_000_000n })),
    getProject: vi.fn(async (request: { projectId: string }) => ({
      project: projects.find((project) => project.id === request.projectId) ?? projects[0],
    })),
    addProject: vi.fn(async (request: { path: string }) => {
      const project = {
        id: `project-${projects.length + 1}`,
        name: request.path.split('/').pop() ?? request.path,
        path: request.path,
        currentBranch: 'main',
        sessionCount: 0,
        branchCount: 1,
        worktreeCount: 0,
        isGit: options.addProjectIsGit ?? true,
        available: true,
        unavailableReason: '',
      } as unknown as Project;
      projects.push(project);
      return { project };
    }),
    listBranches: vi.fn(async (request?: { projectId?: string }) => {
      const project = projects.find((item) => item.id === request?.projectId);
      if (project !== undefined && project.isGit === false) return { branches: [] };
      return {
        branches: options.branchesByProject?.[request?.projectId ?? ''] ?? [
          { name: 'main', current: true },
        ],
      };
    }),
    listWorktrees: vi.fn(async () => ({ worktrees: [] })),
    listProjectSessions: vi.fn(async (request?: { projectId?: string }) => ({
      sessions: sessions.filter((session) => session.projectId === request?.projectId),
    })),
    createProjectSession: vi.fn(async (request: { projectId: string }) => ({
      session: { ...activeSession, projectId: request.projectId },
    })),
    detectAgents: vi.fn(async () => ({ agents: agentList })),
    installAgent: vi.fn(async () => ({ agent: fakeAgent })),
    upgradeAgent: vi.fn(async () => ({ agent: fakeAgent })),
    createSession: vi.fn(async () => {
      sessions.push(activeSession);
      return { session: activeSession };
    }),
    getSession: vi.fn(async () => ({ session: activeSession })),
    getSessionChanges: vi.fn(async () => ({ changes: [], error: '' })),
    listSessionFiles: vi.fn(async () => ({ files: [], error: '' })),
    readSessionFile: vi.fn(async (request: { sessionId: string; path: string }) => ({
      path: request.path,
      content: '',
      size: BigInt(0),
      binary: false,
      truncated: false,
      error: '',
    })),
    readSessionFileImage: vi.fn(async (request: { sessionId: string; path: string }) => ({
      path: request.path,
      data: new Uint8Array(),
      mimeType: '',
      size: BigInt(0),
      error: '',
    })),
    sessionMediaUrl: ({
      sessionId,
      path,
      version,
    }: {
      sessionId: string;
      path: string;
      version?: string;
    }) => {
      const params = new URLSearchParams({ sessionId, path });
      if (version !== undefined && version.length > 0) params.set('v', version);
      return `http://127.0.0.1:1/session-media?${params.toString()}`;
    },
    watchSessionSummary: (_request: unknown, options?: { signal?: AbortSignal }) =>
      traySummaryQueue.iterate(options?.signal),
    subscribeEvents: (_request: unknown, options?: { signal?: AbortSignal }) =>
      queue.iterate(options?.signal),
    subscribeLive: (_request: unknown, options?: { signal?: AbortSignal }) =>
      liveQueue.iterate(options?.signal),
    listSessionEvents: vi.fn(async () => ({ events: [], lastSeq: 0n })),
    beginAttachment: vi.fn(
      async (request: {
        name: string;
        mimeType: string;
        size: bigint;
        sha256: string;
      }) => {
        const uploadId = `upload-${(uploadSeq += 1)}`;
        uploads.set(uploadId, {
          name: request.name,
          mimeType: request.mimeType,
          size: Number(request.size),
          sha256: request.sha256,
        });
        return { uploadId };
      },
    ),
    appendAttachment: vi.fn(
      async (request: { offset: bigint; data: Uint8Array }) => ({
        accepted: request.offset + BigInt(request.data.byteLength),
      }),
    ),
    commitAttachment: vi.fn(async (request: { uploadId: string }) => {
      const meta = uploads.get(request.uploadId);
      attachmentSeq += 1;
      return {
        attachment: {
          id: `attachment-${attachmentSeq}`,
          name: meta?.name ?? 'image.png',
          mimeType: meta?.mimeType ?? 'image/png',
          size: BigInt(meta?.size ?? 0),
          sha256: meta?.sha256 ?? '0'.repeat(64),
        },
      };
    }),
    abortAttachment: vi.fn(async () => ({})),
    readAttachment: async function* (): AsyncGenerator<{
      data: Uint8Array;
      eof: boolean;
      totalSize: bigint;
    }> {
      yield { data: new Uint8Array(), eof: true, totalSize: 0n };
    },
    cloud: {
      getCloudSession: vi.fn(async () => cloudSessionState),
      startLogin: vi.fn((request: Parameters<CloudUi['auth']['login']>[0]) =>
        fakeServer.server.auth.login(request),
      ),
      pollLogin: vi.fn(async (request: Parameters<CloudUi['auth']['pollLogin']>[0]) => {
        const reply = (await fakeServer.server.auth.pollLogin(request)) as {
          status: LoginStatus;
          user?: { id: string; email: string; name: string };
          intervalSeconds: number;
        };
        if (reply.status === LoginStatus.AUTHORIZED && reply.user !== undefined) {
          cloudSessionState = {
            ...cloudSessionState,
            loggedIn: true,
            user: {
              id: reply.user.id,
              email: reply.user.email,
              name: reply.user.name,
            },
          };
        }
        return {
          status: reply.status,
          intervalSeconds: reply.intervalSeconds,
        };
      }),
      logout: vi.fn(async () => {
        cloudSessionState = { ...defaultCloudSession };
        relayState = { enabled: false, connected: false, authLost: false, lastError: '' };
        return {};
      }),
      setServerConfig: vi.fn(
        async (serverUrl: string, options?: { savePreference?: boolean }) => {
          const savePreference = options?.savePreference === true;
          const hasServerUrlPreference = savePreference
            ? true
            : cloudSessionState.hasServerUrlPreference;
          const preferenceServerUrl = savePreference
            ? serverUrl
            : cloudSessionState.preferenceServerUrl;
          if (serverUrl !== cloudSessionState.serverUrl) {
            cloudSessionState = {
              ...defaultCloudSession,
              serverUrl,
              hasServerUrlPreference,
              preferenceServerUrl,
            };
            relayState = { enabled: false, connected: false, authLost: false, lastError: '' };
          } else {
            cloudSessionState = {
              ...cloudSessionState,
              serverUrl,
              hasServerUrlPreference,
              preferenceServerUrl,
            };
          }
          return { serverUrl, online: true, latency: 1 };
        },
      ),
      checkServerHealth: vi.fn(async () => ({ online: true, latency: 1 })),
      mobile: fakeServer.server.mobile,
      llm: fakeServer.server.llm,
    },
    ...calls,
  };
  return {
    client: client as unknown as DaemonClient,
    queue,
    liveQueue,
    pushTraySummary: (summary: FakeTraySummary) => traySummaryQueue.push(summary),
    disconnectTraySummary: () => traySummaryQueue.disconnect(),
    server: fakeServer,
    cloudSession: () => cloudSessionState,
    setCloudSession: (session) => {
      cloudSessionState =
        session === null
          ? { ...defaultCloudSession }
          : { ...cloudSessionState, ...session };
    },
    setMobileRelayState: (state) => {
      relayState = { ...relayState, ...state };
    },
    calls,
  };
}

export async function createSessionViaNewChat(): Promise<void> {
  const newSession = await screen.findByTestId('new-session');
  await waitFor(() => {
    if ((newSession as HTMLButtonElement).disabled) throw new Error('new session disabled');
  });
  fireEvent.click(newSession);
  const dialog = await screen.findByTestId('project-session-dialog');
  fireEvent.click(within(dialog).getByTestId('project-sync-worktree'));
  fireEvent.click(within(dialog).getByTestId('create-project-session'));
}

export function daemonEvent(type: string, payload: Record<string, unknown> = {}): Event {
  seq += 1;
  return {
    seq: BigInt(seq),
    sessionId: 'session-1',
    turnId: 'turn-1',
    type,
    payloadJson: JSON.stringify(payload),
  } as unknown as Event;
}

export function daemonLiveEvent(type: string, payload: Record<string, unknown> = {}): LiveEvent {
  return {
    sessionId: 'session-1',
    turnId: 'turn-1',
    type,
    payloadJson: JSON.stringify(payload),
    createdAt: BigInt(Date.now()),
  } as unknown as LiveEvent;
}

export function desktopSettings(
  overrides: Partial<DesktopSettings> = {},
): DesktopSettings {
  return {
    theme: 'light',
    language: 'zh-CN',
    sidebarWidth: null,
    showToolCallBlocks: true,
    keepAwake: false,
    ...overrides,
  };
}

export const fakeProvider = {
  providerId: 'custom-1',
  name: 'Custom Provider',
  keyRef: 'vault:custom-1',
  presetId: '',
  regionId: '',
  category: '',
  endpoints: [{ protocol: 1, baseUrl: 'https://api.example.com', authStyle: '', keyRef: '' }],
  models: [
    {
      modelId: 'model-1',
      upstreamModelId: 'model-1',
      bindings: [{ protocol: 1, upstreamModelId: 'model-1' }],
      capabilities: {
        toolCalling: true,
        vision: false,
        reasoning: false,
        contextWindow: 128000n,
        effortLevels: [1, 2, 3],
      },
    },
  ],
} as unknown as CustomProvider;

export const fakePresetCatalog = {
  version: 'test-catalog-v1',
  presets: [
    {
      presetId: 'test-vendor',
      name: 'Test Vendor',
      category: 'official',
      familyId: '',
      familyName: '',
      variantLabel: '',
      websiteUrl: 'https://test.example.com',
      apiKeyUrl: '',
      keywords: ['test', '测试'],
      regions: [
        {
          regionId: 'cn',
          name: '中国大陆',
          endpoints: [
            {
              protocol: 'anthropic_messages',
              baseUrl: 'https://cn.example.com/anthropic',
              authStyle: '',
            },
            {
              protocol: 'openai_chat',
              baseUrl: 'https://cn.example.com/v1',
              authStyle: '',
            },
          ],
        },
        {
          regionId: 'global',
          name: '国际',
          endpoints: [
            {
              protocol: 'anthropic_messages',
              baseUrl: 'https://global.example.com/anthropic',
              authStyle: '',
            },
            {
              protocol: 'openai_chat',
              baseUrl: 'https://global.example.com/v1',
              authStyle: '',
            },
          ],
        },
      ],
      models: [
        {
          modelId: 'test-model',
          upstreamModelId: 'test-model',
          capabilities: {
            toolCalling: true,
            vision: false,
            reasoning: false,
            contextWindow: 128000n,
            effortLevels: ['low', 'medium', 'high'],
          },
          bindings: [
            { protocol: 'anthropic_messages', upstreamModelId: 'test-model' },
            { protocol: 'openai_chat', upstreamModelId: 'test-model' },
          ],
        },
      ],
    },
  ],
} as unknown as GetProviderPresetsReply;

export interface FakeServer {
  server: CloudUi;
  calls: {
    getUser: ReturnType<typeof vi.fn>;
    login: ReturnType<typeof vi.fn>;
    pollLogin: ReturnType<typeof vi.fn>;
    createLoginCredential: ReturnType<typeof vi.fn>;
    revokeLoginCredential: ReturnType<typeof vi.fn>;
    revokePairing: ReturnType<typeof vi.fn>;
    listPairedDevices: ReturnType<typeof vi.fn>;
    getProviderPresets: ReturnType<typeof vi.fn>;
  };
}

export function createFakeServer(): FakeServer {
  const calls = {
    getUser: vi.fn(async () => ({
      user: { id: 'user-1', email: 'me@example.com', name: 'Me' },
    })),
    login: vi.fn(async () => ({
      loginSessionId: 'login-session-1',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://github.com/login/device',
      expiresAt: BigInt(Date.now() + 900_000),
      intervalSeconds: 5,
    })),
    pollLogin: vi.fn(async () => ({
      status: LoginStatus.AUTHORIZED,
      token: 'token-1',
      user: { id: 'user-1', email: 'me@example.com', name: 'Me' },
      intervalSeconds: 0,
    })),
    createLoginCredential: vi.fn(async () => ({
      credential: 'credential-1',
      expiresAt: BigInt(Date.now() + 300_000),
    })),
    revokeLoginCredential: vi.fn(async () => ({})),
    revokePairing: vi.fn(async () => ({})),
    listPairedDevices: vi.fn(async () => ({
      hasPermanentCredential: false,
      devices: [
        {
          id: 'pair-1',
          computerId: 1n,
          deviceId: 'phone-1',
          deviceName: 'Pixel',
          pairedAt: 1n,
        },
      ],
    })),
    getProviderPresets: vi.fn(async () => fakePresetCatalog),
  };
  const server = {
    auth: {
      getUser: calls.getUser,
      login: calls.login,
      pollLogin: calls.pollLogin,
      logout: vi.fn(async () => ({})),
    },
    mobile: {
      createLoginCredential: calls.createLoginCredential,
      revokeLoginCredential: calls.revokeLoginCredential,
      revokePairing: calls.revokePairing,
      listPairedDevices: calls.listPairedDevices,
    },
    llm: {
      getProviderPresets: calls.getProviderPresets,
    },
  };
  return { server: server as unknown as CloudUi, calls };
}
