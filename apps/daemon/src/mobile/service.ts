import { createHash, randomUUID } from 'node:crypto';
import { Code, ConnectError } from '@connectrpc/connect';
import { homedir, hostname } from 'node:os';
import { generateSecretKey } from '@agentgo/crypto';
import type { EventEnvelope, LiveEventEnvelope } from '@agentgo/core/events';
import type { UsageGranularity } from '@agentgo/core/usage-stats';
import { joinServerPath, toWebSocketUrl } from '@agentgo/core/server-url';
import {
  RelayChannel,
  RelaySender,
  decodeFrame,
  decodeMobileRequest,
  decodeRelayPayload,
  encodeMobilePush,
  encodeMobileResponse,
  openRelayPayload,
  sealRelayPayload,
} from '@agentgo/client/relay';
import {
  SUBSCRIPTION_SWEEP_INTERVAL_MS,
  SUBSCRIPTION_TTL_MS,
  WORKSPACE_TRANSFER_PROGRESS_EVENT,
  isLocalServiceUrl,
  type MobileAgent,
  type MobileEvent,
  type MobileFrameRoute,
  type MobileLiveEvent,
  type MobileMethod,
  type MobileModelAvailability,
  type MobileProject,
  type MobileProviderUsage,
  type MobilePush,
  type MobileRequest,
  type MobileResponse,
  type MobileSession,
  type MobileSessionChange,
} from '@agentgo/core/mobile';
import type { DaemonDatabase } from '../store/index.js';
import { SettingsRepository } from '../store/index.js';
import type { SessionManager } from '../sessions/index.js';
import type { StorageSettingsService } from '../storage/index.js';
import {
  buildChangesMetadata,
  inspectChangeDiff,
  inspectDirectory,
  readChangeDiffContent,
  readWorkspaceFile,
  resolveWorkspaceFileForTransfer,
} from '../sessions/inspect.js';
import { browseDirectories } from './browse.js';
import {
  projectMobileLinePayload,
  projectMobileLivePayload,
  projectMobileLiveSnapshot,
} from './projection.js';
import { openExternalUrl as openUrlWithSystem } from './open-external.js';
import { daemonRelayCodec } from './payload-codec.js';
import { WorkspaceSummaryService } from './workspace-summary.js';
import {
  WorkspaceTransferService,
  type WorkspaceUploadProgress,
  type WorkspaceUploadProgressListener,
} from './workspace-transfer.js';
import type { OfficialSubscriptionService } from '../agents/subscriptions/service.js';
import type { ProviderUsageService, ProviderUsageSnapshot } from '../providers/usage/service.js';
import { DaemonError } from '../errors.js';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { ServerErrorCode } from '@agentgo/proto/server';
import { serverError } from '@agentgo/client/errors';
import { relayError } from './errors.js';
import { ATTACHMENT_CHUNK_BYTES } from '../attachments/index.js';
import {
  abortAttachment,
  agentViewForDescriptor,
  appendAttachment,
  assertUploadForSession,
  beginAttachment,
  commitAttachment,
  createProjectSession,
  getProjectSessionPreferences,
  setProjectSessionDefault,
  sessionViewWithGitInfo,
  sessionViewsWithGitInfo,
  setSessionMode,
  setSessionModel,
  startTurn,
  steerTurn,
  type CommandDeps,
  type SessionView,
} from '../commands/index.js';
import type { ProjectService, ProjectView } from '../projects/index.js';
import type { AgentManager, AgentView } from '../agents/index.js';
import type { AgentDescriptor, EffortLevel } from '@agentgo/provider';
import type { SessionPreferenceField, SessionPreferenceValues } from '@agentgo/core/session-preferences';
import type { NativeImportService } from '../imports/service.js';
import type { CloudSessionStore } from '../cloud/session.js';
import { ServerConfigStore } from '../cloud/server-config.js';

/**
 * 单次移动端事件响应页的 payload 字节预算。长 transcript 的 tool_result 单条
 * 可达数 MB，按条数取页会生成 10MB+ 帧，阻塞/断开中继连接。单条超出预算时
 * 仍返回这一条，保证游标可以前进。
 */
const MOBILE_EVENT_PAGE_MAX_BYTES = 2 * 1024 * 1024;

export interface WorkspaceFileUploader {
  uploadFile(
    filePath: string,
    sha256: string,
    size: number,
    onProgress?: WorkspaceUploadProgressListener,
  ): Promise<{ uploaded?: boolean } | void>;
}

/**
 * 二进制变更没有文本 diff；预览时中转当前工作区文件内容。
 * 已删除或不可读的文件返回可诊断错误。
 */
type WorkspaceTransferFailure = {
  sha256: '';
  size: number;
  binary: boolean;
  uploaded: false;
  error: string;
};

function transferFailure(
  error: string,
  size = 0,
  binary = false,
): WorkspaceTransferFailure {
  return { sha256: '', size, binary, uploaded: false, error };
}

export async function stageBinaryWorkspaceChange(
  workspace: string,
  path: string,
  maxBytes: number,
  uploadFile: WorkspaceFileUploader['uploadFile'],
  onProgress?: WorkspaceUploadProgressListener,
): Promise<{
  sha256: string;
  size: number;
  binary: boolean;
  uploaded: boolean;
  error: string;
}> {
  const resolved = await resolveWorkspaceFileForTransfer(workspace, path, maxBytes);
  if (resolved.error.length > 0) {
    return transferFailure(resolved.error, resolved.size, resolved.binary);
  }
  const result =
    onProgress === undefined
      ? await uploadFile(resolved.filePath, resolved.sha256, resolved.size)
      : await uploadFile(
          resolved.filePath,
          resolved.sha256,
          resolved.size,
          onProgress,
        );
  return {
    sha256: resolved.sha256,
    size: resolved.size,
    binary: true,
    uploaded: typeof result === 'object' && result !== null && result.uploaded === true,
    error: '',
  };
}

interface MobileIdentity {
  /** 服务端分配的数字电脑 ID；注册成功后写入。 */
  computerId: string;
  /** 客户端生成的安装级设备标识。 */
  deviceId: string;
  pairingKey: string;
}

export interface MobileRelayInfo {
  computerId: string;
  pairingKey: string;
  enabled: boolean;
  connected: boolean;
  authLost: boolean;
  lastError: string;
}

export interface MobilePairingResetResult {
  computerId: string;
  pairingKey: string;
  allRevoked: boolean;
  revokedDevices: number;
  revocationError: string;
}

export interface MobileRelayConfig {
  enabled: boolean;
}

interface MobileRelayIntent {
  version: 1;
  enabled: boolean;
}

export interface MobileFeatureServices {
  projects: ProjectService;
  agents: AgentManager;
  officialSubscriptions?: Pick<OfficialSubscriptionService, 'list' | 'listUsages'>;
  providerUsage?: Pick<ProviderUsageService, 'list' | 'get'>;
  imports?: Pick<
    NativeImportService,
    'listAgents' | 'listProjects' | 'listSessions' | 'importSession'
  >;
}

export interface MobileRelayServiceOptions {
  manager: SessionManager;
  db: DaemonDatabase;
  computerName?: string;
  /** 手机添加项目时浏览目录的起点；默认使用操作系统主目录。 */
  osHome?: string;
  features?: MobileFeatureServices;
  webSocketFactory?: (url: string) => WebSocket;
  cloud?: CloudSessionStore;
  storage?: StorageSettingsService;
  /** Opens a validated local URL in the computer's default browser. */
  openExternalUrl?: (url: string) => Promise<void>;
  /** Clock override for tests. */
  now?: () => number;
  /** Session subscription lease TTL override for tests. */
  subscriptionTtl?: number;
}

interface SessionWatcher {
  sessionId: string;
  /** connId -> last lease renewal time. */
  subscribers: Map<string, number>;
  stopDurable: () => void;
  stopLive: () => void;
  noticeTimer: ReturnType<typeof setTimeout> | null;
}

const SESSION_NOTICE_COALESCE_MS = 100;
const CATALOG_NOTICE_COALESCE_MS = 100;

function isUnauthenticated(error: unknown): boolean {
  return error instanceof ConnectError && error.code === Code.Unauthenticated;
}

function isPermanentFailure(error: unknown): boolean {
  return (
    error instanceof ConnectError &&
    (error.code === Code.PermissionDenied ||
      error.code === Code.InvalidArgument ||
      error.code === Code.FailedPrecondition)
  );
}

function stringParam(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new DaemonError('invalid_argument', `missing param: ${key}`);
  }
  return value;
}

function optionalStringParam(
  params: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = params[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function optionalNumberParam(
  params: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function numberParam(params: Record<string, unknown>, key: string, fallback: number): number {
  const value = params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optionalIntegerParam(
  params: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new DaemonError('invalid_argument', `invalid param: ${key}`);
  }
  return value;
}

function integerParam(params: Record<string, unknown>, key: string, minimum = 0): number {
  const value = params[key];
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum
  ) {
    throw new DaemonError('invalid_argument', `invalid param: ${key}`);
  }
  return value;
}

function stringArrayParam(params: Record<string, unknown>, key: string): string[] {
  const value = params[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new DaemonError('invalid_argument', `invalid param: ${key}`);
  }
  return value as string[];
}

function usageGranularityParam(value: unknown): UsageGranularity {
  if (value === 'month' || value === 'day' || value === 'hour') return value;
  throw new DaemonError('invalid_argument', 'invalid param: granularity');
}

function base64Param(params: Record<string, unknown>, key: string): Uint8Array {
  const value = params[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new DaemonError('invalid_argument', `missing param: ${key}`);
  }
  return Buffer.from(value, 'base64');
}

function toMobileProviderUsage(snapshot: ProviderUsageSnapshot): MobileProviderUsage {
  const { usage } = snapshot;
  return {
    ref: { kind: snapshot.ref.kind, id: snapshot.ref.id },
    state: usage.state,
    reason: usage.reason ?? '',
    planName: usage.planName ?? '',
    amounts: usage.amounts.map((amount) => ({
      id: amount.id,
      label: amount.label,
      unit: amount.unit,
      total: amount.total ?? '',
      granted: amount.granted ?? '',
      toppedUp: amount.toppedUp ?? '',
      used: amount.used ?? '',
    })),
    windows: usage.windows.map((window) => ({
      id: window.id,
      label: window.label,
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt ?? 0,
      status: window.status,
    })),
    fetchedAt: snapshot.fetchedAt,
    stale: snapshot.stale,
    staleReason: snapshot.staleReason ?? '',
  };
}

function toMobileSession(view: SessionView): MobileSession {
  const { session } = view;
  return {
    id: session.id,
    agentId: session.agentId,
    status: session.status,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastUserMessageAt: session.lastUserMessageAt,
    ...(session.desiredModel === undefined ? {} : { desiredModel: session.desiredModel }),
    ...(session.desiredEffort === undefined ? {} : { desiredEffort: session.desiredEffort }),
    ...(session.desiredMode === undefined ? {} : { desiredMode: session.desiredMode }),
    ...(session.projectId === undefined ? {} : { projectId: session.projectId }),
    ...(session.projectPath === undefined ? {} : { projectPath: session.projectPath }),
    lastSeq: view.lastSeq,
    ...(view.nativeContext === undefined ? {} : { nativeContext: view.nativeContext }),
    ...(view.gitStatus === undefined ? {} : { gitStatus: view.gitStatus }),
    ...(view.gitBranch === undefined ? {} : { gitBranch: view.gitBranch }),
  };
}

function toMobileProject(project: ProjectView): MobileProject {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    currentBranch: project.currentBranch,
    isGit: project.isGit,
    sessionCount: project.sessionCount,
    branchCount: project.branchCount,
    worktreeCount: project.worktreeCount,
    ...(project.lastSelectedAt === undefined
      ? {}
      : { lastSelectedAt: project.lastSelectedAt }),
  };
}

function toMobileEvent(event: EventEnvelope): MobileEvent {
  const payload =
    event.rowKind === 'line' ? projectMobileLinePayload(event.payload) : event.payload;
  return {
    seq: event.seq,
    sessionId: event.sessionId,
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    type: event.type,
    payloadJson: JSON.stringify(payload),
    createdAt: event.createdAt,
    rowKind: event.rowKind,
    ...(event.uuid === undefined ? {} : { uuid: event.uuid }),
    ...(event.parentUuid === undefined ? {} : { parentUuid: event.parentUuid }),
    ...(event.subpath === undefined ? {} : { subpath: event.subpath }),
    ...(event.isSidechain === true ? { isSidechain: true } : {}),
    ...(event.timestamp === undefined ? {} : { timestamp: event.timestamp }),
    // Native session ids stay inside the Daemon.
    ...(event.provider === undefined ? {} : { provider: event.provider }),
  };
}

function toMobileLiveEvent(
  event: LiveEventEnvelope,
  projectedPayload: unknown = projectMobileLivePayload(event.payload),
): MobileLiveEvent {
  return {
    sessionId: event.sessionId,
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    type: event.type,
    payloadJson: JSON.stringify(projectedPayload),
    createdAt: event.createdAt,
  };
}

function toMobileAgent(
  view: AgentView,
  descriptor: AgentDescriptor | undefined,
  sessionCount: number,
): MobileAgent {
  return {
    id: view.id,
    name: view.name,
    version: view.version,
    inboundProtocol: view.inboundProtocol,
    switchMode: view.switchMode,
    toolCalling: view.capabilities.toolCalling,
    vision: view.capabilities.vision,
    reasoning: view.capabilities.reasoning,
    modelSwitch: view.capabilities.modelSwitch,
    steering: view.capabilities.steering === true,
    installed: view.installed,
    latestVersion: view.latestVersion,
    executablePath: view.executablePath,
    loginStatus: view.loginStatus,
    updateAvailable: view.updateAvailable,
    isDefault: view.default,
    sessionCount,
    ...(descriptor?.modes === undefined
      ? {}
      : { modes: descriptor.modes.map((mode) => mode.id) }),
    ...(descriptor?.nativeContext === undefined
      ? {}
      : {
          nativeContext: {
            supported: descriptor.nativeContext.supported,
            resume: descriptor.nativeContext.resume,
            export: descriptor.nativeContext.export,
            seed: descriptor.nativeContext.seed,
            persistentHome: descriptor.nativeContext.persistentHome,
          },
        }),
  };
}

function mobilePreferenceSelection(values: SessionPreferenceValues) {
  return {
    ...(values.agentId === undefined ? {} : { agentId: values.agentId }),
    ...(values.mode === undefined ? {} : { mode: values.mode }),
    ...(values.providerId === undefined ? {} : { providerId: values.providerId }),
    ...(values.model === undefined ? {} : { model: values.model }),
    ...(values.effort === undefined ? {} : { effort: values.effort }),
    ...(values.syncWorktree === undefined ? {} : { syncWorktree: values.syncWorktree }),
  };
}

function mobilePreferences(preferences: {
  defaults: SessionPreferenceValues;
  lastUsed: SessionPreferenceValues;
  resolved: { agentId?: string; mode?: string; model?: { providerId: string; modelId: string }; effort?: EffortLevel; syncWorktree?: boolean };
}) {
  return {
    defaults: mobilePreferenceSelection(preferences.defaults),
    lastUsed: mobilePreferenceSelection(preferences.lastUsed),
    resolved: mobilePreferenceSelection(preferences.resolved),
  };
}

function preferenceField(value: unknown): SessionPreferenceField {
  if (
    value === 'agent' ||
    value === 'mode' ||
    value === 'provider' ||
    value === 'model' ||
    value === 'effort' ||
    value === 'syncWorktree'
  ) {
    return value;
  }
  throw new DaemonError('invalid_argument', 'invalid preference field');
}

function preferenceValue(
  field: SessionPreferenceField,
  value: unknown,
): string | boolean | { providerId: string; modelId: string } | undefined {
  if (value === undefined || value === null) return undefined;
  const selection =
    typeof value === 'object'
      ? (value as {
          agentId?: unknown;
          mode?: unknown;
          providerId?: unknown;
          model?: unknown;
          effort?: unknown;
          syncWorktree?: unknown;
        })
      : undefined;
  const raw = selection === undefined
    ? value
    : field === 'agent'
      ? selection.agentId
      : field === 'mode'
        ? selection.mode
        : field === 'provider'
          ? selection.providerId
          : field === 'model'
            ? selection.model
            : field === 'effort'
              ? selection.effort
              : selection.syncWorktree;
  if (raw === undefined || raw === null) return undefined;
  if (field === 'syncWorktree') {
    if (typeof raw !== 'boolean') {
      throw new DaemonError('invalid_argument', 'invalid sync worktree value');
    }
    return raw;
  }
  if (field === 'model') {
    if (typeof raw !== 'object') throw new DaemonError('invalid_argument', 'invalid model');
    const ref = raw as { providerId?: unknown; modelId?: unknown };
    if (typeof ref.providerId !== 'string' || typeof ref.modelId !== 'string') {
      throw new DaemonError('invalid_argument', 'invalid model');
    }
    if (ref.providerId.length === 0 || ref.modelId.length === 0) return undefined;
    return { providerId: ref.providerId, modelId: ref.modelId };
  }
  if (typeof raw !== 'string') throw new DaemonError('invalid_argument', 'invalid preference value');
  return raw.length === 0 ? undefined : raw;
}

export class MobileRelayService {
  private readonly settings: SettingsRepository;
  private identity: MobileIdentity;
  private readonly channel: RelayChannel;
  private readonly relaySender: RelaySender;
  /** connId -> ordered inbound decode pipeline. */
  private readonly inboundQueues = new Map<string, Promise<void>>();
  private inboundGeneration = 0;
  private enabled: boolean;
  private connected = false;
  private authLost = false;
  private lastError = '';
  private readonly sessionWatchers = new Map<string, SessionWatcher>();
  /** connId -> last lease renewal time. */
  private readonly catalogSubscribers = new Map<string, number>();
  private readonly stopCatalog: () => void;
  private catalogNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly sweepTimer: ReturnType<typeof setInterval>;
  private readonly workspaceSummary: WorkspaceSummaryService;
  private readonly serverConfig: ServerConfigStore | undefined;
  private readonly now: () => number;
  private readonly subscriptionTtl: number;
  private features: MobileFeatureServices | null;
  private readonly osHome: string;
  private intent: MobileRelayIntent;

  private readonly openUrl: (url: string) => Promise<void>;

  constructor(private readonly options: MobileRelayServiceOptions) {
    this.settings = new SettingsRepository(options.db);
    this.now = options.now ?? Date.now;
    this.serverConfig =
      options.cloud === undefined
        ? undefined
        : new ServerConfigStore({ cloud: options.cloud, now: this.now });
    this.subscriptionTtl = options.subscriptionTtl ?? SUBSCRIPTION_TTL_MS;
    this.identity = this.loadIdentity();
    this.intent = this.readIntent() ?? { version: 1, enabled: false };
    this.enabled = this.intent.enabled;
    const webSocketFactory =
      options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as WebSocket);
    this.features = options.features ?? null;
    this.osHome = options.osHome ?? homedir();
    this.openUrl = options.openExternalUrl ?? openUrlWithSystem;
    this.workspaceSummary = new WorkspaceSummaryService(
      options.manager,
      (connId, sessionId, summary) => {
        const watcher = this.sessionWatchers.get(sessionId);
        if (watcher === undefined || !this.isActiveSubscriber(watcher, connId)) return;
        this.sendPush(connId, {
          kind: 'live_event',
          event: {
            sessionId,
            type: 'workspace.summary',
            payloadJson: JSON.stringify({
              changesCount: summary.changesCount,
              revision: summary.revision,
              ...(summary.error.length === 0 ? {} : { error: summary.error }),
            }),
            createdAt: Date.now(),
          },
        });
      },
    );
    this.stopCatalog = options.manager.observeCatalog(() => this.scheduleCatalogNotice());
    this.sweepTimer = setInterval(
      () => this.sweepSubscriptions(),
      SUBSCRIPTION_SWEEP_INTERVAL_MS,
    );
    this.sweepTimer.unref?.();
    this.channel = new RelayChannel({
      buildUrl: (token) =>
        joinServerPath(
          toWebSocketUrl(options.cloud?.getServerUrl() ?? ''),
          `/relay?computer_id=${encodeURIComponent(this.identity.computerId)}&token=${encodeURIComponent(token)}&role=computer`,
        ),
      getToken: () => this.fetchRelayToken(),
      onRaw: (bytes) => this.handleRaw(bytes),
      onOpen: () => {
        this.connected = true;
        this.lastError = '';
        this.handleRelayOpen();
      },
      onDisconnected: () => {
        this.connected = false;
        this.inboundGeneration += 1;
        this.inboundQueues.clear();
        this.relaySender.reset();
      },
      onAuthLost: () => this.handleAuthLost(),
      beforeReconnect: () => this.beforeReconnect(),
      createSocket: webSocketFactory,
      reconnectMin: 1_000,
      reconnectMax: 60_000,
      resolveOn: 'dial',
      terminalAuthLost: true,
      closedMessage: 'mobile relay closed',
    });
    this.relaySender = new RelaySender({
      seal: (plaintext, encoding) =>
        sealRelayPayload(
          this.identity.pairingKey,
          plaintext,
          this.identity.computerId,
          encoding,
        ),
      codec: daemonRelayCodec,
      sendRaw: (bytes) => this.channel.sendRaw(bytes),
    });
  }

  /** 官方订阅是模型页的辅助数据：服务缺失或失败都不影响供应商列表。 */
  private async officialSubscriptionViews(): Promise<
    Array<{
      agentId: string;
      agentName: string;
      providerName: string;
      installed: boolean;
      authenticated: boolean;
      subscriptionLogin: boolean;
      loginStatus: string;
      planName: string;
    }>
  > {
    const service = this.features?.officialSubscriptions;
    if (service === undefined) return [];
    try {
      return (await service.list()).map((item) => ({
        agentId: item.agentId,
        agentName: item.agentName,
        providerName: item.providerName,
        installed: item.installed,
        authenticated: item.authenticated,
        subscriptionLogin: item.subscriptionLogin,
        loginStatus: item.loginStatus,
        planName: item.planName,
      }));
    } catch {
      return [];
    }
  }

  private loadIdentity(): MobileIdentity {
    const stored = this.settings.get<unknown>('mobile.identity');
    const record =
      stored !== null && typeof stored === 'object'
        ? (stored as Record<string, unknown>)
        : {};
    const storedId = typeof record.computerId === 'string' ? record.computerId : '';
    const computerId = /^\d+$/.test(storedId) && storedId !== '0' ? storedId : '';
    const deviceId =
      typeof record.deviceId === 'string' && record.deviceId.length > 0
        ? record.deviceId
        : randomUUID();
    const pairingKey =
      typeof record.pairingKey === 'string' && record.pairingKey.length > 0
        ? record.pairingKey
        : generateSecretKey();
    const identity: MobileIdentity = { computerId, deviceId, pairingKey };
    if (
      record.computerId !== computerId ||
      record.deviceId !== deviceId ||
      record.pairingKey !== pairingKey
    ) {
      this.settings.set('mobile.identity', identity);
    }
    return identity;
  }

  private commandDeps(): CommandDeps {
    const features = this.features;
    return {
      manager: this.options.manager,
      ...(features === null
        ? {}
        : {
            features: {
              agentManager: features.agents,
              projects: features.projects,
            },
          }),
    };
  }

  /** 本机安装级设备标识；桌面端注册与升级检查共用。 */
  get deviceId(): string {
    return this.identity.deviceId;
  }

  info(): MobileRelayInfo {
    return {
      computerId: this.identity.computerId,
      pairingKey: this.identity.pairingKey,
      enabled: this.enabled,
      connected: this.connected,
      authLost: this.authLost,
      lastError: this.lastError,
    };
  }

  async configure(config: MobileRelayConfig): Promise<MobileRelayInfo> {
    if (!config.enabled) {
      return this.disableForSession();
    }
    const cloud = this.requireCloud();
    if (!cloud.view().loggedIn) {
      throw new DaemonError('failed_precondition', 'login required');
    }
    await this.registerComputer();
    this.enabled = true;
    this.authLost = false;
    this.lastError = '';
    this.persistIntent();
    this.closeRelay();
    await this.connectRelay();
    return this.info();
  }

  /** 云会话被显式登出/换服务器时停止中继并清除启用意图。 */
  disableForSession(): MobileRelayInfo {
    this.enabled = false;
    this.authLost = false;
    this.lastError = '';
    this.connected = false;
    this.persistIntent();
    this.closeRelay();
    return this.info();
  }

  /** 云会话失效时只关闭运行时，保留启用意图等待重新登录后 reconcile。 */
  handleAuthLost(): void {
    this.authLost = true;
    this.connected = false;
    this.lastError = 'login required';
    this.closeRelay();
  }

  /** daemon 启动后恢复；不阻塞、不抛错。 */
  async restore(): Promise<void> {
    const intent = this.readIntent();
    this.intent = intent ?? { version: 1, enabled: false };
    this.enabled = this.intent.enabled;
    if (!this.enabled) return;
    const cloud = this.options.cloud;
    if (cloud === undefined || !cloud.view().loggedIn) {
      this.authLost = true;
      return;
    }
    try {
      await this.registerComputer();
      this.authLost = false;
      this.lastError = '';
      await this.connectRelay();
    } catch (error) {
      if (isUnauthenticated(error)) {
        this.authLost = true;
        return;
      }
      this.lastError = error instanceof Error ? error.message : 'mobile relay restore failed';
      if (!isPermanentFailure(error)) this.channel.retryLater();
    }
  }

  close(): void {
    this.enabled = false;
    this.connected = false;
    this.authLost = false;
    this.closeRelay();
  }

  private requireCloud(): CloudSessionStore {
    const cloud = this.options.cloud;
    if (cloud === undefined) {
      throw new DaemonError('failed_precondition', 'cloud session is unavailable');
    }
    return cloud;
  }

  private requireStorage(): StorageSettingsService {
    const storage = this.options.storage;
    if (storage === undefined) {
      throw new DaemonError('failed_precondition', 'storage settings unavailable');
    }
    return storage;
  }

  private requireProjects(): ProjectService {
    if (this.features === null) {
      throw new DaemonError('internal', 'projects unavailable');
    }
    return this.features.projects;
  }

  private requireImports(): NonNullable<MobileFeatureServices['imports']> {
    const imports = this.features?.imports;
    if (imports === undefined) {
      throw new DaemonError('failed_precondition', 'session import unavailable');
    }
    return imports;
  }

  private transferAvailable(): boolean {
    const view = this.options.cloud?.view();
    return (
      view !== undefined &&
      view.loggedIn &&
      !view.offline &&
      this.identity.computerId.length > 0 &&
      this.identity.pairingKey.length > 0
    );
  }

  private async transferMaxBytes(): Promise<number | undefined> {
    if (!this.transferAvailable()) return undefined;
    const max = await this.serverConfig?.fileMaxPlaintextBytes();
    return max !== undefined && max > 0 ? max : undefined;
  }

  private transferService(): WorkspaceTransferService {
    return new WorkspaceTransferService({
      cloud: this.options.cloud,
      computerId: this.identity.computerId,
      pairingKey: this.identity.pairingKey,
    });
  }

  private async registerComputer(): Promise<void> {
    const cloud = this.requireCloud();
    const reply = await cloud.withSession((clients) =>
      clients.mobile.registerComputer({
        deviceId: this.identity.deviceId,
        name: this.options.computerName ?? hostname(),
      }),
    );
    const computerId = reply.computerId.toString();
    if (computerId.length === 0 || computerId === '0') {
      throw new Error('server returned an invalid computer id');
    }
    if (computerId !== this.identity.computerId) {
      const next: MobileIdentity = { ...this.identity, computerId };
      this.identity = next;
      this.settings.set('mobile.identity', next);
    }
  }

  private numericComputerId(): bigint {
    if (this.identity.computerId.length === 0) {
      throw new Error('computer is not registered');
    }
    return BigInt(this.identity.computerId);
  }

  async dispatch(connId: string, request: MobileRequest): Promise<unknown> {
    const { manager } = this.options;
    const params = request.params;
    const aiRecipientId = params.aiRecipientId === undefined ? undefined : stringParam(params, 'aiRecipientId');
    const guard = aiRecipientId === undefined ? {} : { aiRecipientId };
    switch (request.method) {
      case 'ping':
        return { pong: true };
      case 'open_url_on_computer': {
        const url = stringParam(params, 'url');
        if (url.length > 2048 || !isLocalServiceUrl(url)) {
          throw new DaemonError('invalid_argument', 'invalid local service url');
        }
        await this.openUrl(url);
        return { ok: true };
      }
      case 'list_sessions':
        {
          const beforeUpdatedAt = optionalNumberParam(params, 'beforeUpdatedAt');
          const page = manager.listSessionsPage({
            ...(beforeUpdatedAt === undefined ? {} : { beforeUpdatedAt }),
            ...(optionalStringParam(params, 'beforeSessionId') === undefined
              ? {}
              : { beforeSessionId: optionalStringParam(params, 'beforeSessionId')! }),
            ...(optionalNumberParam(params, 'limit') === undefined
              ? {}
              : { limit: optionalNumberParam(params, 'limit')! }),
          });
          const views = await sessionViewsWithGitInfo(manager, page.sessions);
          return {
            sessions: views.map((view) => toMobileSession(view)),
            hasMore: page.hasMore,
            ...(page.nextUpdatedAt === undefined
              ? {}
              : { nextUpdatedAt: page.nextUpdatedAt }),
            ...(page.nextSessionId === undefined
              ? {}
              : { nextSessionId: page.nextSessionId }),
          };
        }
      case 'get_session':
        {
          const view = await sessionViewWithGitInfo(
            manager,
            manager.getSession(stringParam(params, 'sessionId')),
          );
          return {
            session: toMobileSession(view),
            storeEpoch: manager.storeEpoch(),
          };
        }
      case 'list_agents':
        return { agents: await this.listMobileAgents(false) };
      case 'detect_agents':
        return { agents: await this.listMobileAgents(true) };
      case 'list_models': {
        const listed = await manager.listModels(stringParam(params, 'agentId'));
        const defaults = await manager.listProviderDefaults(stringParam(params, 'agentId'));
        return {
          providerDefaults: defaults,
          models: listed.map(
            ({ modelRef, providerName, providerOfficial, vision, availability }): MobileModelAvailability => ({
              model: modelRef,
              state: availability.state,
              reasons: availability.reasons,
              route: availability.route,
              effectiveEffortLevels: availability.effectiveEffortLevels,
              providerName,
              providerOfficial,
              vision,
            }),
          ),
        };
      }
      case 'get_ai_recipient': {
        const model = params.model as Record<string, unknown> | undefined;
        return manager.getAiRecipient(
          stringParam(params, 'sessionId'),
          params.switching === true,
          model === undefined ? undefined : {
            providerId: stringParam(model, 'providerId'),
            modelId: stringParam(model, 'modelId'),
          },
        );
      }
      case 'start_turn': {
        const attachmentIds = Array.isArray(params.attachmentIds)
          ? params.attachmentIds.filter(
              (value): value is string => typeof value === 'string' && value.length > 0,
            )
          : [];
        const input = typeof params.input === 'string' ? params.input : '';
        if (input.trim().length === 0 && attachmentIds.length === 0) {
          throw new DaemonError('invalid_argument', 'missing param: input');
        }
        const { turn } = await startTurn(manager, {
          sessionId: stringParam(params, 'sessionId'),
          clientTurnId: stringParam(params, 'clientTurnId'),
          input,
          attachmentIds,
          requireInput: true,
          ...guard,
        });
        return { turn: { id: turn.id, status: turn.status } };
      }
      case 'stage_attachment_begin': {
        return beginAttachment(manager, {
          sessionId: stringParam(params, 'sessionId'),
          clientTurnId: stringParam(params, 'clientTurnId'),
          clientAttachmentId: stringParam(params, 'clientAttachmentId'),
          name: stringParam(params, 'name'),
          mimeType: stringParam(params, 'mimeType'),
          size: integerParam(params, 'size', 1),
          sha256: stringParam(params, 'sha256'),
        });
      }
      case 'stage_attachment_chunk': {
        const sessionId = stringParam(params, 'sessionId');
        const uploadId = stringParam(params, 'uploadId');
        await assertUploadForSession(manager, sessionId, uploadId);
        return {
          accepted: await appendAttachment(
            manager,
            uploadId,
            integerParam(params, 'offset'),
            base64Param(params, 'data'),
          ),
        };
      }
      case 'stage_attachment_commit': {
        const sessionId = stringParam(params, 'sessionId');
        const uploadId = stringParam(params, 'uploadId');
        await assertUploadForSession(manager, sessionId, uploadId);
        return { attachment: await commitAttachment(manager, uploadId) };
      }
      case 'stage_attachment_abort': {
        const sessionId = stringParam(params, 'sessionId');
        const uploadId = stringParam(params, 'uploadId');
        await assertUploadForSession(manager, sessionId, uploadId);
        await abortAttachment(manager, uploadId);
        return {};
      }
      case 'read_attachment': {
        const sessionId = stringParam(params, 'sessionId');
        manager.getSession(sessionId);
        const chunk = await manager.attachments.read(
          sessionId,
          stringParam(params, 'attachmentId'),
          params.offset === undefined ? 0 : integerParam(params, 'offset'),
          params.length === undefined
            ? ATTACHMENT_CHUNK_BYTES
            : integerParam(params, 'length', 1),
        );
        return {
          data: chunk.data.toString('base64'),
          eof: chunk.eof,
          totalSize: chunk.totalSize,
        };
      }
      case 'steer_turn':
        return steerTurn(manager, {
          sessionId: stringParam(params, 'sessionId'),
          clientMessageId: stringParam(params, 'clientMessageId'),
          ...guard,
          input: typeof params.input === 'string' ? params.input : '',
        });
      case 'interrupt_turn':
        await manager.interruptTurn(stringParam(params, 'sessionId'));
        return {};
      case 'respond_permission':
        await manager.respondPermission(
          stringParam(params, 'sessionId'),
          stringParam(params, 'permissionId'),
          params.allow === true,
          aiRecipientId,
        );
        return {};
      case 'respond_plan_approval':
        return manager.respondPlanApproval(
          stringParam(params, 'sessionId'),
          stringParam(params, 'approvalId'),
          stringParam(params, 'optionId'),
          typeof params.feedback === 'string' ? params.feedback : '',
          aiRecipientId,
        );
      case 'set_session_model': {
        const model = params.model;
        if (model === null || typeof model !== 'object') {
          throw new DaemonError('invalid_argument', 'missing param: model');
        }
        const ref = model as { providerId?: unknown; modelId?: unknown };
        if (typeof ref.providerId !== 'string' || typeof ref.modelId !== 'string') {
          throw new DaemonError('invalid_argument', 'invalid model');
        }
        const effort = params.effort;
        if (typeof effort !== 'string') {
          throw new DaemonError('invalid_argument', 'missing param: effort');
        }
        const result = await setSessionModel(
          manager,
          stringParam(params, 'sessionId'),
          { providerId: ref.providerId, modelId: ref.modelId },
          effort as EffortLevel,
          stringParam(params, 'clientRequestId'),
          {
            model: params.rememberModel === true,
            effort: params.rememberEffort === true,
          },
          { ...(params.autoFallback === true ? { autoFallback: true } : {}), ...guard },
        );
        return result;
      }
      case 'set_session_mode': {
        const sessionId = stringParam(params, 'sessionId');
        const mode = stringParam(params, 'mode');
        return await setSessionMode(manager, sessionId, mode, aiRecipientId);
      }
      case 'set_session_title': {
        const sessionId = stringParam(params, 'sessionId');
        const title = params.title;
        if (typeof title !== 'string') {
          throw new DaemonError('invalid_argument', 'missing param: title');
        }
        const session = await manager.setSessionTitle(sessionId, title);
        const view = await sessionViewWithGitInfo(manager, session);
        return {
          session: toMobileSession(view),
        };
      }
      case 'set_session_agent': {
        const sessionId = stringParam(params, 'sessionId');
        const agentId = stringParam(params, 'agentId');
        const session = await manager.setSessionAgent(sessionId, agentId);
        const view = await sessionViewWithGitInfo(manager, session);
        return {
          session: toMobileSession(view),
        };
      }
      case 'delete_session': {
        const result = await manager.deleteSession(stringParam(params, 'sessionId'));
        return { sessionId: result.sessionId, warnings: result.warnings };
      }
      case 'get_changes': {
        const sessionId = stringParam(params, 'sessionId');
        manager.getSession(sessionId);
        const workspace = manager.workspacePathFor(sessionId);
        const knownRevision = optionalStringParam(params, 'knownRevision');
        const result = await buildChangesMetadata(workspace, knownRevision);
        return {
          changes: result.changes,
          revision: result.revision,
          unchanged: result.unchanged === true,
          truncated: result.truncated,
          error: result.error,
        };
      }
      case 'get_change_diff': {
        const sessionId = stringParam(params, 'sessionId');
        manager.getSession(sessionId);
        return await inspectChangeDiff(
          manager.workspacePathFor(sessionId),
          stringParam(params, 'path'),
          await this.transferMaxBytes(),
        );
      }
      case 'read_workspace_file': {
        const sessionId = stringParam(params, 'sessionId');
        manager.getSession(sessionId);
        return await readWorkspaceFile(
          manager.workspacePathFor(sessionId),
          stringParam(params, 'path'),
          await this.transferMaxBytes(),
        );
      }
      case 'stage_workspace_content': {
        const sessionId = stringParam(params, 'sessionId');
        const kind = stringParam(params, 'kind');
        const path = stringParam(params, 'path');
        const transferId = optionalStringParam(params, 'transferId');
        manager.getSession(sessionId);
        const transferMaxBytes = await this.transferMaxBytes();
        if (transferMaxBytes === undefined) {
          return transferFailure('file storage is unavailable');
        }
        const workspace = manager.workspacePathFor(sessionId);
        const transfer = this.transferService();
        const onProgress =
          transferId === undefined
            ? undefined
            : (progress: WorkspaceUploadProgress): void => {
                this.sendWorkspaceTransferProgress(
                  connId,
                  sessionId,
                  transferId,
                  progress,
                );
              };
        try {
          if (kind === 'file') {
            const resolved = await resolveWorkspaceFileForTransfer(
              workspace,
              path,
              transferMaxBytes,
            );
            if (resolved.error.length > 0) {
              return transferFailure(resolved.error, resolved.size, resolved.binary);
            }
            const result = await transfer.uploadFile(
              resolved.filePath,
              resolved.sha256,
              resolved.size,
              onProgress,
            );
            return {
              sha256: resolved.sha256,
              size: resolved.size,
              binary: resolved.binary,
              uploaded: result.uploaded === true,
              error: '',
            };
          }
          if (kind === 'diff') {
            const content = await readChangeDiffContent(workspace, path);
            if (content.error.length > 0) {
              return transferFailure(content.error, content.size, content.binary);
            }
            if (content.binary) {
              return await stageBinaryWorkspaceChange(
                workspace,
                path,
                transferMaxBytes,
                (filePath, sha256, size) =>
                  transfer.uploadFile(filePath, sha256, size, onProgress),
                onProgress,
              );
            }
            if (content.truncated || content.data.byteLength > transferMaxBytes) {
              return transferFailure('diff exceeds transfer limit', content.size);
            }
            const sha256 = createHash('sha256').update(content.data).digest('hex');
            const result = await transfer.uploadBuffer(content.data, sha256, onProgress);
            return {
              sha256,
              size: content.data.byteLength,
              binary: false,
              uploaded: result.uploaded === true,
              error: '',
            };
          }
          return transferFailure('invalid content kind');
        } catch (error) {
          if (serverError(error)?.code === ServerErrorCode.FILE_TOO_LARGE) {
            this.serverConfig?.invalidate();
          }
          return transferFailure(
            error instanceof Error ? error.message : 'file transfer failed',
          );
        }
      }
      case 'list_dir': {
        const sessionId = stringParam(params, 'sessionId');
        manager.getSession(sessionId);
        const workspace = manager.workspacePathFor(sessionId);
        const directory = optionalStringParam(params, 'directory') ?? '';
        const knownRevision = optionalStringParam(params, 'knownRevision');
        const limit = params.limit === undefined ? undefined : Number(params.limit);
        const after = optionalStringParam(params, 'after');
        const result = await inspectDirectory(workspace, directory, {
          ...(limit === undefined ? {} : { limit }),
          ...(after === undefined ? {} : { after }),
        });
        if (
          result.error.length === 0 &&
          result.revision.length > 0 &&
          after === undefined &&
          knownRevision !== undefined &&
          knownRevision === result.revision
        ) {
          return {
            entries: [],
            revision: result.revision,
            unchanged: true,
            hasMore: false,
            nextAfter: '',
            error: '',
          };
        }
        return {
          entries: result.entries,
          revision: result.revision,
          unchanged: false,
          hasMore: result.hasMore,
          nextAfter: result.nextAfter,
          error: result.error,
        };
      }
      case 'list_commands': {
        const sessionId = stringParam(params, 'sessionId');
        const result = await manager.listCommands(sessionId, params.refresh === true);
        return {
          commands: result.commands,
          state: result.state,
          ...(result.code === undefined ? {} : { code: result.code }),
          ...(result.detail === undefined ? {} : { detail: result.detail }),
        };
      }
      case 'list_import_agents': {
        const imports = this.requireImports();
        return { agents: await imports.listAgents() };
      }
      case 'list_import_projects': {
        const imports = this.requireImports();
        const cursor = optionalStringParam(params, 'cursor');
        const limit = optionalNumberParam(params, 'limit');
        const page = await imports.listProjects(
          stringParam(params, 'agentId'),
          cursor,
          limit,
          optionalStringParam(params, 'registeredProjectId'),
        );
        return {
          items: page.items,
          hasMore: page.hasMore,
          ...(page.nextCursor === '' ? {} : { nextCursor: page.nextCursor }),
        };
      }
      case 'list_import_sessions': {
        const imports = this.requireImports();
        const cursor = optionalStringParam(params, 'cursor');
        const limit = optionalNumberParam(params, 'limit');
        const page = await imports.listSessions(
          stringParam(params, 'agentId'),
          stringParam(params, 'projectKey'),
          cursor,
          limit,
        );
        return {
          items: page.items,
          hasMore: page.hasMore,
          ...(page.nextCursor === '' ? {} : { nextCursor: page.nextCursor }),
        };
      }
      case 'import_session': {
        const imports = this.requireImports();
        const result = await imports.importSession(
          stringParam(params, 'agentId'),
          stringParam(params, 'projectKey'),
          stringParam(params, 'nativeSessionId'),
        );
        const view = await sessionViewWithGitInfo(manager, result.session);
        return {
          session: toMobileSession(view),
          created: result.created,
          projectId: result.projectId,
        };
      }
      case 'list_projects': {
        const projects = this.requireProjects();
        return {
          projects: (await projects.listProjects()).map(toMobileProject),
        };
      }
      case 'record_project_selection': {
        const projects = this.requireProjects();
        return {
          lastSelectedAt: projects.recordProjectSelection(
            stringParam(params, 'projectId'),
          ),
        };
      }
      case 'get_project': {
        const projects = this.requireProjects();
        const project = await projects.getProject(stringParam(params, 'projectId'));
        return { project: toMobileProject(project) };
      }
      case 'add_project': {
        const projects = this.requireProjects();
        const project = await projects.addProject(stringParam(params, 'path'));
        return { project: toMobileProject(project) };
      }
      case 'browse_dirs': {
        return browseDirectories(optionalStringParam(params, 'path'), this.osHome);
      }
      case 'list_project_sessions': {
        const projectId = stringParam(params, 'projectId');
        const views = await sessionViewsWithGitInfo(
          manager,
          manager.listProjectSessions(projectId),
        );
        return {
          sessions: views.map((view) => toMobileSession(view)),
        };
      }
      case 'create_file_session': {
        const agentId = optionalStringParam(params, 'agentId') ?? this.features?.agents.defaultAgentId();
        if (!agentId) throw new DaemonError('invalid_argument', 'agent is required');
        const session = await manager.createFileSession(
          this.osHome,
          agentId,
          stringParam(params, 'clientRequestId'),
        );
        return { session: toMobileSession(await sessionViewWithGitInfo(manager, session)) };
      }
      case 'create_project_session': {
        const session = await createProjectSession(this.commandDeps(), {
          projectId: stringParam(params, 'projectId'),
          baseBranch: typeof params.baseBranch === 'string' ? params.baseBranch : '',
          ...(typeof params.newBranch === 'string' && params.newBranch.length > 0
            ? { newBranch: params.newBranch }
            : {}),
          ...(typeof params.worktreeName === 'string' && params.worktreeName.length > 0
            ? { worktreeName: params.worktreeName }
            : {}),
          ...(typeof params.agentId === 'string' && params.agentId.length > 0
            ? { agentId: params.agentId }
            : {}),
          rememberAgent: params.rememberAgent === true,
          ...(typeof params.syncWorktree === 'boolean'
            ? { syncWorktree: params.syncWorktree }
            : {}),
          rememberSyncWorktree: params.rememberSyncWorktree === true,
        });
        const view = await sessionViewWithGitInfo(manager, session);
        return {
          session: toMobileSession(view),
        };
      }
      case 'get_project_session_preferences': {
        const preferences = await getProjectSessionPreferences(
          this.commandDeps(),
          stringParam(params, 'projectId'),
          { resolve: params.skipResolved !== true },
        );
        return { preferences: mobilePreferences(preferences) };
      }
      case 'set_project_session_default': {
        const field = preferenceField(params.field);
        await setProjectSessionDefault(
          this.commandDeps(),
          stringParam(params, 'projectId'),
          field,
          preferenceValue(field, params.value),
        );
        return {};
      }
      case 'list_branches': {
        const projects = this.requireProjects();
        return {
          branches: await projects.listBranches(stringParam(params, 'projectId')),
        };
      }
      case 'list_worktrees': {
        const projects = this.requireProjects();
        return {
          worktrees: await projects.listWorktrees(stringParam(params, 'projectId')),
        };
      }
      case 'list_providers': {
        const officialSubscriptions = await this.officialSubscriptionViews();
        return {
          providers: manager.providers.listProviders().map((provider) => ({
            providerId: provider.providerId,
            name: provider.name,
            presetId: provider.presetId,
            endpoints: provider.endpoints.map((endpoint) => ({
              protocol: endpoint.protocol,
              baseUrl: endpoint.baseUrl,
            })),
            models: provider.models.map((model) => model.modelId),
          })),
          officialSubscriptions,
        };
      }
      case 'list_usages': {
        const refresh = params.refresh === true;
        const providerUsages = this.features?.providerUsage;
        const officialUsages = this.features?.officialSubscriptions;
        const providerRequest: Promise<ProviderUsageSnapshot[]> =
          providerUsages === undefined
            ? Promise.resolve([])
            : providerUsages.list(refresh).catch(() => []);
        const officialRequest: Promise<ProviderUsageSnapshot[]> =
          officialUsages === undefined
            ? Promise.resolve([])
            : officialUsages.listUsages(refresh).catch(() => []);
        const [providerEntries, officialEntries] = await Promise.all([
          providerRequest,
          officialRequest,
        ]);
        return {
          entries: [...providerEntries, ...officialEntries].map(toMobileProviderUsage),
        };
      }
      case 'get_provider_usage': {
        const service = this.features?.providerUsage;
        if (service === undefined) {
          throw new DaemonError('not_found', 'provider usage unavailable');
        }
        const providerId = stringParam(params, 'providerId');
        return {
          usage: toMobileProviderUsage(
            await service.get(providerId, params.refresh === true),
          ),
        };
      }
      case 'get_storage_settings':
        return { settings: this.requireStorage().getSettings() };
      case 'update_storage_settings': {
        const usageRetentionMonths = optionalIntegerParam(
          params,
          'usageRetentionMonths',
        );
        const sessionRetentionMonths = optionalIntegerParam(
          params,
          'sessionRetentionMonths',
        );
        return {
          settings: await this.requireStorage().updateSettings({
            ...(usageRetentionMonths === undefined
              ? {}
              : { usageRetentionMonths }),
            ...(sessionRetentionMonths === undefined
              ? {}
              : { sessionRetentionMonths }),
          }),
        };
      }
      case 'get_usage_stats':
        return manager.getUsageStats({
          from: integerParam(params, 'from', 0),
          to: integerParam(params, 'to', 0),
          granularity: usageGranularityParam(params.granularity),
          agentIds: stringArrayParam(params, 'agentIds'),
          providerIds: stringArrayParam(params, 'providerIds'),
          modelIds: stringArrayParam(params, 'modelIds'),
        });
      case 'sync_subscriptions':
        this.syncSubscriptions(connId, stringArrayParam(params, 'sessionIds'));
        return { synced: true };
      case 'list_session_events': {
        const sessionId = stringParam(params, 'sessionId');
        const afterSeq = numberParam(params, 'afterSeq', 0);
        const beforeSeq = optionalIntegerParam(params, 'beforeSeq');
        const limit = numberParam(params, 'limit', 500);
        const result = this.options.manager.listEvents(sessionId, {
          afterSeq,
          ...(beforeSeq === undefined ? {} : { beforeSeq }),
          limit,
          maxBytes: MOBILE_EVENT_PAGE_MAX_BYTES,
        });
        return {
          events: result.events.map(toMobileEvent),
          lastSeq: result.lastSeq,
          firstSeq: result.firstSeq,
        };
      }
      case 'list_session_changes': {
        const result = manager.listSessionChanges({
          ...(params.afterUpdatedAt === undefined
            ? {}
            : { afterUpdatedAt: numberParam(params, 'afterUpdatedAt', 0) }),
          ...(params.afterSessionId === undefined
            ? {}
            : { afterSessionId: stringParam(params, 'afterSessionId') }),
          limit: numberParam(params, 'limit', 200),
        });
        const sessionRecords = result.changes.flatMap((change) =>
          change.session === undefined ? [] : [change.session],
        );
        const views = new Map(
          (await sessionViewsWithGitInfo(manager, sessionRecords)).map((view) => [
            view.session.id,
            view,
          ]),
        );
        const changes: MobileSessionChange[] = result.changes.map((change) => {
          if (change.session === undefined) {
            return {
              kind: 'deletion',
              changedAt: change.changedAt,
              sessionId: change.sessionId,
              deletedAt: change.deletedAt ?? change.changedAt,
            };
          }
          const view = views.get(change.session.id);
          if (view === undefined) {
            throw new DaemonError('internal', 'session view missing');
          }
          return {
            kind: 'session',
            changedAt: change.changedAt,
            session: toMobileSession(view),
          };
        });
        return {
          changes,
          hasMore: result.hasMore,
          ...(result.nextUpdatedAt === undefined
            ? {}
            : { nextUpdatedAt: result.nextUpdatedAt }),
          ...(result.nextSessionId === undefined
            ? {}
            : { nextSessionId: result.nextSessionId }),
          storeEpoch: result.storeEpoch,
        };
      }
      default:
        throw new DaemonError(
          'invalid_argument',
          `unknown mobile method: ${(request as { method?: MobileMethod }).method ?? 'unknown'}`,
        );
    }
  }

  private async listMobileAgents(checkLatest: boolean): Promise<MobileAgent[]> {
    const descriptors = this.options.manager.listAgents();
    const features = this.features;
    let views: AgentView[] = [];
    if (features !== null) {
      try {
        views = checkLatest
          ? await features.agents.detect()
          : await features.agents.list(false);
      } catch {
        try {
          views = await features.agents.list(false);
        } catch {
          views = [];
        }
      }
    }
    const descriptorsById = new Map(descriptors.map((descriptor) => [descriptor.id, descriptor]));
    const viewsById = new Map(views.map((view) => [view.id, view]));
    const sessionCounts = new Map<string, number>();
    for (const session of this.options.manager.listSessions()) {
      sessionCounts.set(session.agentId, (sessionCounts.get(session.agentId) ?? 0) + 1);
    }
    const defaultAgentId = features?.agents.defaultAgentId() ?? null;
    const agents: MobileAgent[] = [];
    const seen = new Set<string>();
    for (const descriptor of descriptors) {
      seen.add(descriptor.id);
      agents.push(
        toMobileAgent(
          viewsById.get(descriptor.id) ??
            agentViewForDescriptor(descriptor, defaultAgentId === descriptor.id),
          descriptor,
          sessionCounts.get(descriptor.id) ?? 0,
        ),
      );
    }
    for (const view of views) {
      if (seen.has(view.id)) continue;
      agents.push(
        toMobileAgent(
          view,
          descriptorsById.get(view.id),
          sessionCounts.get(view.id) ?? 0,
        ),
      );
    }
    return agents;
  }

  /** Replace this connection's session subscriptions and refresh their leases. */
  private syncSubscriptions(connId: string, rawSessionIds: readonly string[]): void {
    const desired = new Set<string>();
    for (const sessionId of rawSessionIds) {
      if (sessionId.length === 0 || desired.has(sessionId)) continue;
      try {
        this.options.manager.getSession(sessionId);
      } catch {
        continue;
      }
      desired.add(sessionId);
    }

    for (const [sessionId, watcher] of [...this.sessionWatchers]) {
      if (desired.has(sessionId)) continue;
      if (watcher.subscribers.delete(connId)) {
        this.workspaceSummary.removeSubscriber(connId, sessionId);
      }
      this.stopEmptyWatcher(sessionId, watcher);
    }

    const now = this.now();
    for (const sessionId of desired) {
      const watcher = this.ensureWatcher(sessionId);
      const isNew = !watcher.subscribers.has(connId);
      watcher.subscribers.set(connId, now);
      if (isNew) this.workspaceSummary.addSubscriber(connId, sessionId);
      this.sendSessionChanged(connId, sessionId);
      if (isNew) this.sendLiveSnapshot(connId, sessionId);
    }
  }

  private ensureWatcher(sessionId: string): SessionWatcher {
    const existing = this.sessionWatchers.get(sessionId);
    if (existing !== undefined) return existing;
    const watcher: SessionWatcher = {
      sessionId,
      subscribers: new Map(),
      stopDurable: () => {},
      stopLive: () => {},
      noticeTimer: null,
    };
    watcher.stopDurable = this.options.manager.observeDurable(sessionId, () => {
      this.scheduleSessionNotice(sessionId);
    });
    watcher.stopLive = this.options.manager.observeLive(sessionId, (event) => {
      this.sendLiveEvent(sessionId, event);
    });
    this.sessionWatchers.set(sessionId, watcher);
    return watcher;
  }

  private stopWatcher(sessionId: string, watcher: SessionWatcher): void {
    if (watcher.noticeTimer !== null) {
      clearTimeout(watcher.noticeTimer);
      watcher.noticeTimer = null;
    }
    watcher.stopDurable();
    watcher.stopLive();
    if (this.sessionWatchers.get(sessionId) === watcher) {
      this.sessionWatchers.delete(sessionId);
    }
  }

  private stopEmptyWatcher(sessionId: string, watcher: SessionWatcher): void {
    if (watcher.subscribers.size === 0) this.stopWatcher(sessionId, watcher);
  }

  private isActiveSubscriber(
    watcher: SessionWatcher,
    connId: string,
    now = this.now(),
  ): boolean {
    const renewedAt = watcher.subscribers.get(connId);
    if (renewedAt === undefined) return false;
    if (now - renewedAt > this.subscriptionTtl) {
      watcher.subscribers.delete(connId);
      this.workspaceSummary.removeSubscriber(connId, watcher.sessionId);
      this.stopEmptyWatcher(watcher.sessionId, watcher);
      return false;
    }
    return true;
  }

  private scheduleSessionNotice(sessionId: string): void {
    const watcher = this.sessionWatchers.get(sessionId);
    if (
      watcher === undefined ||
      watcher.subscribers.size === 0 ||
      watcher.noticeTimer !== null
    ) {
      return;
    }
    watcher.noticeTimer = setTimeout(() => {
      watcher.noticeTimer = null;
      this.sendSessionChangedToSubscribers(watcher);
    }, SESSION_NOTICE_COALESCE_MS);
    watcher.noticeTimer.unref?.();
  }

  private sendSessionChangedToSubscribers(watcher: SessionWatcher): void {
    const lastSeq = this.options.manager.lastSeq(watcher.sessionId);
    for (const connId of [...watcher.subscribers.keys()]) {
      if (this.isActiveSubscriber(watcher, connId)) {
        this.sendPush(connId, {
          kind: 'session_events_changed',
          sessionId: watcher.sessionId,
          lastSeq,
        });
      }
    }
    this.stopEmptyWatcher(watcher.sessionId, watcher);
  }

  private sendSessionChanged(connId: string, sessionId: string): void {
    this.sendPush(connId, {
      kind: 'session_events_changed',
      sessionId,
      lastSeq: this.options.manager.lastSeq(sessionId),
    });
  }

  private sendLiveSnapshot(connId: string, sessionId: string): void {
    const snapshot = this.options.manager.liveSnapshot(sessionId);
    if (snapshot !== undefined) {
      const projected = projectMobileLiveSnapshot(snapshot.payload);
      if (projected !== undefined) {
        this.sendPush(connId, {
          kind: 'live_event',
          event: toMobileLiveEvent(snapshot, projected),
        });
      }
    }
    const suggestion = this.options.manager.promptSuggestionSnapshot(sessionId);
    if (suggestion !== undefined) {
      this.sendPush(connId, { kind: 'live_event', event: toMobileLiveEvent(suggestion) });
    }
  }

  private sendLiveEvent(sessionId: string, event: LiveEventEnvelope): void {
    const watcher = this.sessionWatchers.get(sessionId);
    if (watcher === undefined) return;
    const mobileEvent = toMobileLiveEvent(event);
    for (const connId of [...watcher.subscribers.keys()]) {
      if (this.isActiveSubscriber(watcher, connId)) {
        this.sendPush(connId, { kind: 'live_event', event: mobileEvent });
      }
    }
    this.stopEmptyWatcher(sessionId, watcher);
  }

  private scheduleCatalogNotice(): void {
    if (this.catalogNoticeTimer !== null) return;
    this.catalogNoticeTimer = setTimeout(() => {
      this.catalogNoticeTimer = null;
      this.broadcastPush({ kind: 'sessions_changed' });
    }, CATALOG_NOTICE_COALESCE_MS);
    this.catalogNoticeTimer.unref?.();
  }

  private sweepSubscriptions(): void {
    const now = this.now();
    for (const [sessionId, watcher] of [...this.sessionWatchers]) {
      for (const connId of [...watcher.subscribers.keys()]) {
        this.isActiveSubscriber(watcher, connId, now);
      }
      this.stopEmptyWatcher(sessionId, watcher);
    }
  }

  /** Daemon reconnected: ask phones to resubscribe and catch up. */
  private handleRelayOpen(): void {
    this.broadcastPush({ kind: 'resubscribe_required' });
    this.broadcastPush({ kind: 'sessions_changed' });
    for (const watcher of this.sessionWatchers.values()) {
      for (const connId of [...watcher.subscribers.keys()]) {
        if (!this.isActiveSubscriber(watcher, connId)) continue;
        this.sendSessionChanged(connId, watcher.sessionId);
        this.sendLiveSnapshot(connId, watcher.sessionId);
      }
    }
  }

  private closeSubscriptions(): void {
    for (const [sessionId, watcher] of [...this.sessionWatchers]) {
      this.stopWatcher(sessionId, watcher);
    }
    this.sessionWatchers.clear();
    if (this.catalogNoticeTimer !== null) {
      clearTimeout(this.catalogNoticeTimer);
      this.catalogNoticeTimer = null;
    }
    this.workspaceSummary.reset();
  }

  private async connectRelay(): Promise<void> {
    if (!this.enabled || this.authLost) return;
    if (this.options.cloud === undefined) return;
    await this.channel.connect().catch(() => undefined);
  }

  private async fetchRelayToken(): Promise<string | null> {
    const cloud = this.options.cloud;
    if (cloud === undefined) return null;
    try {
      return await cloud.getAccessToken();
    } catch (error) {
      if (isUnauthenticated(error)) return null;
      this.lastError = error instanceof Error ? error.message : 'mobile relay connect failed';
      if (isPermanentFailure(error)) void this.channel.close();
      throw error;
    }
  }

  private async beforeReconnect(): Promise<'continue' | 'retry' | 'stop'> {
    if (!this.enabled || this.authLost) return 'stop';
    const cloud = this.options.cloud;
    if (cloud === undefined || !cloud.view().loggedIn) {
      this.handleAuthLost();
      return 'stop';
    }
    try {
      await this.registerComputer();
    } catch (error) {
      if (isUnauthenticated(error)) {
        this.handleAuthLost();
        return 'stop';
      }
      this.lastError = error instanceof Error ? error.message : 'mobile relay reconnect failed';
      if (isPermanentFailure(error)) return 'stop';
      return 'retry';
    }
    this.authLost = false;
    this.lastError = '';
    return 'continue';
  }

  private closeRelay(): void {
    this.connected = false;
    this.closeSubscriptions();
    this.channel.reset();
  }

  private persistIntent(): void {
    this.intent = { version: 1, enabled: this.enabled };
    this.settings.set('mobile.relay', this.intent);
  }

  private readIntent(): MobileRelayIntent | null {
    try {
      const value = this.settings.get<unknown>('mobile.relay');
      if (value === null || typeof value !== 'object') return null;
      const record = value as Record<string, unknown>;
      return { version: 1, enabled: record.enabled === true };
    } catch {
      return null;
    }
  }

  async resetPairingKey(): Promise<MobilePairingResetResult> {
    const next: MobileIdentity = {
      ...this.identity,
      pairingKey: generateSecretKey(),
    };
    this.identity = next;
    this.settings.set('mobile.identity', next);
    this.closeSubscriptions();

    let allRevoked = false;
    let revokedDevices = 0;
    let revocationError = '';
    const cloud = this.options.cloud;
    if (cloud === undefined || !cloud.view().loggedIn) {
      revocationError = 'login required';
    } else {
      try {
        if (this.identity.computerId.length === 0) await this.registerComputer();
        const devices = await cloud.withSession((clients) =>
          clients.mobile.listPairedDevices({ computerId: this.numericComputerId() }),
        );
        const results = await Promise.allSettled(
          devices.devices.map((device) =>
            cloud.withSession((clients) =>
              clients.mobile.revokePairing({
                computerId: this.numericComputerId(),
                deviceId: device.deviceId,
              }),
            ),
          ),
        );
        revokedDevices = results.filter((result) => result.status === 'fulfilled').length;
        allRevoked = results.every((result) => result.status === 'fulfilled');
        const failure = results.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected',
        );
        if (failure !== undefined) {
          revocationError =
            failure.reason instanceof Error ? failure.reason.message : 'revoke pairing failed';
        }
      } catch (error) {
        revocationError = error instanceof Error ? error.message : 'revoke pairing failed';
      }
    }
    return {
      computerId: next.computerId,
      pairingKey: next.pairingKey,
      allRevoked,
      revokedDevices,
      revocationError,
    };
  }

  /**
   * 桌面端结束登录态前撤销本机全部手机配对。手机端下一次配对检查会失败，
   * 从而清除本地登录态并提示重新扫码；撤销失败不阻塞登出。
   */
  async revokePairedDevices(): Promise<void> {
    const cloud = this.options.cloud;
    if (cloud === undefined || !cloud.view().loggedIn) return;
    try {
      if (this.identity.computerId.length === 0) await this.registerComputer();
      const devices = await cloud.withSession((clients) =>
        clients.mobile.listPairedDevices({ computerId: this.numericComputerId() }),
      );
      await Promise.allSettled(
        devices.devices.map((device) =>
          cloud.withSession((clients) =>
            clients.mobile.revokePairing({
              computerId: this.numericComputerId(),
              deviceId: device.deviceId,
            }),
          ),
        ),
      );
    } catch {
      // Best effort: logout must proceed even when the server is unreachable.
    }
  }

  private handleRaw(bytes: Uint8Array): void {
    let decoded: ReturnType<typeof decodeFrame>;
    let connId: string;
    try {
      decoded = decodeFrame(bytes);
      if (decoded.route.kind !== 'request') return;
      connId = decoded.route.sourceConnId ?? '';
      if (connId.length === 0) return;
    } catch {
      return;
    }
    const generation = this.inboundGeneration;
    const previous = this.inboundQueues.get(connId) ?? Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(async () => {
        try {
          const plain = openRelayPayload(
            this.identity.pairingKey,
            decoded.sealed,
            this.identity.computerId,
            decoded.encoding,
          );
          const body = await decodeRelayPayload(decoded.encoding, plain, daemonRelayCodec);
          if (generation !== this.inboundGeneration) return;
          void this.respond(connId, decodeMobileRequest(body));
        } catch {
          // Invalid or superseded frames never reach business dispatch.
        }
      })
      .finally(() => {
        if (this.inboundQueues.get(connId) === task) this.inboundQueues.delete(connId);
      });
    this.inboundQueues.set(connId, task);
  }

  private async respond(connId: string, request: MobileRequest): Promise<void> {
    let response: MobileResponse;
    try {
      const result = await this.dispatch(connId, request);
      response = { kind: 'response', id: request.id, ok: true, result };
    } catch (error) {
      const failure = relayError(error);
      response = {
        kind: 'response',
        id: request.id,
        ok: false,
        error: failure.message,
        errorCode: failure.code,
      };
    }
    this.sendResponse(connId, request.method, response);
  }

  private sendWorkspaceTransferProgress(
    connId: string,
    sessionId: string,
    transferId: string,
    progress: WorkspaceUploadProgress,
  ): void {
    this.sendPush(connId, {
      kind: 'live_event',
      event: {
        sessionId,
        type: WORKSPACE_TRANSFER_PROGRESS_EVENT,
        payloadJson: JSON.stringify({
          transferId,
          received: progress.received,
          total: progress.total,
        }),
        createdAt: Date.now(),
      },
    });
  }

  private sendPush(connId: string, push: MobilePush): void {
    try {
      this.sendSealed(connId, 'push', encodeMobilePush(push));
    } catch {
      // Encoding failures drop the frame; the next change notice recovers it.
    }
  }

  private broadcastPush(push: MobilePush): void {
    try {
      this.sendSealedBroadcast(encodeMobilePush(push));
    } catch {
      // Encoding failures drop the broadcast; reconnect or the next change recovers it.
    }
  }

  private sendResponse(
    connId: string,
    method: MobileMethod,
    response: MobileResponse,
  ): void {
    const compress = method !== 'read_attachment';
    try {
      this.sendSealed(
        connId,
        'response',
        encodeMobileResponse(method, response),
        compress,
      );
    } catch {
      try {
        this.sendSealed(
          connId,
          'response',
          encodeMobileResponse(method, {
            kind: 'response',
            id: response.id,
            ok: false,
            error: 'mobile response encoding failed',
            errorCode: DaemonErrorCode.INTERNAL,
          }),
          compress,
        );
      } catch {
        // nothing else to send
      }
    }
  }

  private sendSealed(
    connId: string,
    kind: 'response' | 'push',
    plaintext: Uint8Array,
    compress = true,
  ): void {
    this.sealAndSend({ kind, targetConnId: connId }, plaintext, compress);
  }

  private sendSealedBroadcast(plaintext: Uint8Array): void {
    this.sealAndSend({ kind: 'push', targetRole: 'mobile' }, plaintext);
  }

  private sealAndSend(
    route: MobileFrameRoute,
    plaintext: Uint8Array,
    compress = true,
  ): void {
    void this.relaySender.send(route, plaintext, { compress });
  }
}
