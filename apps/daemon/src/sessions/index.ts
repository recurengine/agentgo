import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SessionWorker } from '@agentgo/agent-runtime';
import {
  isCommandShapedText,
  parseCommandIntent,
  type AgentCommandList,
  type CommandIntent,
} from '@agentgo/core/agent-command';
import type { EventEnvelope, LiveEventEnvelope } from '@agentgo/core/events';
import {
  buildCompactedTranscript,
  isSyntheticNoResponseLine,
  MIRRORED_LINE_TYPES,
  mergeTranscriptItem,
  renderTranscriptText,
  steeredUserLineUuid,
  type TranscriptItem,
} from '@agentgo/core/transcript';
import {
  PROMPT_SUGGESTION_EVENT,
  deriveSessionTitle,
  normalizeSessionTitle,
  transition,
  type PromptSuggestionPayload,
} from '@agentgo/core/session';
import { isRecord } from '@agentgo/core/json';
import { addTokenUsage, type TokenUsage } from '@agentgo/core/usage-stats';
import { isFileInboxProject, workspaceUnavailableMessage } from '@agentgo/core/projects';
import {
  nearestLowerEffort,
  type DesiredModel,
  type EffortLevel,
  type ModelAvailability,
  type ModelRef,
  type NativeAuthStatus,
  type SnapshotResolution,
  type TurnSnapshot,
} from '@agentgo/llm/model';
import type { MobileAiRecipient } from '@agentgo/core/mobile';
import { aiRecipient, changedRecipient, gatewayBaseUrl } from './ai-recipient.js';
import type { CredentialVault } from '@agentgo/core/credentials';
import {
  NATIVE_IMPORT_MAX_LINES,
  NATIVE_IMPORT_MAX_SOURCE_BYTES,
  type AgentCommandQuery,
  type AgentDescriptor,
  type AttachmentDelivery,
  type GatewayTurnInfo,
  type NativeContextResumeResult,
  type NativeImportPayload,
  type PlanApprovalOption,
  type PlanContextUsage,
  type ProviderRegistry,
  type SwitchResult,
  type TurnAttachmentInput,
} from '@agentgo/provider';
import type { GatewayTokenRecord, ModelGateway } from '@agentgo/llm/gateway';
import { safeRemoveWithin } from '../projects/path-safety.js';
import { ProjectRepository } from '../projects/project-repository.js';
import { pathAvailability } from '../projects/availability.js';
import { assertFileTaskPath, createFileWorkspace, fileTaskPath } from './file-inbox.js';
import { SessionGitInfoService, type WorkspaceGitInfo } from './git-info.js';
import type { SessionPreferenceField, SessionLaunchSettings, SessionPreferenceValues } from '@agentgo/core/session-preferences';
import { ProjectSessionPreferenceRepository } from '../projects/project-session-preferences.js';
import { resolveSessionLaunch, type LaunchModelOption } from './session-launch.js';
import { PromptSuggestionTracker } from './prompt-suggestions.js';
import {
  AttachmentStore,
  assertAttachmentCount,
  type AttachmentMeta,
} from '../attachments/index.js';
import type { DaemonDatabase } from '../store/index.js';
import {
  ensureStoreEpoch,
  EventRepository,
  PermissionRepository,
  ModelRequestRepository,
  NativeContextRepository,
  NativeTransferRepository,
  NativeTranscriptCursorRepository,
  PromptSuggestionRepository,
  SessionRepository,
  TurnRepository,
  UsageRepository,
  type NativeContextRecord,
  type SessionRecord,
  type TurnRecord,
} from '../store/index.js';
import { reconcileInterruptedTurns as reconcileInterruptedTurnsFromStore } from './recovery.js';
import { PlanApprovalTracker } from './plan-approval-tracker.js';
import type { PlanApprovalRecord, PlanApprovalStatus } from './plan-approval-state.js';
import type { NativeTranscriptLine } from '@agentgo/provider';
import {
  ProviderService,
  type AgentRouteContext,
  type ListedModel,
} from '../providers/service.js';
import {
  UsageStatsService,
  type UsageStatsQuery,
  type UsageStatsReply,
} from '../stats/index.js';
import { EventBus } from '../events/event-bus.js';
import { LocalWorkspaceAllocator } from '../workspaces/index.js';
import {
  renderAttachmentHint,
  selectAttachmentDelivery,
} from './attachment-delivery.js';
import { DaemonError, LiveSubscriptionLaggedError } from '../errors.js';
import { knownAgent } from '../agents/catalog.js';
import type { AgentModelProbe } from '../agents/models.js';
import { establishesNativeContext, hasConversationContent } from './context-handoff.js';
import { NativeContextCoordinator, type NativeTurnPlan } from './native-context.js';
import { NativeTranscriptTailer } from './native-tailer.js';
import { DaemonLineSynthesizer } from './line-synthesis.js';
import {
  acceptedUserLineUuid,
  isPureNativePromptEntry,
  renderAcceptedUserContent,
} from './accepted-user-line.js';
import { toProtoSessionJson, type NativeContextSummary } from '../proto.js';

export { DaemonError, LiveSubscriptionLaggedError } from '../errors.js';
export type { DaemonErrorKind } from '../errors.js';

const PURGE_BATCH_SIZE = 50;

interface ActiveTurn {
  turn: TurnRecord;
  endpointConsent?: GatewayTokenRecord['endpointConsent'];
  cancelRequested: boolean;
  finalized: boolean;
  transcript: TranscriptItem[];
  itemsById: Map<string, TranscriptItem>;
  openAgentMessageId: string | null;
  originalInput: string;
  agentId: string;
  provider: string;
  /** Native-context plan frozen for this turn; undefined for text-only agents. */
  plan?: NativeTurnPlan;
  /** Pending history this turn intentionally did not deliver. */
  deferred?: { fromSeq: number; throughSeq: number };
  /** The adapter bound a different native session than the plan expected. */
  rebound?: boolean;
  /** The active turn was started by a slash command. */
  commandTurn: boolean;
  /** Accepted steering messages, keyed by clientMessageId. */
  steerAccepted: Map<string, { turnId: string; messageId: string }>;
  /** Serializes steering within this turn. */
  steerChain: Promise<void>;
  /** Live mode applied to subsequent requests in this turn. */
  liveMode?: string;
  /** Live model applied to subsequent requests in this turn. */
  liveModelRef?: ModelRef;
  /** Live effort applied to subsequent requests in this turn. */
  liveEffort?: EffortLevel;
  /** True while this turn is being replaced by a restart-switch continuation. */
  restarting?: boolean;
  /** True when the turn is an internal restart continuation (no user row). */
  continuation?: boolean;
  /** Plan text captured from a post-turn adapter during this turn. */
  proposedPlan?: { text: string; contextUsage?: PlanContextUsage };
  /** Turn starts a fresh native context (Codex fresh plan implementation). */
  freshNativeContext?: boolean;
  /** Item ids already represented by durable lines for this turn. */
  durableItemIds: Set<string>;
  /** Stops listening for durable lines of this turn. */
  stopDurableTracking: () => void;
}

function isTerminalItemStatus(status: TranscriptItem['status']): boolean {
  return status === 'completed' || status === 'failed' || status === 'canceled';
}

/** Item ids that a durable line can represent, mirroring TranscriptBuilder ids. */
function collectDurableItemIds(payload: unknown, ids: Set<string>): void {
  if (!isRecord(payload)) return;
  if (typeof payload.agentgoItemId === 'string' && payload.agentgoItemId.length > 0) {
    ids.add(payload.agentgoItemId);
  }
  const message = payload.message;
  if (!isRecord(message) || !Array.isArray(message.content)) return;
  for (const block of message.content) {
    if (!isRecord(block)) continue;
    if (
      (block.type === 'tool_use' ||
        block.type === 'server_tool_use' ||
        block.type === 'mcp_tool_use') &&
      typeof block.id === 'string' &&
      block.id.length > 0
    ) {
      ids.add(block.id);
    }
    if (block.type === 'tool_result') {
      const id =
        typeof block.tool_use_id === 'string' && block.tool_use_id.length > 0
          ? block.tool_use_id
          : typeof block.id === 'string' && block.id.length > 0
            ? block.id
            : undefined;
      if (id !== undefined) ids.add(id);
    }
  }
}

export type SessionSwitchEffectiveAt = 'current_turn' | 'next_turn';
export type SessionSwitchStrategy = 'live' | 'restart' | 'none';

export interface SessionSwitchReply {
  effortAdjusted?: boolean;
  effectiveAt: SessionSwitchEffectiveAt;
  strategy: SessionSwitchStrategy;
  turnId?: string;
}

type SwitchReason = 'user' | 'auto_fallback';

interface SwitchTarget {
  aiRecipientId?: string;
  mode?: string;
  modelRef?: ModelRef;
  effort?: EffortLevel;
  effortAdjusted?: boolean;
  credentialRef?: string | null;
  reason?: SwitchReason;
}

export interface SetSessionModelOptions {
  aiRecipientId?: string;
  /** 客户端因当前模型不可见/未登录而自动回退时标记。 */
  autoFallback?: boolean;
}

interface RestartWaiter {
  resolve(reply: SessionSwitchReply): void;
  reject(error: unknown): void;
}

interface RestartState {
  target: SwitchTarget;
  waiters: RestartWaiter[];
  running: boolean;
}

interface PendingPermission {
  resolve(allow: boolean): void;
}

interface PendingPlanApproval {
  record: PlanApprovalRecord;
  /** Resolves the in-turn block; absent for post-turn approvals. */
  settle?: (result: SwitchResult) => void;
  /** Shared in-flight response so concurrent duplicate calls are idempotent. */
  responding?: Promise<PlanApprovalReply>;
}

export interface PlanApprovalReply {
  accepted: boolean;
  turnId: string;
  error?: string;
}

interface PreparedCommandQuery {
  query: AgentCommandQuery;
  /** Revokes a gateway probe token minted for this query, when present. */
  release?: () => void;
  /** Answer from adapter caches only; never start a probe. */
  cachedOnly?: boolean;
  /** Reason-mapped degradation when the route cannot be probed. */
  degraded?: { code: string; detail: string };
}

function withCommandTimeout(
  request: Promise<AgentCommandList>,
  timeout: number,
): Promise<AgentCommandList> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<AgentCommandList>((resolve) => {
    timer = setTimeout(
      () => resolve({ commands: [], state: 'unavailable', code: 'command_probe_timeout' }),
      timeout,
    );
    timer.unref?.();
  });
  return Promise.race([request, timeoutPromise]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

const DEFAULT_EVENT_PAGE_SIZE = 500;
const MAX_EVENT_PAGE_SIZE = 1000;
const LIVE_SUBSCRIPTION_MAX_EVENTS = 1024;
const LIVE_SUBSCRIPTION_MAX_BYTES = 8 * 1024 * 1024;

interface QueuedLiveEvent {
  event: LiveEventEnvelope;
  bytes: number;
}

/** Approximate heap retained by a live event, capped at the queue budget. */
function estimateLiveEventBytes(event: LiveEventEnvelope, limit: number): number {
  let bytes = 0;
  const seen = new WeakSet<object>();
  const pending: unknown[] = [event];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === 'string') {
      bytes += value.length * 2;
    } else if (typeof value === 'number' || typeof value === 'bigint') {
      bytes += 8;
    } else if (typeof value === 'boolean') {
      bytes += 4;
    } else if (value !== null && typeof value === 'object') {
      if (seen.has(value)) continue;
      seen.add(value);
      if (ArrayBuffer.isView(value)) {
        bytes += value.byteLength;
      } else {
        bytes += 24;
        const entries = Array.isArray(value) ? value : Object.entries(value);
        for (const entry of entries) {
          if (!Array.isArray(value)) bytes += 16;
          pending.push(entry);
        }
      }
    }
    if (bytes >= limit) return limit;
  }
  return bytes;
}

export interface SessionManagerOptions {
  home: string;
  db: DaemonDatabase;
  registry: ProviderRegistry;
  vault: CredentialVault;
  now?: () => number;
  /** Native CLI login state for local sessions. Failures must not block. */
  nativeAuth?: (agentId: string) => Promise<NativeAuthStatus>;
  /** Official CLI model catalog probe for local sessions. */
  officialModels?: AgentModelProbe;
  /** Session Git info probes; defaults to the real Git implementation. */
  gitInfo?: SessionGitInfoService;
}

export interface SessionDeletionHandle {
  readonly sessionIds: readonly string[];
  closeWorkers(): Promise<string[]>;
  releaseLiveResources(): Promise<string[]>;
  /**
   * Delete the session database rows and in-memory state. `removeFiles`
   * defaults to true; retention cleanup passes false to keep workspaces,
   * attachments and agent-native files on disk.
   */
  purge(options?: { removeFiles?: boolean }): Promise<{
    deletedSessionIds: string[];
    warnings: string[];
  }>;
  cancel(): void;
}

/** One session catalog change: a snapshot or a deletion tombstone. */
export interface SessionCatalogChange {
  sessionId: string;
  changedAt: number;
  session?: SessionRecord;
  deletedAt?: number;
}

export interface SessionCatalogChanges {
  changes: SessionCatalogChange[];
  hasMore: boolean;
  nextUpdatedAt?: number;
  nextSessionId?: string;
  storeEpoch: string;
}

function countLines(content: string): number {
  if (content === '') return 0;
  let lines = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (content.charCodeAt(index) === 10) lines += 1;
  }
  return content.endsWith('\n') ? lines : lines + 1;
}

const GATEWAY_SUGGESTION_REVOKE_DELAY_MS = 4_000;

export interface SessionSummary {
  running: number;
  pending: number;
}

export interface ImportNativeSessionInput {
  agentId: string;
  payload: NativeImportPayload;
  project?: { projectId: string; projectPath: string };
}

export interface ImportNativeSessionResult {
  session: SessionRecord;
  created: boolean;
}

/** Metadata-only native context summary sent with session views. */
export class SessionManager {
  private readonly home: string;
  private readonly db: DaemonDatabase;
  private readonly sessions: SessionRepository;
  private readonly turns: TurnRepository;
  private readonly usages: UsageRepository;
  private readonly events: EventRepository;
  private readonly permissions: PermissionRepository;
  private readonly planApprovals: PlanApprovalTracker;
  private readonly modelRequests: ModelRequestRepository;
  private readonly projectPreferences: ProjectSessionPreferenceRepository;
  private readonly nativeContexts: NativeContextRepository;
  private readonly nativeTransfers: NativeTransferRepository;
  private readonly nativeCursors: NativeTranscriptCursorRepository;
  private readonly nativeContext: NativeContextCoordinator;
  private readonly nativeTailer: NativeTranscriptTailer;
  private readonly workspaces: LocalWorkspaceAllocator;
  readonly providers: ProviderService;
  private readonly usageStats: UsageStatsService;
  private readonly gitInfo: SessionGitInfoService;
  private readonly bus = new EventBus();
  private readonly promptSuggestions: PromptSuggestionTracker;
  private readonly workers = new Map<string, SessionWorker>();
  /** In-flight worker opens keyed by session|agent. */
  private readonly workerOpens = new Map<string, Promise<SessionWorker>>();
  /**
   * Workers that completed at least one turn. A worker outside this set has no
   * established native context (new session, agent switch, failed
   * turn, daemon restart), so its first turn must receive the durable transcript.
   */
  private readonly establishedWorkers = new WeakSet<SessionWorker>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly pendingPlanApprovals = new Map<string, PendingPlanApproval>();
  private readonly restartStates = new Map<string, RestartState>();
  /**
   * Turn ids created as internal continuations (restart switch, plan
   * implementation). Their synthetic prompt must never surface as a durable
   * user line, even when the native transcript is tailed after the turn has
   * finalized and the active turn is gone.
   */
  private readonly continuationTurns = new Map<string, Set<string>>();
  private readonly deletingSessions = new Set<string>();
  private readonly startingTurnClaims = new Map<
    string,
    {
      clientTurnId: string;
      promise: Promise<{ turn: TurnRecord; resolution: SnapshotResolution }>;
    }
  >();
  /** Tail of the per-session mutation queue; full-row saves must not overlap. */
  private readonly sessionWriteLocks = new Map<string, Promise<unknown>>();
  /** In-flight native session imports keyed by agent:nativeSessionId. */
  private readonly importLocks = new Map<string, Promise<unknown>>();
  /** In-flight command-catalog requests keyed by session|agent. */
  private readonly commandRequests = new Map<string, Promise<AgentCommandList>>();
  /** Line synthesizers for adapters without a native session store. */
  private readonly synthesizers = new Map<string, DaemonLineSynthesizer>();
  /** Session-scoped image attachment store. */
  readonly attachments: AttachmentStore;
  private readonly now: () => number;
  private readonly storeEpochValue: string;
  private lastCatalogAt: number;
  private gateway: ModelGateway | null = null;
  /** Gateway turn tokens kept briefly after completion for a late suggestion request. */
  private readonly gatewayRevokeTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly options: SessionManagerOptions) {
    this.home = options.home;
    this.db = options.db;
    this.promptSuggestions = new PromptSuggestionTracker({
      isEligible: (sessionId, turnId) => this.promptSuggestionEligible(sessionId, turnId),
      publish: (sessionId, payload: PromptSuggestionPayload) =>
        this.publishLive(sessionId, PROMPT_SUGGESTION_EVENT, payload, payload.turnId),
      store: new PromptSuggestionRepository(options.db),
      now: options.now ?? Date.now,
    });
    this.sessions = new SessionRepository(options.db);
    this.turns = new TurnRepository(options.db);
    this.usages = new UsageRepository(options.db);
    this.events = new EventRepository(options.db);
    this.permissions = new PermissionRepository(options.db);
    this.planApprovals = new PlanApprovalTracker(this.events);
    this.modelRequests = new ModelRequestRepository(options.db);
    this.projectPreferences = new ProjectSessionPreferenceRepository(options.db);
    this.gitInfo = options.gitInfo ?? new SessionGitInfoService();
    this.now = options.now ?? Date.now;
    this.storeEpochValue = ensureStoreEpoch(options.db);
    this.lastCatalogAt = Math.max(
      this.sessions.maxUpdatedAt(),
      this.sessions.maxTombstoneAt(),
    );
    this.attachments = new AttachmentStore(options.home, this.now);
    this.nativeContexts = new NativeContextRepository(options.db);
    this.nativeTransfers = new NativeTransferRepository(options.db);
    this.nativeCursors = new NativeTranscriptCursorRepository(options.db);
    this.nativeContext = new NativeContextCoordinator({
      events: this.events,
      nativeContexts: this.nativeContexts,
      transfers: this.nativeTransfers,
      now: this.now,
      emitDurable: (sessionId, type, payload, turnId) =>
        this.emitDurable(sessionId, type, payload, turnId),
    });
    this.nativeTailer = new NativeTranscriptTailer({
      events: this.events,
      cursors: this.nativeCursors,
      now: this.now,
      publishDurable: (event) => this.bus.publishDurable(event),
    });
    this.workspaces = new LocalWorkspaceAllocator(options.home);
    this.providers = new ProviderService(
      options.db,
      options.vault,
      this.now,
      options.officialModels,
    );
    this.usageStats = new UsageStatsService({
      db: options.db,
      agentName: (agentId) =>
        this.options.registry.list().find((agent) => agent.id === agentId)?.name ?? agentId,
      providerName: (providerId) =>
        this.providers.catalog().find((provider) => provider.providerId === providerId)?.name ??
        providerId,
    });
  }

  getUsageStats(query: UsageStatsQuery): UsageStatsReply {
    return this.usageStats.query(query);
  }

  async createFileSession(
    osHome: string,
    agentId: string,
    clientRequestId: string,
  ): Promise<SessionRecord> {
    this.describeAgent(agentId);
    const projectPath = await fileTaskPath(osHome, clientRequestId);
    // The indexed workspace path is the persistent retry key. Serialize before
    // the row exists, including while createSession opens its first worker.
    return this.withSessionLock('file:' + projectPath, async () => {
      const projects = new ProjectRepository(this.db);
      const root = dirname(projectPath);
      const [existing] = this.sessions.listByWorkspacePaths([projectPath]);
      if (existing !== undefined) {
        const project = projects.getByPath(root);
        if (
          project === null ||
          !isFileInboxProject(project) ||
          existing.projectId !== project.id ||
          existing.agentId !== agentId
        ) {
          throw new DaemonError('failed_precondition', 'file task does not match this session');
        }
        await assertFileTaskPath(projectPath);
        return this.getSession(existing.id);
      }
      return createFileWorkspace(projectPath, () => {
        const projectId = projects.ensureFileInbox(root, this.now());
        return this.createSession(agentId, undefined, undefined, { projectId, projectPath });
      });
    });
  }

  async createSession(
    agentId: string,
    modelRef?: ModelRef,
    effort?: EffortLevel,
    project?: {
      projectId?: string;
      projectPath: string;
      gitBaseBranch?: string;
      gitBaseOid?: string;
    },
    mode?: string,
  ): Promise<SessionRecord> {
    let descriptor;
    try {
      descriptor = this.options.registry.describe(agentId);
    } catch {
      throw new DaemonError('invalid_argument', `unknown agent: ${agentId}`);
    }
    const desiredMode = this.initialModeFor(descriptor, mode);
    const now = this.now();
    const route = await this.routeContextFor(descriptor.id);
    let desired: DesiredModel;
    let availability: ModelAvailability;
    if (modelRef === undefined) {
      // Session creation must not be gated by model availability: resolve an
      // available default when possible, otherwise keep the static default
      // (possibly unavailable) and let the send gate reject turns.
      const resolved = await this.providers.resolveImplicitDefault(
        descriptor.id,
        route,
        effort,
      );
      desired = {
        modelRef: resolved.modelRef,
        effort: resolved.effort,
        source: 'default',
        updatedAt: now,
      };
      availability = resolved.availability;
    } else {
      desired = {
        modelRef,
        effort: effort ?? 'medium',
        source: 'user',
        updatedAt: now,
      };
      const result = await this.providers.availabilityFor(
        descriptor.id,
        modelRef,
        route,
      );
      if (result.availability.state === 'unavailable') {
        throw new DaemonError(
          'failed_precondition',
          `model unavailable: ${result.availability.reasons.join(',')}`,
        );
      }
      availability = result.availability;
    }
    const changeAt = this.nextChangeTime();
    const session: SessionRecord = {
      id: '',
      agentId: descriptor.id,
      status: 'completed',
      title: '',
      activeTurnId: null,
      createdAt: now,
      updatedAt: changeAt,
      lastUserMessageAt: now,
      endedAt: null,
      desiredModel: desired.modelRef,
      desiredEffort: desired.effort,
      ...(desiredMode === undefined ? {} : { desiredMode }),
      desiredSource: desired.source,
      desiredAt: desired.updatedAt,
      credentialRef: this.providers.credentialRefFor(
        desired.modelRef,
        availability,
      ),
      ...(project === undefined
        ? {}
        : {
            ...(project.projectId === undefined ? {} : { projectId: project.projectId }),
            projectPath: project.projectPath,
            ...(project.gitBaseBranch === undefined
              ? {}
              : { gitBaseBranch: project.gitBaseBranch }),
            ...(project.gitBaseOid === undefined ? {} : { gitBaseOid: project.gitBaseOid }),
          }),
    };
    const sessionId = this.sessions.create(session);
    session.id = sessionId;
    try {
      await this.ensureWorker(session);
    } catch (error) {
      this.sessions.delete(sessionId);
      throw error;
    }
    this.emitDurable(sessionId, 'session.created', { session });
    this.bus.publishCatalog();
    return session;
  }

  /**
   * Materialize one provider-native session as an AgentGo session: copy the
   * full history into durable rows and record the source session as ledger
   * provenance. The original CLI session is never resumed or written: the
   * first turn plans a full seed, creates a fresh native session and rebinds
   * the ledger to it, leaving the source free for the CLI to keep using.
   */
  async importNativeSession(input: ImportNativeSessionInput): Promise<ImportNativeSessionResult> {
    const descriptor = this.describeAgent(input.agentId);
    const nativeSessionId = input.payload.nativeSessionId;
    if (nativeSessionId === '') {
      throw new DaemonError('invalid_argument', 'native session id is required');
    }
    const lockKey = `${input.agentId}:${nativeSessionId}`;
    return this.withImportLock(lockKey, async () => {
      const existing = this.nativeContexts.findByNativeSessionId(
        input.agentId,
        'native',
        nativeSessionId,
      );
      if (existing !== null) {
        const session = this.sessions.get(existing.sessionId);
        if (session !== null) return { session, created: false };
      }

      const now = this.now();
      const changeAt = this.nextChangeTime();
      const desired = this.providers.defaultDesiredModel(descriptor.id);
      const desiredMode = this.initialModeFor(descriptor, undefined);
      const createdAt = this.importTime(input.payload.createdAt, now, now);
      const lastUserMessageAt = this.importTime(
        input.payload.lastUserMessageAt,
        createdAt,
        now,
      );
      const session: SessionRecord = {
        id: '',
        agentId: descriptor.id,
        status: 'completed',
        title: normalizeSessionTitle(input.payload.title),
        activeTurnId: null,
        createdAt,
        updatedAt: changeAt,
        lastUserMessageAt,
        endedAt: null,
        desiredModel: desired.modelRef,
        desiredEffort: desired.effort,
        ...(desiredMode === undefined ? {} : { desiredMode }),
        desiredSource: 'default',
        desiredAt: desired.updatedAt,
        ...(input.project === undefined
          ? {}
          : {
              projectId: input.project.projectId,
              projectPath: input.project.projectPath,
            }),
      };
      session.id = this.sessions.create(session);
      try {
        this.emitDurable(session.id, 'session.created', { session });
        const files = input.payload.files ?? [];
        if (files.length > 0) {
          let totalBytes = 0;
          let totalLines = 0;
          for (const file of files) {
            let size = 0;
            let content = '';
            try {
              size = statSync(file.path).size;
              if (size > NATIVE_IMPORT_MAX_SOURCE_BYTES) {
                throw new DaemonError('failed_precondition', 'session_too_large');
              }
              content = readFileSync(file.path, 'utf8');
            } catch (error) {
              if (error instanceof DaemonError) throw error;
              throw new DaemonError(
                'failed_precondition',
                `native transcript is unavailable: ${file.path}`,
              );
            }
            totalBytes += size;
            totalLines += countLines(content);
            if (
              totalBytes > NATIVE_IMPORT_MAX_SOURCE_BYTES ||
              totalLines > NATIVE_IMPORT_MAX_LINES
            ) {
              throw new DaemonError('failed_precondition', 'session_too_large');
            }
          }
          try {
            this.nativeTailer.drain({
              session,
              files,
              route: 'native',
            });
          } catch (error) {
            throw new DaemonError(
              'internal',
              `cannot import native transcript: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        } else {
          const lines = (input.payload.lines ?? []).filter((line) =>
            MIRRORED_LINE_TYPES.has(line.entry.type),
          );
          if (lines.length > NATIVE_IMPORT_MAX_LINES) {
            throw new DaemonError('failed_precondition', 'session_too_large');
          }
          const envelopes = this.events.appendLines(
            lines.map((line) => ({
              sessionId: session.id,
              nativeSessionId:
                line.nativeSessionId === '' ? nativeSessionId : line.nativeSessionId,
              ...(line.subpath === undefined ? {} : { subpath: line.subpath }),
              provider: line.provider,
              entry: line.entry,
              createdAt: line.createdAt ?? now,
            })),
          );
          for (const envelope of envelopes) this.bus.publishDurable(envelope);
        }

        this.nativeContexts.upsert({
          sessionId: session.id,
          agentId: descriptor.id,
          route: 'native',
          kind: input.payload.kind,
          sourceNativeSessionId: nativeSessionId,
          agentVersion: input.payload.agentVersion ?? '',
          storageRoot: input.payload.storageRoot,
          workspacePath: input.payload.workspacePath,
          state: 'empty',
          coveredThroughSeq: 0,
          createdAt: now,
          updatedAt: now,
        });
        this.bus.publishCatalog();
        return { session, created: true };
      } catch (error) {
        this.events.deleteForSession(session.id);
        this.nativeCursors.deleteForSession(session.id);
        this.nativeContexts.deleteForSession(session.id);
        this.sessions.delete(session.id);
        throw error;
      }
    });
  }

  private describeAgent(agentId: string): AgentDescriptor {
    try {
      return this.options.registry.describe(agentId);
    } catch {
      throw new DaemonError('invalid_argument', `unknown agent: ${agentId}`);
    }
  }

  private importTime(value: number, fallback: number, now: number): number {
    if (!Number.isFinite(value) || value <= 0) return fallback;
    return Math.min(Math.trunc(value), now);
  }

  private async withImportLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.importLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => gate);
    this.importLocks.set(key, tail);
    await previous.catch(() => undefined);
    try {
      return await run();
    } finally {
      release();
      if (this.importLocks.get(key) === tail) this.importLocks.delete(key);
    }
  }

  attachGateway(gateway: ModelGateway): void {
    this.gateway = gateway;
  }

  /**
   * Register a per-turn gateway token. Used by real turns and by command
   * probes (which pass a short TTL and revoke it after the probe settles).
   */
  private registerGatewayTurn(
    session: SessionRecord,
    turnId: string,
    snapshot: TurnSnapshot,
    ttl?: number,
    endpointConsent?: GatewayTokenRecord['endpointConsent'],
  ): GatewayTurnInfo {
    if (this.gateway === null) {
      throw new DaemonError('failed_precondition', 'model gateway is not available');
    }
    const descriptor = this.options.registry.describe(session.agentId);
    if (descriptor.inboundProtocol === 'fake_jsonl') {
      throw new DaemonError('failed_precondition', 'agent does not support gateway routing');
    }
    const token = randomBytes(32).toString('hex');
    this.gateway.registerTurn({
      token,
      sessionId: session.id,
      turnId,
      agentId: session.agentId,
      allowedModelRefs: [snapshot.modelRef],
      credentialRef: session.credentialRef ?? null,
      snapshot,
      ...(ttl === undefined ? {} : { ttl }),
      ...(endpointConsent === undefined ? {} : { endpointConsent }),
    });
    return {
      url: this.gateway.url,
      token,
      inboundProtocol: descriptor.inboundProtocol,
    };
  }

  listAgents() {
    return this.options.registry.list();
  }

  async listModels(agentId: string): Promise<ListedModel[]> {
    return this.providers.listModels(agentId, await this.routeContextFor(agentId));
  }

  async listProviderDefaults(agentId: string) {
    return this.providers.providerDefaults(agentId);
  }

  /** Drop cached CLI model catalogs after install/upgrade/detection. */
  invalidateModelCatalog(agentId?: string): void {
    this.options.officialModels?.invalidate(agentId);
    this.providers.invalidateOfficialCatalog(agentId);
  }

  private gatewayRoutingFor(agentId: string): boolean {
    try {
      const descriptor = this.options.registry.describe(agentId);
      if (descriptor.gatewayRouting !== undefined) return descriptor.gatewayRouting;
    } catch {
      // Unregistered agents (for example during model listing) fall back to
      // the static capability table below.
    }
    return knownAgent(agentId)?.gatewayRouting === true;
  }

  private async routeContextFor(agentId: string): Promise<AgentRouteContext> {
    const gatewayRouting = this.gatewayRoutingFor(agentId);
    if (this.options.nativeAuth === undefined) {
      return { gatewayRouting, nativeAuth: 'unknown' };
    }
    try {
      return {
        gatewayRouting,
        nativeAuth: await this.options.nativeAuth(agentId),
      };
    } catch {
      return { gatewayRouting, nativeAuth: 'unknown' };
    }
  }

  listSessions() {
    return this.sessions.list();
  }

  listProjectSessions(projectId: string) {
    return this.sessions.listByProject(projectId);
  }

  /** 会话列表按 (updated_at, id) 降序分页，单页有界。 */
  listSessionsPage(input: {
    beforeUpdatedAt?: number;
    beforeSessionId?: string;
    limit?: number;
  }): {
    sessions: SessionRecord[];
    hasMore: boolean;
    nextUpdatedAt?: number;
    nextSessionId?: string;
  } {
    const limit = Math.max(1, Math.min(input.limit ?? 100, 500));
    const rows = this.sessions.listPage(
      limit + 1,
      input.beforeUpdatedAt,
      input.beforeSessionId,
    );
    const hasMore = rows.length > limit;
    const sessions = hasMore ? rows.slice(0, limit) : rows;
    const last = sessions.at(-1);
    return {
      sessions,
      hasMore,
      ...(hasMore && last !== undefined
        ? { nextUpdatedAt: last.updatedAt, nextSessionId: last.id }
        : {}),
    };
  }

  /** Git 工作区信息按 workspace+基线去重；失败只表现为缺少信息。 */
  sessionGitInfos(
    sessions: readonly SessionRecord[],
  ): Promise<Map<string, WorkspaceGitInfo>> {
    const paths = [
      ...new Set(
        sessions.flatMap((session) =>
          session.projectPath === undefined ? [] : [session.projectPath],
        ),
      ),
    ];
    const workspaceSessions = this.sessions.listByWorkspacePaths(paths);
    return this.gitInfo.infosFor(sessions, workspaceSessions);
  }

  sessionCount(projectId: string): number {
    return this.sessions.countByProject(projectId);
  }

  projectSessionCounts(): Map<string, number> {
    return this.sessions.countsByProject();
  }

  lastSeq(sessionId: string): number {
    return this.events.lastSeq(sessionId);
  }

  lastSeqs(sessionIds: readonly string[]): Map<string, number> {
    return this.events.lastSeqFor(sessionIds);
  }

  workspacePathFor(sessionId: string): string {
    const session = this.getSession(sessionId);
    return session.projectPath ?? join(this.home, 'workspaces', session.id);
  }

  getSession(sessionId: string): SessionRecord {
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const active = this.activeTurns.get(sessionId);
    return active === undefined ? session : { ...session, activeTurnId: active.turn.id };
  }

  /** Metadata-only native context summary for the current Agent. */
  nativeContextInfo(sessionId: string): NativeContextSummary | undefined {
    const session = this.sessions.get(sessionId);
    if (session === null) return undefined;
    const ledger = this.nativeContexts.get({
      sessionId,
      agentId: session.agentId,
      route: this.nativeContext.routeFor(sessionId),
    });
    if (ledger === null) return undefined;
    return {
      agentId: ledger.agentId,
      route: ledger.route,
      state: ledger.state,
      coveredThroughSeq: ledger.coveredThroughSeq,
    };
  }

  /** Batch form of `nativeContextInfo`, one query for the whole list. */
  nativeContextInfos(
    sessions: readonly SessionRecord[],
  ): Map<string, NativeContextSummary> {
    const result = new Map<string, NativeContextSummary>();
    if (sessions.length === 0) return result;
    const records = this.nativeContexts.listForSessions(sessions.map((session) => session.id));
    const byKey = new Map(
      records.map((record) => [
        `${record.sessionId}|${record.agentId}|${record.route}`,
        record,
      ]),
    );
    for (const session of sessions) {
      const route = this.nativeContext.routeFor(session.id);
      const record = byKey.get(`${session.id}|${session.agentId}|${route}`);
      if (record === undefined) continue;
      result.set(session.id, {
        agentId: record.agentId,
        route: record.route,
        state: record.state,
        coveredThroughSeq: record.coveredThroughSeq,
      });
    }
    return result;
  }

  async listCommands(sessionId: string, refresh = false): Promise<AgentCommandList> {
    const session = this.sessions.get(sessionId);
    if (session === null) {
      throw new DaemonError('not_found', `session not found: ${sessionId}`);
    }
    if (session.status === 'ended') {
      return { commands: [], state: 'unavailable', code: 'session_ended' };
    }
    const key = `${session.id}|${session.agentId}`;
    const existing = this.commandRequests.get(key);
    if (existing !== undefined) return existing;
    const request = this.loadCommands(session, refresh).finally(() => {
      this.commandRequests.delete(key);
    });
    this.commandRequests.set(key, request);
    return request;
  }

  private async loadCommands(
    session: SessionRecord,
    refresh: boolean,
  ): Promise<AgentCommandList> {
    const worker = this.workers.get(session.id);
    if (session.status !== 'completed') {
      if (worker === undefined) {
        return { commands: [], state: 'unavailable', code: 'turn_running' };
      }
      try {
        const prepared = await this.commandQuery(session, false);
        try {
          return await worker.listCommands({
            ...prepared.query,
            cachedOnly: true,
          });
        } finally {
          prepared.release?.();
        }
      } catch (error) {
        return {
          commands: [],
          state: 'error',
          code: 'probe_failed',
          detail: error instanceof Error ? error.message : 'command probe failed',
        };
      }
    }
    let activeWorker = worker;
    try {
      activeWorker ??= await this.ensureWorker(session);
    } catch (error) {
      return {
        commands: [],
        state: 'unavailable',
        code: 'worker_unavailable',
        detail: error instanceof Error ? error.message : 'session worker unavailable',
      };
    }
    let prepared: PreparedCommandQuery;
    try {
      prepared = await this.commandQuery(session, true);
    } catch (error) {
      return {
        commands: [],
        state: 'error',
        code: 'probe_failed',
        detail: error instanceof Error ? error.message : 'command probe failed',
      };
    }
    try {
      const result = await withCommandTimeout(
        activeWorker.listCommands({
          ...prepared.query,
          ...(prepared.cachedOnly === true ? { cachedOnly: true } : {}),
          refresh: prepared.cachedOnly === true ? false : refresh,
        }),
        15_000,
      );
      // When the route cannot be probed, prefer a real turn cache but explain
      // the actual blocker instead of a misleading adapter code.
      if (prepared.degraded !== undefined && result.state !== 'ready') {
        return { commands: [], state: 'unavailable', ...prepared.degraded };
      }
      return result;
    } catch (error) {
      return {
        commands: [],
        state: 'error',
        code: 'probe_failed',
        detail: error instanceof Error ? error.message : 'command probe failed',
      };
    } finally {
      prepared.release?.();
    }
  }

  /**
   * Build the command-catalog query for a session. Route resolution must not
   * depend on the send gate: a catalog is useful even when the model cannot
   * accept a turn, and adapters may still serve a cache populated by earlier
   * turns. Gateway probes carry a short-lived, probe-only gateway token so the
   * CLI can initialize without a native login.
   */
  private async commandQuery(
    session: SessionRecord,
    resolveRoute: boolean,
  ): Promise<PreparedCommandQuery> {
    const desired = this.desiredFromSession(session);
    const descriptor = this.options.registry.describe(session.agentId);
    const mode = this.resolveMode(session, descriptor);
    const base: AgentCommandQuery = {
      modelRef: desired.modelRef,
      effort: desired.effort,
      ...(mode === undefined ? {} : { mode }),
    };
    if (!resolveRoute) return { query: base };
    const routeContext = await this.routeContextFor(session.agentId);
    const probeTurnId = `command-probe-${randomUUID()}`;
    try {
      const resolved = await this.providers.resolveForTurn({
        agentId: session.agentId,
        turnId: probeTurnId,
      desired,
      route: routeContext,
    });
    if (resolved.snapshot.route !== 'gateway') {
        return { query: { ...base, route: resolved.snapshot.route } };
      }
      if (this.gateway === null) {
        return { query: { ...base, route: 'gateway' } };
      }
      const gateway = this.registerGatewayTurn(
        session,
        probeTurnId,
        resolved.snapshot,
        60_000,
      );
      return {
        query: { ...base, route: 'gateway', gateway },
        release: () => this.gateway?.revokeTurn(probeTurnId),
      };
    } catch {
      // Only the route is needed here. Model unavailability (login gate,
      // missing credential, retired model) must not fail the whole catalog.
      try {
        const { availability } = await this.providers.availabilityFor(
          session.agentId,
          desired.modelRef,
          routeContext,
        );
        if (availability.state === 'unavailable' && availability.route === 'gateway') {
          return {
            query: { ...base, route: 'gateway' },
            degraded: {
              code: 'model_unavailable',
              detail: availability.reasons.join(','),
            },
          };
        }
        return { query: { ...base, route: availability.route } };
      } catch {
        // Unknown/retired model: there is no safe route to probe. Answer from
        // the adapter cache only and report the real reason.
        return {
          query: base,
          cachedOnly: true,
          degraded: { code: 'model_retired', detail: 'model_retired' },
        };
      }
    }
  }

  /**
   * Serialize session mutations. Callers read, await provider/worker work and
   * then save the whole session row; without this queue a later operation can
   * resurrect fields written by an earlier one. The lock is held only for the
   * operation itself, never for the lifetime of a turn.
   */
  private withSessionLock<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const previous = this.sessionWriteLocks.get(sessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(run);
    this.sessionWriteLocks.set(sessionId, next);
    return next.finally(() => {
      if (this.sessionWriteLocks.get(sessionId) === next) {
        this.sessionWriteLocks.delete(sessionId);
      }
    });
  }

  private describeRecipient(session: SessionRecord, snapshot: TurnSnapshot): MobileAiRecipient {
    return aiRecipient(session.id, session.agentId, snapshot, this.providers.getProvider(snapshot.modelRef.providerId));
  }

  private activeRecipient(sessionId: string, expected?: string): MobileAiRecipient {
    const active = this.activeTurns.get(sessionId);
    const snapshot = active?.turn.snapshot;
    if (!active || !snapshot || active.finalized || active.restarting) return changedRecipient();
    const session = this.getSession(sessionId);
    const modelRef = active.liveModelRef ?? snapshot.modelRef;
    const provider = this.providers.getProvider(modelRef.providerId);
    const recipient = aiRecipient(sessionId, session.agentId, { ...snapshot, modelRef }, provider);
    if (expected !== undefined && recipient.id !== expected) return changedRecipient();
    if (snapshot.route === 'gateway') {
      const consent = active.endpointConsent;
      const url = gatewayBaseUrl(provider, snapshot);
      if (!consent || (consent.baseUrl !== undefined && consent.baseUrl !== url)) return changedRecipient();
      // A preview alone must not affect a turn started on another device.
      if (expected !== undefined) consent.baseUrl = url;
    }
    return recipient;
  }

  // Resolve on the computer. No prompt, images or project data are needed for this check.
  async getAiRecipient(sessionId: string, switching = false, model?: ModelRef): Promise<MobileAiRecipient> {
    const session = this.getSession(sessionId);
    if (this.restartStates.get(sessionId)?.running === true) return changedRecipient();
    if (this.activeTurns.has(sessionId)) {
      if (!switching) return this.activeRecipient(sessionId);
    } else if (switching) {
      return { idle: true, id: 'idle', provider: '', model: '', origin: '' };
    }
    const resolved = await this.providers.resolveForTurn({
      agentId: session.agentId,
      turnId: 'recipient-preview',
      desired: this.desiredFromSession(session),
      route: await this.routeContextFor(session.agentId),
      ...(model === undefined ? {} : { override: { modelRef: model } }),
    });
    return this.describeRecipient(session, resolved.snapshot);
  }

  private checkActiveRecipient(sessionId: string, expected?: string): void {
    if (expected !== undefined) this.activeRecipient(sessionId, expected);
  }

  async startTurn(
    sessionId: string,
    clientTurnId: string,
    input: string,
    modelOverride?: ModelRef,
    effortOverride?: EffortLevel,
    attachmentIds: readonly string[] = [],
    internal?: {
      continuation?: boolean;
      aiRecipientId?: string;
      turnId?: string;
      originalInput?: string;
      freshNativeContext?: boolean;
      onStarted?: (turn: TurnRecord) => void;
    },
  ): Promise<{ turn: TurnRecord; resolution: SnapshotResolution }> {
    if (this.deletingSessions.has(sessionId)) {
      throw new DaemonError('failed_precondition', `session is being deleted: ${sessionId}`);
    }
    const claim = this.startingTurnClaims.get(sessionId);
    if (claim !== undefined) {
      if (claim.clientTurnId === clientTurnId) return claim.promise;
      throw new DaemonError('failed_precondition', 'session is not completed: starting');
    }
    let resolveClaim!: (value: { turn: TurnRecord; resolution: SnapshotResolution }) => void;
    let rejectClaim!: (error: unknown) => void;
    const promise = new Promise<{ turn: TurnRecord; resolution: SnapshotResolution }>(
      (resolve, reject) => {
        resolveClaim = resolve;
        rejectClaim = reject;
      },
    );
    this.startingTurnClaims.set(sessionId, { clientTurnId, promise });
    void (async () => {
      try {
        resolveClaim(
          await this.withSessionLock(sessionId, () =>
            this.startTurnInternal(
              sessionId,
              clientTurnId,
              input,
              modelOverride,
              effortOverride,
              attachmentIds,
              internal,
            ),
          ),
        );
      } catch (error) {
        rejectClaim(error);
      } finally {
        if (this.startingTurnClaims.get(sessionId)?.promise === promise) {
          this.startingTurnClaims.delete(sessionId);
        }
      }
    })();
    return promise;
  }

  private async startTurnInternal(
    sessionId: string,
    clientTurnId: string,
    input: string,
    modelOverride?: ModelRef,
    effortOverride?: EffortLevel,
    attachmentIds: readonly string[] = [],
    internal?: {
      continuation?: boolean;
      aiRecipientId?: string;
      turnId?: string;
      originalInput?: string;
      freshNativeContext?: boolean;
      onStarted?: (turn: TurnRecord) => void;
    },
  ): Promise<{ turn: TurnRecord; resolution: SnapshotResolution }> {
    const session = this.getSession(sessionId);
    const existing =
      internal?.turnId === undefined
        ? this.turns.findByClientTurnId(sessionId, clientTurnId)
        : null;
    if (existing !== null) {
      const duplicateMode = this.resolveMode(
        session,
        this.options.registry.describe(session.agentId),
      );
      return {
        turn: existing,
        resolution: existing.snapshot === undefined
          ? {
              snapshot: {
                turnId: existing.id,
                modelRef: this.desiredFromSession(session).modelRef,
                effort: this.desiredFromSession(session).effort,
                route: 'native',
                ...(duplicateMode === undefined ? {} : { mode: duplicateMode }),
              },
              availability: {
                state: 'available',
                reasons: [],
                route: 'native',
                credentialSource: 'none',
                effectiveEffortLevels: [
                  'low',
                  'medium',
                  'high',
                  'xhigh',
                  'max',
                  'ultra',
                  'persistent',
                ],
                warnings: [],
              },
              adjustedEffort: false,
            }
          : {
              snapshot: existing.snapshot,
              availability: {
                state: 'available',
                reasons: [],
                route: existing.snapshot.route,
                credentialSource:
                  existing.snapshot.route === 'gateway' ? 'apiKey' : 'none',
                ...(existing.snapshot.resolvedProtocol === undefined
                  ? {}
                  : { endpointProtocol: existing.snapshot.resolvedProtocol }),
                ...(existing.snapshot.resolvedProtocol === undefined
                  ? {}
                  : {
                      protocolPair: `${existing.snapshot.resolvedProtocol}->${existing.snapshot.resolvedProtocol}`,
                    }),
                effectiveEffortLevels: [existing.snapshot.effort],
                warnings: [],
              },
              adjustedEffort: false,
            },
      };
    }
    if (session.status !== 'completed' || this.activeTurns.has(sessionId)) {
      throw new DaemonError('failed_precondition', `session is not completed: ${session.status}`);
    }
    const descriptor = this.options.registry.describe(session.agentId);
    const commandIntent = parseCommandIntent(input);
    const command = commandIntent !== undefined;
    if (input.trim().length === 0 && attachmentIds.length === 0) {
      throw new DaemonError('invalid_argument', 'empty_input');
    }
    if (attachmentIds.length > 0) {
      assertAttachmentCount(attachmentIds);
      if (command) {
        throw new DaemonError(
          'failed_precondition',
          'attachments_not_supported_for_command',
        );
      }
    }
    // Project-bound sessions run in a user directory that may have been moved
    // or deleted. Reject before creating the turn so no row, event or native
    // context ledger changes; Daemon-managed workspaces are created on demand.
    if (session.projectPath !== undefined) {
      const availability = await pathAvailability(session.projectPath);
      if (!availability.available) {
        throw new DaemonError(
          'failed_precondition',
          workspaceUnavailableMessage(availability.reason, session.projectPath),
        );
      }
    }
    const now = this.now();
    const continuation = internal?.continuation === true;
    const freshNativeContext = internal?.freshNativeContext === true;
    let turn: TurnRecord;
    let turnId: string;
    let turnCreatedHere = false;
    if (internal?.turnId !== undefined) {
      const reserved = this.turns.get(internal.turnId);
      if (reserved === null) {
        throw new DaemonError('not_found', `turn not found: ${internal.turnId}`);
      }
      turn = reserved;
      turnId = reserved.id;
    } else {
      turn = {
        id: '',
        sessionId,
        agentId: session.agentId,
        clientTurnId,
        status: 'running',
        createdAt: now,
        endedAt: null,
        error: null,
        usage: null,
      };
      turnId = this.turns.create(turn);
      turn.id = turnId;
      turnCreatedHere = true;
    }

    let continuationRemembered = false;
    let nativeRollback:
      | { route: 'native' | 'gateway'; priorLedger: NativeContextRecord | null }
      | undefined;
    const createdTransferIds: string[] = [];
    const rememberNativeLedger = (route: 'native' | 'gateway'): void => {
      nativeRollback = {
        route,
        priorLedger: this.nativeContexts.get({
          sessionId,
          agentId: session.agentId,
          route,
        }),
      };
    };
    const rollbackPreparation = (): void => {
      if (nativeRollback !== undefined) {
        for (const transferId of createdTransferIds) {
          this.nativeTransfers.delete(transferId);
        }
        const key = {
          sessionId,
          agentId: session.agentId,
          route: nativeRollback.route,
        };
        if (nativeRollback.priorLedger === null) {
          this.nativeContexts.delete(key);
        } else {
          this.nativeContexts.upsert(nativeRollback.priorLedger);
        }
      }
      if (continuationRemembered) this.forgetContinuationTurn(sessionId, turnId);
      if (turnCreatedHere) this.turns.delete(turnId);
    };

    let resolved: SnapshotResolution;
    let endpointConsent: GatewayTokenRecord['endpointConsent'];
    let resolution: SnapshotResolution;
    let prepared: {
      attachments: TurnAttachmentInput[];
      delivery?: AttachmentDelivery;
      metas: AttachmentMeta[];
    };
    let worker: SessionWorker;
    let nativePlan: NativeTurnPlan | undefined;
    let deferred: { fromSeq: number; throughSeq: number } | undefined;
    let handoff = '';
    let effectiveInput: string;

    try {
      if (continuation) {
        this.rememberContinuationTurn(sessionId, turnId);
        continuationRemembered = true;
      }
      const desired = this.desiredFromSession(session);
      resolved = await this.providers.resolveForTurn({
        agentId: session.agentId,
        turnId,
        desired,
        route: await this.routeContextFor(session.agentId),
        ...(modelOverride === undefined && effortOverride === undefined
          ? {}
          : {
              override: {
                ...(modelOverride === undefined ? {} : { modelRef: modelOverride }),
                ...(effortOverride === undefined ? {} : { effort: effortOverride }),
              },
            }),
      });
      if (internal?.aiRecipientId !== undefined &&
          this.describeRecipient(session, resolved.snapshot).id !== internal.aiRecipientId) {
        changedRecipient();
      }
      if (resolved.snapshot.route === 'gateway') {
        endpointConsent = {};
        if (internal?.aiRecipientId !== undefined) {
          const provider = this.providers.getProvider(resolved.snapshot.modelRef.providerId);
          endpointConsent.baseUrl = gatewayBaseUrl(provider, resolved.snapshot);
        }
      }
      const turnMode = this.resolveMode(session, descriptor);
      resolution =
        turnMode === undefined
          ? resolved
          : { ...resolved, snapshot: { ...resolved.snapshot, mode: turnMode } };
      prepared = await this.prepareTurnAttachments({
        session,
        descriptor,
        resolution,
        clientTurnId,
        attachmentIds,
        command,
      });
      worker = await this.ensureWorker(session);
      const route = resolution.snapshot.route;
      rememberNativeLedger(route);
      const head = this.events.lastSeq(sessionId);
      nativePlan = freshNativeContext
        ? undefined
        : this.nativeContext.prepare({
            session,
            worker,
            route,
            head,
            ...(commandIntent === undefined
              ? {}
              : { command: { name: commandIntent.name, lone: commandIntent.args.length === 0 } }),
          });
      if (nativePlan?.transferId !== undefined) {
        createdTransferIds.push(nativePlan.transferId);
      }
      if (
        !freshNativeContext &&
        nativePlan?.mode === 'native' &&
        nativePlan.ref !== undefined &&
        commandIntent === undefined &&
        route === 'native' &&
        worker.resumeNativeContext !== undefined
      ) {
        const ref = nativePlan.ref;
        let resumed: NativeContextResumeResult;
        try {
          resumed = await worker.resumeNativeContext({
            ref,
            route,
            modelRef: resolution.snapshot.modelRef,
          });
        } catch {
          resumed = {
            ok: false,
            code: 'resume_failed',
            message: 'native context preflight failed',
          };
        }
        if (!resumed.ok && resumed.code === 'native_thread_missing') {
          // rollout 已不存在：不要先写用户行/失败 turn，直接失效账本并按全量
          // seed 重新规划，让本轮透明地建新 thread。
          this.nativeContext.invalidateResume(session, route, resumed.message);
          // 失效本身是真实结论，需要保留；回滚只恢复下一次 prepare 的改动。
          rememberNativeLedger(route);
          nativePlan = this.nativeContext.prepare({
            session,
            worker,
            route,
            head: this.events.lastSeq(sessionId),
          });
          if (nativePlan?.transferId !== undefined) {
            createdTransferIds.push(nativePlan.transferId);
          }
        }
      }
      deferred = nativePlan?.mode === 'deferred' ? nativePlan.deferred : undefined;
      if (!freshNativeContext && nativePlan === undefined) {
        if (!this.establishedWorkers.has(worker)) {
          const compacted = buildCompactedTranscript(
            this.events.readAfter(sessionId, 0),
          );
          const items = compacted.items;
          if (compacted.summary !== undefined || hasConversationContent(items)) {
            if (command) {
              // A command must never receive a text prefix. Text-delivery
              // agents defer the handoff just like ACP prompt delivery.
              deferred = { fromSeq: 0, throughSeq: head };
            } else {
              handoff = renderTranscriptText(
                items,
                descriptor.provider,
                compacted.compacted
                  ? {
                      compacted: true,
                      ...(compacted.summary === undefined
                        ? {}
                        : { summary: compacted.summary }),
                    }
                  : undefined,
              );
            }
          }
        }
      } else if (nativePlan !== undefined && nativePlan.fallbackText !== undefined) {
        handoff = nativePlan.fallbackText;
      }
      if (command && handoff.length > 0) {
        // Planning invariant breach: fail closed rather than corrupt the prompt.
        throw new DaemonError('internal', 'command turn cannot receive text handoff');
      }
      const baseInput = handoff.length === 0 ? input : `${handoff}\n\n${input}`;
      const attachmentHint =
        prepared.delivery === 'path' ? renderAttachmentHint(prepared.attachments) : '';
      effectiveInput = [baseInput, attachmentHint]
        .filter((part) => part.length > 0)
        .join('\n\n');
    } catch (error) {
      rollbackPreparation();
      throw error;
    }

    let active: ActiveTurn | undefined;
    try {
      // Re-read before the full-row save so an earlier queued mutation is not
      // overwritten with the state loaded when this turn started.
      const current = this.sessions.get(sessionId) ?? session;
      if (!continuation && current.title.length === 0 && !command) {
        const firstAttachment = prepared.metas[0];
        current.title =
          deriveSessionTitle(input) ||
          (firstAttachment === undefined ? '' : deriveSessionTitle(firstAttachment.name));
      }
      current.status = 'running';
      current.activeTurnId = turn.id;
      current.updatedAt = now;
      if (!continuation) current.lastUserMessageAt = now;
      const activeTurn: ActiveTurn = {
        turn,
        ...(endpointConsent === undefined ? {} : { endpointConsent }),
        cancelRequested: false,
        finalized: false,
        transcript: [],
        itemsById: new Map(),
        openAgentMessageId: null,
        originalInput: internal?.originalInput ?? input,
        agentId: session.agentId,
        provider: descriptor.provider,
        ...(nativePlan === undefined ? {} : { plan: nativePlan }),
        ...(deferred === undefined ? {} : { deferred }),
        commandTurn: command,
        steerAccepted: new Map(),
        steerChain: Promise.resolve(),
        ...(continuation ? { continuation: true } : {}),
        ...(internal?.freshNativeContext === true ? { freshNativeContext: true } : {}),
        durableItemIds: new Set<string>(),
        stopDurableTracking: () => undefined,
      };
      activeTurn.stopDurableTracking = this.bus.subscribeDurable(sessionId, (event) => {
        if (event.rowKind !== 'line') return;
        collectDurableItemIds(event.payload, activeTurn.durableItemIds);
      });
      // Register before the session row is saved so a failure after persistence
      // can run the standard turn-failure finalization.
      this.activeTurns.set(sessionId, activeTurn);
      active = activeTurn;
      this.saveSession(current);
      this.nativeContext.rememberRoute(sessionId, resolution.snapshot.route);
      // A new user turn replaces any post-turn approval still waiting for an
      // answer. The implementation turn created by an approval is already
      // resolved before it reaches this point, so it never supersedes itself.
      this.cancelPendingPlanApprovals(sessionId, {
        status: 'superseded',
        error: 'superseded_by_new_turn',
      });
      if (turn.snapshot === undefined && resolved.snapshot !== undefined) {
        turn.snapshot = resolved.snapshot;
        this.turns.updateSnapshot(turn.id, resolved.snapshot);
      }
      this.emitDurable(sessionId, 'session.status.changed', { status: 'running' }, turn.id);
      let gatewayInfo: GatewayTurnInfo | undefined;
      if (resolution.snapshot.route === 'gateway') {
        gatewayInfo = this.registerGatewayTurn(session, turn.id, resolution.snapshot, undefined, endpointConsent);
      }
      const contextProvenance =
        nativePlan === undefined && deferred === undefined
          ? undefined
          : {
              mode: nativePlan?.mode ?? 'deferred',
              delivery: nativePlan?.delivery ?? this.nativeContext.deliveryFor(worker),
              ...(nativePlan?.transferId === undefined
                ? {}
                : { transferId: nativePlan.transferId }),
              ...(nativePlan?.context === undefined
                ? {}
                : {
                    fromSeq: nativePlan.context.fromSeq,
                    throughSeq: nativePlan.context.throughSeq,
                    digest: nativePlan.context.digest,
                  }),
              ...(deferred === undefined
                ? {}
                : { fromSeq: deferred.fromSeq, throughSeq: deferred.throughSeq }),
            };
      this.emitDurable(
        sessionId,
        'turn.started',
        {
          turnId: turn.id,
          clientTurnId,
          agentId: session.agentId,
          provider: descriptor.provider,
          snapshot: resolution.snapshot,
          ...(prepared.metas.length === 0 ? {} : { attachments: prepared.metas }),
          ...(contextProvenance === undefined ? {} : { context: contextProvenance }),
          ...(handoff.length === 0 ? {} : { handoff: true }),
          ...(continuation ? { continuation: true } : {}),
          ...(internal?.freshNativeContext === true ? { freshContext: true } : {}),
        },
        turn.id,
      );
      if (worker.transcriptSource() === 'daemon-synthesis') {
        // Continuation turns still need the synthesizer so provider output is
        // mirrored; only the synthetic prompt line is suppressed.
        this.synthesizerFor(sessionId).beginTurn({
          turnId: turn.id,
          agentId: session.agentId,
          provider: descriptor.provider,
          input,
          ...(continuation ? { emitUserLine: false } : {}),
          ...(commandIntent === undefined ? {} : { command: commandIntent }),
        });
      } else if (!continuation) {
        this.emitAcceptedUserLine(
          sessionId,
          turn.id,
          descriptor.provider,
          input,
          commandIntent,
        );
      }
      internal?.onStarted?.(turn);
      void this.runTurn(
        session,
        turn,
        effectiveInput,
        resolution,
        gatewayInfo,
        nativePlan,
        command,
        prepared.attachments,
        prepared.delivery,
      ).catch((error: unknown) => {
        this.finalizeTurn(sessionId, turn.id, 'failed', {
          code: 'internal',
          message: error instanceof Error ? error.message : 'turn failed',
        });
      });
      return { turn, resolution };
    } catch (error) {
      if (this.sessions.get(sessionId)?.status === 'running') {
        // saveSession persisted the running session before emitting its
        // event. A turn that the session row (and therefore durable events)
        // already references must be finalized as failed, never deleted.
        try {
          this.finalizeTurn(sessionId, turn.id, 'failed', {
            code: 'internal',
            message: error instanceof Error ? error.message : 'turn failed',
          });
        } catch {
          // Preserve the original start error.
        }
      } else {
        if (active !== undefined && this.activeTurns.get(sessionId) === active) {
          this.discardActiveTurn(sessionId);
        }
        rollbackPreparation();
      }
      throw error;
    }
  }

  /**
   * native-tail turns have no Daemon-visible user line until finalize; write the
   * accepted prompt now so observers can render it before the provider
   * responds. The native copy of the same prompt is dropped by the tailer/sink.
   */
  private emitAcceptedUserLine(
    sessionId: string,
    turnId: string,
    provider: string,
    input: string,
    commandIntent: CommandIntent | undefined,
  ): void {
    const uuid = acceptedUserLineUuid(turnId);
    if (this.events.hasLineUuid(sessionId, uuid)) return;
    const now = this.now();
    const envelopes = this.events.appendLines([
      {
        sessionId,
        turnId,
        nativeSessionId: '',
        provider,
        entry: {
          type: 'user',
          uuid,
          parentUuid: this.events.lastLineUuid(sessionId, ''),
          timestamp: new Date(now).toISOString(),
          sessionId,
          agentgoSynthetic: true,
          agentgoProvider: provider,
          message: {
            role: 'user',
            content: renderAcceptedUserContent(input, commandIntent),
          },
        },
        createdAt: now,
      },
    ]);
    for (const envelope of envelopes) this.bus.publishDurable(envelope);
  }

  private async prepareTurnAttachments(input: {
    session: SessionRecord;
    descriptor: AgentDescriptor;
    resolution: SnapshotResolution;
    clientTurnId: string;
    attachmentIds: readonly string[];
    command: boolean;
  }): Promise<{
    attachments: TurnAttachmentInput[];
    delivery?: AttachmentDelivery;
    metas: AttachmentMeta[];
  }> {
    if (input.attachmentIds.length === 0) {
      return { attachments: [], metas: [] };
    }
    assertAttachmentCount(input.attachmentIds);
    if (input.command) {
      throw new DaemonError(
        'failed_precondition',
        'attachments_not_supported_for_command',
      );
    }

    const protocol =
      input.resolution.snapshot.resolvedProtocol ??
      (input.descriptor.inboundProtocol === 'fake_jsonl'
        ? undefined
        : input.descriptor.inboundProtocol);
    const capabilities =
      protocol === undefined
        ? null
        : this.providers.effectiveCapabilitiesFor(
            input.resolution.snapshot.modelRef,
            protocol,
          );
    const workspacePath = this.workspacePathFor(input.session.id);
    const attachments: TurnAttachmentInput[] = [];
    const metas: AttachmentMeta[] = [];
    for (const attachmentId of input.attachmentIds) {
      const meta = await this.attachments.meta(input.session.id, attachmentId);
      const daemonPath = await this.attachments.daemonPathFor(
        input.session.id,
        attachmentId,
      );
      const materialized = await this.attachments.materialize({
        sessionId: input.session.id,
        clientTurnId: input.clientTurnId,
        attachmentId,
        workspacePath,
      });
      metas.push(meta);
      attachments.push({
        id: meta.id,
        name: meta.name,
        mimeType: meta.mimeType,
        size: meta.size,
        sha256: meta.sha256,
        daemonPath,
        workspacePath: materialized.relativePath,
      });
    }
    const delivery = selectAttachmentDelivery({
      attachments,
      agentId: input.descriptor.id,
      agentVision: input.descriptor.capabilities.vision,
      modelVision: capabilities?.vision === true,
      route: input.resolution.snapshot.route,
      ...(input.resolution.snapshot.resolvedProtocol === undefined
        ? {}
        : { resolvedProtocol: input.resolution.snapshot.resolvedProtocol }),
      inboundProtocol: input.descriptor.inboundProtocol,
    });
    return { attachments, delivery, metas };
  }

  async respondPermission(
    sessionId: string,
    permissionId: string,
    allow: boolean,
    aiRecipientId?: string,
  ): Promise<void> {
    if (allow) this.checkActiveRecipient(sessionId, aiRecipientId);
    const permission = this.permissions.get(permissionId);
    if (permission === null || permission.sessionId !== sessionId) {
      throw new DaemonError('not_found', `permission not found: ${permissionId}`);
    }
    if (permission.status !== 'pending') {
      throw new DaemonError('failed_precondition', 'permission already resolved');
    }
    const now = this.now();
    const resolved = this.permissions.resolve(permissionId, allow, now);
    if (resolved === null) {
      throw new DaemonError('failed_precondition', 'permission already resolved');
    }
    const session = this.sessions.get(sessionId);
    if (session !== null && session.status === 'pending') {
      const transitioned = transition(session, { type: 'permissionResolved' });
      if (transitioned.ok) {
        session.status = transitioned.state.status;
        session.updatedAt = now;
        this.saveSession(session);
        this.emitDurable(sessionId, 'session.status.changed', { status: 'running' }, permission.turnId);
      }
    }
    const worker = this.workers.get(sessionId);
    if (worker !== undefined) {
      await worker.respondPermission(permission.request.requestId, allow);
    }
    const pending = this.pendingPermissions.get(permissionId);
    this.pendingPermissions.delete(permissionId);
    pending?.resolve(allow);
    this.emitDurable(
      sessionId,
      'permission.resolved',
      { permissionId, allow },
      permission.turnId,
    );
  }

  /**
   * Resolve a plan approval. In-turn approvals unblock the adapter and keep
   * the same turn; post-turn approvals start a synthetic implementation turn.
   */
  async respondPlanApproval(
    sessionId: string,
    approvalId: string,
    optionId: string,
    feedback: string,
    aiRecipientId?: string,
  ): Promise<PlanApprovalReply> {
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const record = this.planApprovals.get(sessionId, approvalId);
    if (record === null) {
      throw new DaemonError('not_found', `plan approval not found: ${approvalId}`);
    }
    const option = record.options.find((candidate) => candidate.id === optionId);
    if (option === undefined) {
      throw new DaemonError('failed_precondition', `unknown plan approval option: ${optionId}`);
    }
    const trimmedFeedback = feedback.trim();
    if (option.kind === 'feedback' && trimmedFeedback.length === 0) {
      throw new DaemonError('invalid_argument', 'feedback_required');
    }
    if (record.status !== 'pending') {
      return this.replyForResolvedPlanApproval(record, option);
    }
    const pending = this.pendingPlanApprovals.get(approvalId);
    if (pending === undefined) {
      throw new DaemonError('failed_precondition', 'plan approval is not pending');
    }
    if (pending.responding !== undefined) return pending.responding;
    const responding = this.resolvePlanApproval(session, record, option, trimmedFeedback, aiRecipientId);
    if (pending !== undefined) pending.responding = responding;
    return responding;
  }

  private replyForResolvedPlanApproval(
    record: PlanApprovalRecord,
    option: PlanApprovalOption,
  ): PlanApprovalReply {
    const expected: PlanApprovalStatus =
      option.kind === 'approve'
        ? 'approved'
        : option.kind === 'feedback'
          ? 'feedback'
          : 'rejected';
    if (record.status === expected && record.selectedOptionId === option.id) {
      return {
        accepted: true,
        turnId: record.resultTurnId ?? (record.placement === 'in_turn' ? record.turnId : ''),
      };
    }
    throw new DaemonError('failed_precondition', 'plan approval already resolved');
  }

  private async resolvePlanApproval(
    session: SessionRecord,
    record: PlanApprovalRecord,
    option: PlanApprovalOption,
    feedback: string,
    aiRecipientId?: string,
  ): Promise<PlanApprovalReply> {
    if (record.placement === 'in_turn') {
      this.checkActiveRecipient(session.id, aiRecipientId);
      return this.resolveInTurnPlanApproval(session, record, option, feedback);
    }
    return this.resolvePostTurnPlanApproval(session, record, option, feedback, aiRecipientId);
  }

  private async resolveInTurnPlanApproval(
    session: SessionRecord,
    record: PlanApprovalRecord,
    option: PlanApprovalOption,
    feedback: string,
  ): Promise<PlanApprovalReply> {
    const worker = this.workers.get(session.id);
    const pending = this.pendingPlanApprovals.get(record.id);
    if (worker === undefined || pending?.settle === undefined) {
      throw new DaemonError('failed_precondition', 'plan approval is not pending');
    }
    const result = await worker.respondPlanApproval(
      record.id,
      option.id,
      option.kind === 'feedback' ? feedback : undefined,
    );
    const now = this.now();
    if (!result.ok) {
      const updated = this.planApprovals.resolve(
        record.id,
        {
          status: 'error',
          selectedOptionId: option.id,
          ...(feedback.length === 0 ? {} : { feedback }),
          ...(option.targetMode === undefined ? {} : { targetMode: option.targetMode }),
          error: result.reason,
        },
        now,
      );
      if (updated !== null) this.emitPlanApprovalResolved(updated);
      // The adapter denied ExitPlanMode; the turn may still be running, so
      // release the pending status once no other request is outstanding.
      this.resumeSessionAfterPlanApproval(session.id, record.id, record.turnId);
      pending.settle({ ok: false, reason: result.reason });
      this.pendingPlanApprovals.delete(record.id);
      return { accepted: false, turnId: '', error: result.reason };
    }
    if (option.kind === 'approve') {
      this.applyPlanApprovalMode(session.id, option.targetMode, record.id, record.turnId);
      this.resumeSessionAfterPlanApproval(session.id, record.id, record.turnId);
    } else {
      this.resumeSessionAfterPlanApproval(session.id, record.id, record.turnId);
    }
    const status: PlanApprovalStatus =
      option.kind === 'approve'
        ? 'approved'
        : option.kind === 'feedback'
          ? 'feedback'
          : 'rejected';
    const updated = this.planApprovals.resolve(
      record.id,
      {
        status,
        selectedOptionId: option.id,
        ...(feedback.length === 0 ? {} : { feedback }),
        ...(option.targetMode === undefined ? {} : { targetMode: option.targetMode }),
        resultTurnId: record.turnId,
      },
      now,
    );
    if (updated !== null) this.emitPlanApprovalResolved(updated);
    pending.settle({ ok: true });
    this.pendingPlanApprovals.delete(record.id);
    return { accepted: true, turnId: record.turnId };
  }

  private async resolvePostTurnPlanApproval(
    session: SessionRecord,
    record: PlanApprovalRecord,
    option: PlanApprovalOption,
    feedback: string,
    aiRecipientId?: string,
  ): Promise<PlanApprovalReply> {
    const pending = this.pendingPlanApprovals.get(record.id);
    const now = this.now();
    if (option.kind !== 'approve') {
      const status: PlanApprovalStatus =
        option.kind === 'feedback' ? 'feedback' : 'rejected';
      const updated = this.planApprovals.resolve(
        record.id,
        {
          status,
          selectedOptionId: option.id,
          ...(feedback.length === 0 ? {} : { feedback }),
        },
        now,
      );
      if (updated !== null) this.emitPlanApprovalResolved(updated);
      pending?.settle?.({ ok: true });
      this.pendingPlanApprovals.delete(record.id);
      return { accepted: true, turnId: '' };
    }

    let descriptor: AgentDescriptor;
    try {
      descriptor = this.options.registry.describe(session.agentId);
    } catch {
      throw new DaemonError('failed_precondition', `unknown agent: ${session.agentId}`);
    }
    const planApproval = descriptor.planApproval;
    if (planApproval === undefined || planApproval.placement !== 'post_turn') {
      throw new DaemonError('failed_precondition', 'plan approval is not supported');
    }
    this.applyPlanApprovalMode(session.id, option.targetMode, record.id, record.turnId);
    const implementPrompt = planApproval.implementPrompt ?? 'Implement the plan.';
    const implementationInput =
      option.freshContext === true
        ? `${planApproval.freshContextPreamble ?? ''}\n\n${record.plan}`.trim()
        : implementPrompt;
    // Mark the approval approved before starting the turn so the new turn's
    // supersede pass cannot cancel it and duplicate calls return this result.
    this.planApprovals.resolve(
      record.id,
      {
        status: 'approved',
        selectedOptionId: option.id,
        ...(option.targetMode === undefined ? {} : { targetMode: option.targetMode }),
      },
      now,
    );
    try {
      const started = await this.startTurn(
        session.id,
        `plan-approval-${record.id}`,
        implementationInput,
        undefined,
        undefined,
        [],
        {
          continuation: true,
          originalInput: implementationInput,
          ...(aiRecipientId === undefined ? {} : { aiRecipientId }),
          ...(option.freshContext === true ? { freshNativeContext: true } : {}),
          onStarted: (turn) => {
            const updated = this.planApprovals.setResultTurn(record.id, turn.id, this.now());
            if (updated !== null) this.emitPlanApprovalResolved(updated);
          },
        },
      );
      pending?.settle?.({ ok: true });
      this.pendingPlanApprovals.delete(record.id);
      return { accepted: true, turnId: started.turn.id };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'implementation_turn_failed';
      const failed = this.planApprovals.markError(record.id, message, this.now());
      if (failed !== null) this.emitPlanApprovalResolved(failed);
      pending?.settle?.({ ok: false, reason: message });
      this.pendingPlanApprovals.delete(record.id);
      return { accepted: false, turnId: '', error: message };
    }
  }

  /** Persist an approved target mode and notify clients before the next turn. */
  private applyPlanApprovalMode(
    sessionId: string,
    targetMode: string | undefined,
    approvalId: string,
    turnId: string,
  ): void {
    const session = this.sessions.get(sessionId);
    if (session === null || targetMode === undefined) return;
    const descriptor = this.options.registry.describe(session.agentId);
    if (!(descriptor.modes ?? []).some((mode) => mode.id === targetMode)) return;
    if (session.desiredMode === targetMode) return;
    const previousMode = session.desiredMode;
    session.desiredMode = targetMode;
    session.desiredSource = 'plan_approval';
    session.desiredAt = this.now();
    this.saveSession(session);
    this.emitDurable(
      sessionId,
      'session.mode.changed',
      {
        mode: targetMode,
        previousMode: previousMode ?? '',
        effectiveAt: 'current_turn',
        reason: 'plan_approval',
        restart: false,
        turnId,
        approvalId,
      },
      turnId,
    );
  }

  /** Return an in-turn approval to running once no other request is pending. */
  private resumeSessionAfterPlanApproval(
    sessionId: string,
    approvalId: string,
    turnId: string,
  ): void {
    const otherPermissions = this.permissions.listPending(sessionId).length > 0;
    const otherPlans = this.planApprovals
      .listPending(sessionId)
      .some((approval) => approval.placement === 'in_turn' && approval.id !== approvalId);
    if (otherPermissions || otherPlans) return;
    const session = this.sessions.get(sessionId);
    if (session === null || session.status !== 'pending') return;
    const transitioned = transition(session, { type: 'permissionResolved' });
    if (!transitioned.ok) return;
    session.status = transitioned.state.status;
    session.updatedAt = this.now();
    this.saveSession(session);
    this.emitDurable(sessionId, 'session.status.changed', { status: 'running' }, turnId);
  }

  private emitPlanApprovalResolved(record: PlanApprovalRecord): void {
    this.emitDurable(
      record.sessionId,
      'plan.approval.resolved',
      {
        approvalId: record.id,
        optionId: record.selectedOptionId ?? '',
        status: record.status,
        ...(record.feedback === null ? {} : { feedback: record.feedback }),
        ...(record.targetMode === null ? {} : { mode: record.targetMode }),
        ...(record.error === null ? {} : { error: record.error }),
        turnId: record.resultTurnId ?? record.turnId,
      },
      record.resultTurnId ?? record.turnId,
    );
  }

  /**
   * Cancel pending approvals for one turn (in-turn) or all of a session.
   * Emits one resolved event per record so reconnecting clients stop waiting.
   */
  private cancelPendingPlanApprovals(
    sessionId: string,
    options: { turnId?: string; status: 'canceled' | 'superseded'; error: string },
  ): void {
    for (const approval of this.planApprovals.listPending(sessionId)) {
      if (
        options.turnId !== undefined &&
        (approval.placement !== 'in_turn' || approval.turnId !== options.turnId)
      ) {
        continue;
      }
      const updated = this.planApprovals.resolve(
        approval.id,
        { status: options.status, error: options.error },
        this.now(),
      );
      if (updated === null) continue;
      this.emitPlanApprovalResolved(updated);
      const pending = this.pendingPlanApprovals.get(approval.id);
      pending?.settle?.({ ok: false, reason: options.status });
      this.pendingPlanApprovals.delete(approval.id);
    }
  }

  async steerTurn(
    sessionId: string,
    clientMessageId: string,
    input: string,
    aiRecipientId?: string,
  ): Promise<{ turnId: string; messageId: string }> {
    if (clientMessageId.trim().length === 0) {
      throw new DaemonError('invalid_argument', 'missing param: clientMessageId');
    }
    if (this.deletingSessions.has(sessionId)) {
      throw new DaemonError('failed_precondition', `session is being deleted: ${sessionId}`);
    }
    if (this.startingTurnClaims.has(sessionId)) {
      throw new DaemonError('failed_precondition', 'turn_starting');
    }
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const active = this.activeTurns.get(sessionId);
    if (active === undefined) {
      throw new DaemonError('failed_precondition', 'no_active_turn');
    }
    if (active.finalized || active.cancelRequested) {
      throw new DaemonError('failed_precondition', 'turn_ending');
    }
    const descriptor = this.options.registry.describe(session.agentId);
    if (descriptor.capabilities.steering !== true) {
      throw new DaemonError('failed_precondition', 'steering_unsupported');
    }
    if (input.trim().length === 0) {
      throw new DaemonError('invalid_argument', 'empty_input');
    }
    if (isCommandShapedText(input)) {
      throw new DaemonError('failed_precondition', 'steering_command_input');
    }
    if (active.commandTurn) {
      throw new DaemonError('failed_precondition', 'steering_command_turn');
    }
    const existing = active.steerAccepted.get(clientMessageId);
    if (existing !== undefined) return existing;

    const run = async (): Promise<{ turnId: string; messageId: string }> => {
      const current = this.activeTurns.get(sessionId);
      if (
        current === undefined ||
        current !== active ||
        current.finalized ||
        current.cancelRequested
      ) {
        throw new DaemonError('failed_precondition', 'no_active_turn');
      }
      this.checkActiveRecipient(sessionId, aiRecipientId);
      const duplicate = current.steerAccepted.get(clientMessageId);
      if (duplicate !== undefined) return duplicate;
      const worker = this.workers.get(sessionId);
      if (worker === undefined) {
        throw new DaemonError('failed_precondition', 'worker_not_open');
      }
      // Flush provider output produced before this acceptance so the durable
      // steering row keeps its position relative to existing assistant rows.
      this.synthesizers.get(sessionId)?.flushPending();
      this.drainNative(session, worker, current.turn.id);
      try {
        await worker.steer({
          sessionId,
          turnId: current.turn.id,
          clientMessageId,
          input,
        });
      } catch {
        // The provider could not take the message into the active turn: the
        // turn ended first, the app-server rejected the steer, or the worker
        // went away. Do not persist a user line the model never saw.
        throw new DaemonError('failed_precondition', 'steering_not_delivered');
      }
      const messageId = this.appendSteeredUserLine(current, input, clientMessageId);
      const result = { turnId: current.turn.id, messageId };
      current.steerAccepted.set(clientMessageId, result);
      const now = this.now();
      const latest = this.sessions.get(sessionId);
      if (latest !== null) {
        latest.lastUserMessageAt = now;
        this.saveSession(latest);
      }
      return result;
    };
    const chained = active.steerChain.then(run, run);
    active.steerChain = chained.then(
      () => undefined,
      () => undefined,
    );
    return chained;
  }

  private appendSteeredUserLine(
    active: ActiveTurn,
    input: string,
    clientMessageId: string,
  ): string {
    const sessionId = active.turn.sessionId;
    const uuid = steeredUserLineUuid(clientMessageId);
    if (this.events.hasLineUuid(sessionId, uuid)) return uuid;
    const now = this.now();
    const envelopes = this.events.appendLines([
      {
        sessionId,
        turnId: active.turn.id,
        nativeSessionId: '',
        provider: active.provider,
        entry: {
          type: 'user',
          uuid,
          parentUuid: this.events.lastLineUuid(sessionId, ''),
          timestamp: new Date(now).toISOString(),
          sessionId,
          agentgoSynthetic: true,
          agentgoProvider: active.provider,
          agentgoClientMessageId: clientMessageId,
          message: { role: 'user', content: input },
        },
        createdAt: now,
      },
    ]);
    for (const envelope of envelopes) this.bus.publishDurable(envelope);
    return uuid;
  }

  async interruptTurn(sessionId: string): Promise<void> {
    const active = this.activeTurns.get(sessionId);
    if (active === undefined) {
      throw new DaemonError('failed_precondition', 'no active turn');
    }
    active.cancelRequested = true;
    this.cancelPendingPlanApprovals(sessionId, {
      turnId: active.turn.id,
      status: 'canceled',
      error: 'turn_interrupted',
    });
    for (const permission of this.permissions.listPending(sessionId)) {
      this.permissions.resolve(permission.id, false, this.now());
      const pending = this.pendingPermissions.get(permission.id);
      this.pendingPermissions.delete(permission.id);
      pending?.resolve(false);
      this.emitDurable(sessionId, 'permission.resolved', {
        permissionId: permission.id,
        allow: false,
        canceled: true,
      });
    }
    const worker = this.workers.get(sessionId);
    if (worker !== undefined) await worker.interrupt();
    this.finalizeTurn(sessionId, active.turn.id, 'canceled', {
      code: 'canceled',
      message: 'turn interrupted',
    });
  }

  /** 已注册的 Agent 标识；用于配置解析，不触发 CLI 安装与登录探测。 */
  listAgentIds(): string[] {
    return this.options.registry.list().map((descriptor) => descriptor.id);
  }

  readProjectSessionPreferences(projectId: string): {
    defaults: SessionPreferenceValues;
    lastUsed: SessionPreferenceValues;
  } {
    return this.projectPreferences.read(projectId);
  }

  setProjectSessionDefault(
    projectId: string,
    field: SessionPreferenceField,
    value: string | ModelRef | boolean | undefined,
  ): void {
    this.projectPreferences.set(projectId, 'default', field, value);
  }

  async resolveProjectSessionLaunch(
    projectId: string,
    options: {
      availableAgentIds: readonly string[];
      defaultAgentId: string;
      selectedAgentId?: string;
      supportsWorktree?: boolean;
    },
  ): Promise<SessionLaunchSettings> {
    return resolveSessionLaunch(this.projectPreferences.read(projectId), {
      availableAgents: options.availableAgentIds,
      defaultAgentId: options.defaultAgentId,
      ...(options.selectedAgentId === undefined
        ? {}
        : { selectedAgentId: options.selectedAgentId }),
      ...(options.supportsWorktree === undefined
        ? {}
        : { supportsWorktree: options.supportsWorktree }),
      modesFor: (agentId) => {
        try {
          return (this.options.registry.describe(agentId).modes ?? []).map((mode) => mode.id);
        } catch {
          return [];
        }
      },
      modelsFor: async (agentId): Promise<LaunchModelOption[]> => {
        const route = await this.routeContextFor(agentId);
        const listed = await this.providers.listModels(agentId, route);
        return listed.map((item) => ({
          modelRef: item.modelRef,
          available: item.availability.state !== 'unavailable',
          effortLevels: item.availability.effectiveEffortLevels,
        }));
      },
      systemDefault: async (agentId) => {
        const route = await this.routeContextFor(agentId);
        const resolved = await this.providers.resolveImplicitDefault(agentId, route);
        return { modelRef: resolved.modelRef, effort: resolved.effort };
      },
    });
  }

  /** 记录一次显式且成功的会话选择；只写入实际给出的字段。 */
  recordProjectSessionChoice(
    sessionId: string,
    choice: {
      agentId?: string;
      mode?: string;
      model?: ModelRef;
      effort?: EffortLevel;
      syncWorktree?: boolean;
    },
  ): void {
    const session = this.sessions.get(sessionId);
    if (session?.projectId === undefined) return;
    const projectId = session.projectId;
    if (choice.agentId !== undefined) {
      this.projectPreferences.set(projectId, 'last', 'agent', choice.agentId);
    }
    if (choice.mode !== undefined) {
      this.projectPreferences.set(projectId, 'last', 'mode', choice.mode);
    }
    if (choice.model !== undefined) {
      this.projectPreferences.set(projectId, 'last', 'model', choice.model);
      this.projectPreferences.set(projectId, 'last', 'provider', choice.model.providerId);
    }
    if (choice.effort !== undefined) {
      this.projectPreferences.set(projectId, 'last', 'effort', choice.effort);
    }
    if (choice.syncWorktree !== undefined) {
      this.projectPreferences.set(projectId, 'last', 'syncWorktree', choice.syncWorktree);
    }
  }

  async setSessionAgent(
    sessionId: string,
    agentId: string,
    modelRef?: ModelRef,
    effort?: EffortLevel,
  ): Promise<SessionRecord> {
    const session = await this.withSessionLock(sessionId, () =>
      this.setSessionAgentLocked(sessionId, agentId, modelRef, effort),
    );
    try {
      this.recordProjectSessionChoice(sessionId, { agentId: session.agentId });
    } catch {
      // 记住选择失败不应把已成功的切换报成失败。
    }
    return session;
  }

  private async setSessionAgentLocked(
    sessionId: string,
    agentId: string,
    modelRef?: ModelRef,
    effort?: EffortLevel,
  ): Promise<SessionRecord> {
    if (this.deletingSessions.has(sessionId)) {
      throw new DaemonError('failed_precondition', `session is being deleted: ${sessionId}`);
    }
    if (this.restartStates.get(sessionId)?.running === true) {
      throw new DaemonError('failed_precondition', 'switch_in_progress');
    }
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    if (session.status !== 'completed') {
      throw new DaemonError('failed_precondition', 'cannot switch agent while a turn is active');
    }
    let descriptor;
    try {
      descriptor = this.options.registry.describe(agentId);
    } catch {
      throw new DaemonError('invalid_argument', `unknown agent: ${agentId}`);
    }
    const changesModel = modelRef !== undefined || effort !== undefined;
    if (session.agentId === descriptor.id && !changesModel) return session;
    this.cancelPendingPlanApprovals(sessionId, {
      status: 'canceled',
      error: 'agent_switched',
    });

    const previousModel = this.desiredFromSession(session);
    const targetModelRef = modelRef ?? previousModel.modelRef;
    const { availability } = await this.providers.availabilityFor(
      descriptor.id,
      targetModelRef,
      await this.routeContextFor(descriptor.id),
    );
    if (availability.state === 'unavailable') {
      throw new DaemonError(
        'failed_precondition',
        `model unavailable for agent ${descriptor.id}: ${availability.reasons.join(',')}`,
      );
    }
    const requestedEffort = effort ?? previousModel.effort;
    const effectiveEffort = nearestLowerEffort(
      requestedEffort,
      availability.effectiveEffortLevels,
    );

    const agentChanged = session.agentId !== descriptor.id;
    if (agentChanged) {
      const previous = this.workers.get(sessionId);
      if (previous !== undefined) {
        this.drainNative(session, previous);
        await previous.close();
      }
      this.workers.delete(sessionId);
    }

    // Re-read after the worker await: another mutation may have committed while
    // this call was waiting, and saving the stale record would erase it.
    const current = this.sessions.get(sessionId);
    if (current === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    if (current.status !== 'completed') {
      throw new DaemonError('failed_precondition', 'cannot switch agent while a turn is active');
    }
    const before = this.desiredFromSession(current);
    const modelChanged =
      modelRef !== undefined &&
      (modelRef.providerId !== before.modelRef.providerId ||
        modelRef.modelId !== before.modelRef.modelId);
    const effortChanged = changesModel && effectiveEffort !== before.effort;
    const previousAgentId = current.agentId;
    const previousMode = current.desiredMode;
    let nextMode = previousMode;
    if (agentChanged) {
      const targetModes = descriptor.modes ?? [];
      nextMode =
        targetModes.length === 0
          ? undefined
          : previousMode !== undefined && targetModes.some((mode) => mode.id === previousMode)
            ? previousMode
            : targetModes[0]?.id;
      current.agentId = descriptor.id;
      if (nextMode === undefined) {
        delete current.desiredMode;
      } else {
        current.desiredMode = nextMode;
      }
    }
    const now = this.now();
    if (changesModel) {
      current.desiredModel = targetModelRef;
      current.desiredEffort = effectiveEffort;
      current.desiredSource = 'user';
      current.desiredAt = now;
      current.credentialRef = this.providers.credentialRefFor(targetModelRef, availability);
    }
    current.updatedAt = now;
    this.saveSession(current);
    if (agentChanged) {
      this.promptSuggestions.clear(sessionId);
      await this.ensureWorker(current);
      this.emitDurable(sessionId, 'session.agent.changed', {
        agentId: descriptor.id,
        previousAgentId,
      });
      if (nextMode !== previousMode) {
        this.emitDurable(sessionId, 'session.mode.changed', {
          mode: nextMode ?? '',
          previousMode: previousMode ?? '',
          effectiveAt: 'next_turn',
          reason: 'agent_switch',
          restart: false,
        });
      }
    }
    if (modelChanged) {
      this.emitDurable(sessionId, 'session.model.changed', {
        model: targetModelRef,
        previousModel: before.modelRef,
        effort: effectiveEffort,
        previousEffort: before.effort,
        effectiveAt: 'next_turn',
        reason: 'agent_switch',
        restart: false,
        effortAdjusted: effortChanged,
      });
    }
    if (effortChanged) {
      this.emitDurable(sessionId, 'session.effort.changed', {
        effort: effectiveEffort,
        previousEffort: before.effort,
        effectiveAt: 'next_turn',
        reason: 'agent_switch',
        restart: false,
      });
    }
    return current;
  }

  async setSessionModel(
    sessionId: string,
    modelRef: ModelRef,
    effort: EffortLevel,
    clientRequestId: string,
    options: SetSessionModelOptions = {},
  ): Promise<SessionSwitchReply> {
    if (options.aiRecipientId !== undefined && this.restartStates.get(sessionId)?.running === true) {
      changedRecipient();
    }
    const reason: SwitchReason = options.autoFallback === true ? 'auto_fallback' : 'user';
    const restart = this.restartStates.get(sessionId);
    if (restart?.running === true) {
      const session = this.sessions.get(sessionId);
      if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
      const { availability } = await this.providers.availabilityFor(
        session.agentId,
        modelRef,
        await this.routeContextFor(session.agentId),
      );
      if (availability.state === 'unavailable') {
        throw new DaemonError(
          'failed_precondition',
          `model unavailable: ${availability.reasons.join(',')}`,
        );
      }
      const effectiveEffort = nearestLowerEffort(effort, availability.effectiveEffortLevels);
      const reply = await this.requestRestartSwitch(sessionId, {
        modelRef,
        effort: effectiveEffort,
        effortAdjusted: effectiveEffort !== effort,
        credentialRef: this.providers.credentialRefFor(modelRef, availability),
        reason,
      });
      this.modelRequests.save(sessionId, clientRequestId, reply, this.now());
      return reply;
    }
    const plan = await this.withSessionLock(sessionId, () =>
      this.planModelSwitchLocked(sessionId, modelRef, effort, clientRequestId, reason, options.aiRecipientId),
    );
    if (plan.kind === 'done') return plan.reply;
    if (plan.kind === 'live') {
      const worker = this.workers.get(sessionId);
      if (worker === undefined) {
        throw new DaemonError('failed_precondition', 'worker_not_open');
      }
      const result = await worker.switchModel(plan.target.modelRef!, plan.target.effort!);
      if (!result.ok) {
        throw new DaemonError(
          'failed_precondition',
          `model switch failed: ${result.reason}`,
        );
      }
      const reply = await this.withSessionLock(sessionId, async () =>
        this.commitLiveModelLocked(sessionId, plan.target, plan.turnId),
      );
      this.modelRequests.save(sessionId, clientRequestId, reply, this.now());
      return reply;
    }
    const reply = await this.requestRestartSwitch(sessionId, plan.target);
    this.modelRequests.save(sessionId, clientRequestId, reply, this.now());
    return reply;
  }

  private async planModelSwitchLocked(
    sessionId: string,
    modelRef: ModelRef,
    effort: EffortLevel,
    clientRequestId: string,
    reason: SwitchReason,
    aiRecipientId?: string,
  ): Promise<
    | { kind: 'done'; reply: SessionSwitchReply }
    | { kind: 'live'; target: SwitchTarget; turnId: string }
    | { kind: 'restart'; target: SwitchTarget }
  > {
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const cached = this.modelRequests.find(sessionId, clientRequestId);
    if (cached !== null) {
      return { kind: 'done', reply: cached as SessionSwitchReply };
    }
    const { availability } = await this.providers.availabilityFor(
      session.agentId,
      modelRef,
      await this.routeContextFor(session.agentId),
    );
    if (availability.state === 'unavailable') {
      throw new DaemonError(
        'failed_precondition',
        `model unavailable: ${availability.reasons.join(',')}`,
      );
    }
    const effectiveEffort = nearestLowerEffort(effort, availability.effectiveEffortLevels);
    const effortAdjusted = effectiveEffort !== effort;
    const current = this.sessions.get(sessionId);
    if (current === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const descriptor = this.options.registry.describe(current.agentId);
    const previousModel = this.desiredFromSession(current);
    const active = this.activeTurns.get(sessionId);
    const target: SwitchTarget = {
      modelRef,
      effort: effectiveEffort,
      effortAdjusted,
      credentialRef: this.providers.credentialRefFor(modelRef, availability),
      reason,
    };
    const sameModel =
      previousModel.modelRef.providerId === modelRef.providerId &&
      previousModel.modelRef.modelId === modelRef.modelId &&
      previousModel.effort === effectiveEffort;
    if (sameModel) {
      if (active === undefined) {
        return {
          kind: 'done',
          reply: {
            effortAdjusted: false,
            effectiveAt: 'next_turn',
            strategy: 'none',
          },
        };
      }
      const strategy = this.modelSwitchStrategy(active, descriptor);
      return {
        kind: 'done',
        reply: {
          effortAdjusted: false,
          effectiveAt: 'current_turn',
          strategy,
          turnId: active.turn.id,
        },
      };
    }
    if (active === undefined) {
      const now = this.now();
      current.desiredModel = modelRef;
      current.desiredEffort = effectiveEffort;
      current.desiredSource = 'user';
      current.desiredAt = now;
      current.credentialRef = target.credentialRef ?? null;
      current.updatedAt = now;
      this.saveSession(current);
      this.emitDurable(sessionId, 'session.model.changed', {
        model: modelRef,
        previousModel: previousModel.modelRef,
        effort: effectiveEffort,
        previousEffort: previousModel.effort,
        effectiveAt: 'next_turn',
        reason,
        restart: false,
        effortAdjusted,
      });
      if (previousModel.effort !== effectiveEffort) {
        this.emitDurable(sessionId, 'session.effort.changed', {
          effort: effectiveEffort,
          previousEffort: previousModel.effort,
          effectiveAt: 'next_turn',
          reason,
          restart: false,
        });
      }
      const reply: SessionSwitchReply = {
        effortAdjusted,
        effectiveAt: 'next_turn',
        strategy: 'none',
      };
      this.modelRequests.save(sessionId, clientRequestId, reply, now);
      return { kind: 'done', reply };
    }
    if (aiRecipientId !== undefined) {
      if (reason === 'auto_fallback' || aiRecipientId === 'idle') changedRecipient();
      const recipient = await this.getAiRecipient(sessionId, true, modelRef);
      if (recipient.id !== aiRecipientId || this.activeTurns.get(sessionId) !== active) changedRecipient();
      target.aiRecipientId = aiRecipientId;
    }
    if (this.modelSwitchStrategy(active, descriptor) === 'live') {
      return { kind: 'live', target, turnId: active.turn.id };
    }
    return { kind: 'restart', target };
  }

  private modelSwitchStrategy(
    active: ActiveTurn,
    descriptor: AgentDescriptor,
  ): 'live' | 'restart' {
    if (descriptor.modelSwitchTiming !== 'live') return 'restart';
    // Gateway tokens pin the model for the whole turn; a live switch cannot
    // change allowedModelRefs, so the Daemon must restart the turn.
    if (active.turn.snapshot?.route === 'gateway') return 'restart';
    return 'live';
  }

  private commitLiveModelLocked(
    sessionId: string,
    target: SwitchTarget,
    turnId: string,
  ): SessionSwitchReply {
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const active = this.activeTurns.get(sessionId);
    if (active === undefined || active.finalized || active.turn.id !== turnId) {
      throw new DaemonError('failed_precondition', 'turn_ended');
    }
    const previousModel = this.desiredFromSession(session);
    const reason = target.reason ?? 'user';
    const now = this.now();
    session.desiredModel = target.modelRef!;
    session.desiredEffort = target.effort!;
    session.desiredSource = 'user';
    session.desiredAt = now;
    session.updatedAt = now;
    if (target.credentialRef !== undefined) session.credentialRef = target.credentialRef;
    active.liveModelRef = target.modelRef!;
    active.liveEffort = target.effort!;
    this.saveSession(session);
    this.emitDurable(
      sessionId,
      'session.model.changed',
      {
        model: target.modelRef!,
        previousModel: previousModel.modelRef,
        effort: target.effort!,
        previousEffort: previousModel.effort,
        effectiveAt: 'current_turn',
        reason,
        restart: false,
        turnId,
        effortAdjusted: target.effortAdjusted ?? false,
      },
      turnId,
    );
    if (previousModel.effort !== target.effort) {
      this.emitDurable(
        sessionId,
        'session.effort.changed',
        {
          effort: target.effort!,
          previousEffort: previousModel.effort,
          effectiveAt: 'current_turn',
          reason,
          restart: false,
          turnId,
        },
        turnId,
      );
    }
    return {
      effortAdjusted: target.effortAdjusted ?? false,
      effectiveAt: 'current_turn',
      strategy: 'live',
      turnId,
    };
  }

  async setSessionMode(
    sessionId: string,
    mode: string,
    aiRecipientId?: string,
  ): Promise<SessionSwitchReply> {
    if (aiRecipientId !== undefined && this.restartStates.get(sessionId)?.running === true) changedRecipient();
    const restart = this.restartStates.get(sessionId);
    if (restart?.running === true) {
      const session = this.sessions.get(sessionId);
      if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
      const descriptor = this.options.registry.describe(session.agentId);
      if (!(descriptor.modes ?? []).some((candidate) => candidate.id === mode)) {
        throw new DaemonError('invalid_argument', `mode not supported: ${mode}`);
      }
      return this.requestRestartSwitch(sessionId, { mode });
    }
    const plan = await this.withSessionLock(sessionId, () =>
      this.planModeSwitchLocked(sessionId, mode, aiRecipientId),
    );
    if (plan.kind === 'done') return plan.reply;
    if (plan.kind === 'live') {
      const worker = this.workers.get(sessionId);
      if (worker === undefined) {
        throw new DaemonError('failed_precondition', 'worker_not_open');
      }
      const result = await worker.switchMode(mode);
      if (!result.ok) {
        throw new DaemonError(
          'failed_precondition',
          `mode switch failed: ${result.reason}`,
        );
      }
      return this.withSessionLock(sessionId, async () =>
        this.commitLiveModeLocked(sessionId, mode, plan.turnId),
      );
    }
    return this.requestRestartSwitch(sessionId, {
      mode,
      ...(aiRecipientId === undefined ? {} : { aiRecipientId }),
    });
  }

  private async planModeSwitchLocked(
    sessionId: string,
    mode: string,
    aiRecipientId?: string,
  ): Promise<
    | { kind: 'done'; reply: SessionSwitchReply }
    | { kind: 'live'; turnId: string }
    | { kind: 'restart' }
  > {
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const descriptor = this.options.registry.describe(session.agentId);
    const modes = descriptor.modes ?? [];
    if (modes.length === 0) {
      throw new DaemonError('failed_precondition', 'agent does not support modes');
    }
    if (!modes.some((candidate) => candidate.id === mode)) {
      throw new DaemonError('invalid_argument', `mode not supported: ${mode}`);
    }
    const active = this.activeTurns.get(sessionId);
    const strategy = descriptor.execModeSwitch ?? 'restart';
    if (session.desiredMode === mode) {
      if (active === undefined) {
        return {
          kind: 'done',
          reply: {
            effectiveAt: 'next_turn',
            strategy: 'none',
          },
        };
      }
      return {
        kind: 'done',
        reply: {
          effectiveAt: 'current_turn',
          strategy,
          turnId: active.turn.id,
        },
      };
    }
    if (active === undefined) {
      const previousMode = session.desiredMode;
      session.desiredMode = mode;
      session.desiredSource = 'user';
      session.desiredAt = this.now();
      session.updatedAt = this.now();
      this.saveSession(session);
      this.emitDurable(sessionId, 'session.mode.changed', {
        mode,
        previousMode: previousMode ?? '',
        effectiveAt: 'next_turn',
        reason: 'user',
        restart: false,
      });
      return {
        kind: 'done',
        reply: {
          effectiveAt: 'next_turn',
          strategy: 'none',
        },
      };
    }
    this.checkActiveRecipient(sessionId, aiRecipientId);
    if (strategy === 'live') {
      return { kind: 'live', turnId: active.turn.id };
    }
    return { kind: 'restart' };
  }

  private commitLiveModeLocked(
    sessionId: string,
    mode: string,
    turnId: string,
  ): SessionSwitchReply {
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const active = this.activeTurns.get(sessionId);
    if (active === undefined || active.finalized || active.turn.id !== turnId) {
      throw new DaemonError('failed_precondition', 'turn_ended');
    }
    const previousMode = session.desiredMode;
    session.desiredMode = mode;
    session.desiredSource = 'user';
    session.desiredAt = this.now();
    session.updatedAt = this.now();
    active.liveMode = mode;
    this.saveSession(session);
    this.emitDurable(
      sessionId,
      'session.mode.changed',
      {
        mode,
        previousMode: previousMode ?? '',
        effectiveAt: 'current_turn',
        reason: 'user',
        restart: false,
        turnId,
      },
      turnId,
    );
    return {
      effectiveAt: 'current_turn',
      strategy: 'live',
      turnId,
    };
  }

  private hasSwitchTarget(target: SwitchTarget): boolean {
    return (
      target.mode !== undefined ||
      target.modelRef !== undefined ||
      target.effort !== undefined
    );
  }

  private requestRestartSwitch(
    sessionId: string,
    target: SwitchTarget,
  ): Promise<SessionSwitchReply> {
    let state = this.restartStates.get(sessionId);
    if (state === undefined) {
      state = { target: {}, waiters: [], running: false };
      this.restartStates.set(sessionId, state);
    }
    state.target = { ...state.target, ...target };
    const promise = new Promise<SessionSwitchReply>((resolve, reject) => {
      state!.waiters.push({ resolve, reject });
    });
    if (!state.running) {
      state.running = true;
      void this.runRestartSwitches(sessionId, state).catch((error: unknown) => {
        const pending = state!.waiters.splice(0);
        state!.running = false;
        if (this.restartStates.get(sessionId) === state) {
          this.restartStates.delete(sessionId);
        }
        for (const waiter of pending) waiter.reject(error);
      });
    }
    return promise;
  }

  private async runRestartSwitches(
    sessionId: string,
    state: RestartState,
  ): Promise<void> {
    let outcome: SessionSwitchReply | undefined;
    for (;;) {
      const active = this.activeTurns.get(sessionId);
      const target = { ...state.target };
      state.target = {};
      if (active === undefined) {
        outcome = await this.withSessionLock(sessionId, async () =>
          this.applySwitchDesiredWithoutTurnLocked(sessionId, target),
        );
      } else {
        const oldTurnId = active.turn.id;
        const originalInput = active.originalInput;
        active.restarting = true;
        try {
          await this.interruptTurn(sessionId);
        } catch {
          // The turn ended between the read and the interrupt. Apply the new
          // desired for the next message rather than starting a continuation.
          outcome = await this.withSessionLock(sessionId, async () =>
            this.applySwitchDesiredWithoutTurnLocked(sessionId, target),
          );
          if (!this.hasSwitchTarget(state.target)) break;
          continue;
        }
        const merged = { ...target, ...state.target };
        state.target = {};
        const continuationClientTurnId = `restart-${oldTurnId}-${randomUUID()}`;
        const reservation: { turnId?: string } = {};
        try {
          // Reserve the continuation turn and apply the new desired settings
          // under the same session lock so no other request can slip in
          // between interrupt and continuation start.
          await this.withSessionLock(sessionId, async () => {
            const continuationSession = this.getSession(sessionId);
            reservation.turnId = this.turns.create({
              sessionId,
              agentId: continuationSession.agentId,
              clientTurnId: continuationClientTurnId,
              status: 'running',
              createdAt: this.now(),
              endedAt: null,
              error: null,
              usage: null,
            });
            this.applyRestartDesiredLocked(sessionId, merged, reservation.turnId);
          });
          if (reservation.turnId === undefined) {
            throw new DaemonError('internal', 'continuation turn was not reserved');
          }
          const started = await this.startTurn(
            sessionId,
            continuationClientTurnId,
            'Continue the current task with the new settings.',
            undefined,
            undefined,
            [],
            {
              continuation: true,
              turnId: reservation.turnId,
              originalInput,
              ...(merged.aiRecipientId === undefined ? {} : { aiRecipientId: merged.aiRecipientId }),
            },
          );
          outcome = {
            effectiveAt: 'current_turn',
            strategy: 'restart',
            turnId: started.turn.id,
            ...(merged.effortAdjusted === undefined
              ? {}
              : { effortAdjusted: merged.effortAdjusted }),
          };
        } catch (error) {
          if (reservation.turnId !== undefined) {
            this.discardReservedTurn(sessionId, reservation.turnId);
          }
          throw error;
        }
      }
      if (!this.hasSwitchTarget(state.target)) break;
    }
    const waiters = state.waiters.splice(0);
    state.running = false;
    if (this.restartStates.get(sessionId) === state) {
      this.restartStates.delete(sessionId);
    }
    for (const waiter of waiters) waiter.resolve(outcome ?? {
      effectiveAt: 'next_turn',
      strategy: 'none',
    });
  }

  private applySwitchDesiredWithoutTurnLocked(
    sessionId: string,
    target: SwitchTarget,
  ): SessionSwitchReply {
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    if (!this.hasSwitchTarget(target)) {
      return { effectiveAt: 'next_turn', strategy: 'none' };
    }
    this.applyDesiredLocked(session, target, {
      effectiveAt: 'next_turn',
      restart: false,
    });
    return {
      effectiveAt: 'next_turn',
      strategy: 'none',
      ...(target.effortAdjusted === undefined
        ? {}
        : { effortAdjusted: target.effortAdjusted }),
    };
  }

  private applyRestartDesiredLocked(
    sessionId: string,
    target: SwitchTarget,
    turnId: string,
  ): void {
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    this.applyDesiredLocked(session, target, {
      effectiveAt: 'current_turn',
      restart: true,
      turnId,
    });
  }

  private applyDesiredLocked(
    session: SessionRecord,
    target: SwitchTarget,
    options: {
      effectiveAt: 'current_turn' | 'next_turn';
      restart: boolean;
      turnId?: string;
    },
  ): void {
    const now = this.now();
    const previousModel = this.desiredFromSession(session);
    const previousMode = session.desiredMode;
    const reason = target.reason ?? 'user';
    const modeChanged = target.mode !== undefined && target.mode !== previousMode;
    const modelChanged = target.modelRef !== undefined && target.effort !== undefined;
    if (target.mode !== undefined) session.desiredMode = target.mode;
    if (modelChanged) {
      session.desiredModel = target.modelRef!;
      session.desiredEffort = target.effort!;
      if (target.credentialRef !== undefined) session.credentialRef = target.credentialRef;
    }
    session.desiredSource = 'user';
    session.desiredAt = now;
    session.updatedAt = now;
    this.saveSession(session);
    const emit = (type: string, payload: unknown): void => {
      this.emitDurable(session.id, type, payload, options.turnId);
    };
    const turn = options.turnId === undefined ? {} : { turnId: options.turnId };
    if (modeChanged) {
      emit('session.mode.changed', {
        mode: target.mode,
        previousMode: previousMode ?? '',
        effectiveAt: options.effectiveAt,
        reason: 'user',
        restart: options.restart,
        ...turn,
      });
    }
    if (modelChanged) {
      emit('session.model.changed', {
        model: target.modelRef!,
        previousModel: previousModel.modelRef,
        effort: target.effort!,
        previousEffort: previousModel.effort,
        effectiveAt: options.effectiveAt,
        reason,
        restart: options.restart,
        ...turn,
        effortAdjusted: target.effortAdjusted ?? false,
      });
      if (previousModel.effort !== target.effort) {
        emit('session.effort.changed', {
          effort: target.effort!,
          previousEffort: previousModel.effort,
          effectiveAt: options.effectiveAt,
          reason,
          restart: options.restart,
          ...turn,
        });
      }
    }
  }

  async setSessionTitle(sessionId: string, title: string): Promise<SessionRecord> {
    return this.withSessionLock(sessionId, () =>
      this.setSessionTitleLocked(sessionId, title),
    );
  }

  private async setSessionTitleLocked(
    sessionId: string,
    title: string,
  ): Promise<SessionRecord> {
    if (this.deletingSessions.has(sessionId)) {
      throw new DaemonError('failed_precondition', `session is being deleted: ${sessionId}`);
    }
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const normalized = normalizeSessionTitle(title);
    if (normalized.length === 0) {
      throw new DaemonError('invalid_argument', 'session title must not be empty');
    }
    if (session.title === normalized) return session;
    session.title = normalized;
    this.saveSession(session);
    return session;
  }

  async endSession(sessionId: string): Promise<SessionRecord> {
    return this.withSessionLock(sessionId, () => this.endSessionLocked(sessionId));
  }

  private async endSessionLocked(sessionId: string): Promise<SessionRecord> {
    if (this.restartStates.get(sessionId)?.running === true) {
      throw new DaemonError('failed_precondition', 'switch_in_progress');
    }
    const session = this.sessions.get(sessionId);
    if (session === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    if (session.status !== 'completed') {
      throw new DaemonError('failed_precondition', 'cannot end a session with an active turn');
    }
    this.cancelPendingPlanApprovals(sessionId, {
      status: 'canceled',
      error: 'session_ended',
    });
    const worker = this.workers.get(sessionId);
    if (worker !== undefined) await worker.close();
    this.workers.delete(sessionId);
    this.continuationTurns.delete(sessionId);
    this.promptSuggestions.clear(sessionId);
    this.gateway?.revokeSession(sessionId);
    const current = this.sessions.get(sessionId);
    if (current === null) throw new DaemonError('not_found', `session not found: ${sessionId}`);
    const now = this.now();
    current.status = 'ended';
    current.endedAt = now;
    current.updatedAt = now;
    this.saveSession(current);
    this.emitDurable(sessionId, 'session.status.changed', { status: 'ended' });
    this.emitDurable(sessionId, 'session.ended', { sessionId });
    return current;
  }

  beginSessionDeletion(sessionIds: readonly string[]): SessionDeletionHandle {
    const ids = [...new Set(sessionIds)];
    const blockers: string[] = [];
    for (const id of ids) {
      if (this.sessions.get(id) === null) continue;
      if (this.deletingSessions.has(id)) {
        blockers.push(`${id} (deletion in progress)`);
      } else if (this.activeTurns.has(id)) {
        blockers.push(`${id} (active turn)`);
      } else if (this.startingTurnClaims.has(id)) {
        blockers.push(`${id} (starting turn)`);
      } else if ([...this.workerOpens.keys()].some((key) => key.startsWith(`${id}|`))) {
        blockers.push(`${id} (opening worker)`);
      } else if (this.permissions.listPending(id).length > 0) {
        blockers.push(`${id} (permission pending)`);
      }
    }
    if (blockers.length > 0) {
      throw new DaemonError(
        'failed_precondition',
        `cannot delete session(s): ${blockers.join(', ')}`,
      );
    }
    for (const id of ids) {
      this.deletingSessions.add(id);
      this.promptSuggestions.clear(id);
    }
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      for (const id of ids) this.deletingSessions.delete(id);
    };
    const closeWorkers = async (): Promise<string[]> => {
      const warnings: string[] = [];
      for (const id of ids) {
        const worker = this.workers.get(id);
        if (worker === undefined) continue;
        try {
          await worker.close();
        } catch (error) {
          warnings.push(
            `failed to close worker ${id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        this.workers.delete(id);
      }
      return warnings;
    };
    return {
      sessionIds: ids,
      closeWorkers,
      releaseLiveResources: async () => {
        const warnings = await closeWorkers();
        for (const id of ids) {
          this.gateway?.revokeSession(id);
        }
        return warnings;
      },
      purge: async (options) => {
        try {
          const warnings =
            options?.removeFiles === false
              ? []
              : await this.removeSessionDirectories(ids);
          const pendingPermissionIds = new Map(
            ids.map((id) => [id, this.permissions.listPending(id).map((item) => item.id)]),
          );
          const changedAt = this.nextChangeTime();
          this.db.exec('BEGIN IMMEDIATE');
          try {
            for (const id of ids) {
              this.nativeTransfers.deleteForSession(id);
              this.nativeContexts.deleteForSession(id);
              this.nativeCursors.deleteForSession(id);
              this.turns.deleteForSession(id);
              this.usages.deleteForSession(id);
              this.events.deleteForSession(id);
              this.permissions.deleteForSession(id);
              this.modelRequests.deleteForSession(id);
              this.sessions.delete(id);
            }
            this.sessions.recordTombstones(ids, changedAt);
            this.db.exec('COMMIT');
          } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
          }
          this.bus.publishCatalog();
          for (const id of ids) {
            this.discardActiveTurn(id);
            this.continuationTurns.delete(id);
            this.synthesizers.delete(id);
            this.planApprovals.deleteForSession(id);
            this.nativeContext.forget(id);
            for (const key of [...this.commandRequests.keys()]) {
              if (key.startsWith(`${id}|`)) this.commandRequests.delete(key);
            }
            for (const permissionId of pendingPermissionIds.get(id) ?? []) {
              this.pendingPermissions.delete(permissionId);
            }
            for (const approvalId of [...this.pendingPlanApprovals.keys()]) {
              if (this.pendingPlanApprovals.get(approvalId)?.record.sessionId === id) {
                this.pendingPlanApprovals.delete(approvalId);
              }
            }
            this.workers.delete(id);
          }
          return { deletedSessionIds: ids, warnings };
        } finally {
          release();
        }
      },
      cancel: release,
    };
  }

  /**
   * Delete database records of completed sessions whose last user message is older
   * than `cutoff`. Disk workspaces, attachments and agent-native files are
   * intentionally kept. Returns the number of purged sessions.
   */
  async purgeExpiredSessions(cutoff: number): Promise<number> {
    const candidates = this.sessions
      .listRetentionCandidatesBefore(cutoff)
      .filter((session) => !this.deletingSessions.has(session.id))
      .map((session) => session.id);
    let deleted = 0;
    for (let start = 0; start < candidates.length; start += PURGE_BATCH_SIZE) {
      const chunk = candidates.slice(start, start + PURGE_BATCH_SIZE);
      try {
        const handle = this.beginSessionDeletion(chunk);
        try {
          await handle.releaseLiveResources();
          await handle.purge({ removeFiles: false });
          deleted += chunk.length;
          continue;
        } catch {
          handle.cancel();
        }
      } catch {
        // A single pending session must not prevent the rest of the chunk.
      }
      for (const id of chunk) {
        let handle: SessionDeletionHandle;
        try {
          handle = this.beginSessionDeletion([id]);
        } catch {
          continue;
        }
        try {
          await handle.releaseLiveResources();
          await handle.purge({ removeFiles: false });
          deleted += 1;
        } catch {
          handle.cancel();
        }
      }
    }
    return deleted;
  }

  async deleteSession(
    sessionId: string,
  ): Promise<{ sessionId: string; warnings: string[] }> {
    this.getSession(sessionId);
    if (this.restartStates.get(sessionId)?.running === true) {
      throw new DaemonError('failed_precondition', 'switch_in_progress');
    }
    const handle = this.beginSessionDeletion([sessionId]);
    try {
      const warnings = await handle.releaseLiveResources();
      const purged = await handle.purge();
      return { sessionId, warnings: [...warnings, ...purged.warnings] };
    } catch (error) {
      handle.cancel();
      throw error;
    }
  }

  unlinkProjectSessions(projectId: string): number {
    const changedAt = this.nextChangeTime();
    const changed = this.sessions.clearProject(projectId, changedAt);
    if (changed > 0) this.bus.publishCatalog();
    return changed;
  }

  private async removeSessionDirectories(
    sessionIds: readonly string[],
  ): Promise<string[]> {
    const warnings: string[] = [];
    const agentsRoots = [join(this.home, 'agents')];
    for (const id of sessionIds) {
      const session = this.sessions.get(id);
      const targets = [
        join(this.home, 'workspaces', id),
        join(this.home, 'attachments', id),
      ];
      for (const target of targets) {
        try {
          await safeRemoveWithin(this.home, target);
        } catch (error) {
          warnings.push(
            `failed to remove ${target}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (session?.projectPath !== undefined) {
        const uploadsRoot = join(session.projectPath, '.agentgo', 'uploads');
        try {
          await safeRemoveWithin(uploadsRoot, join(uploadsRoot, id));
        } catch (error) {
          warnings.push(
            `failed to remove project attachments for ${id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      for (const agentsRoot of agentsRoots) {
        let entries;
        try {
          entries = await readdir(agentsRoot, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const target = join(agentsRoot, entry.name, id);
          try {
            await safeRemoveWithin(agentsRoot, target);
          } catch (error) {
            warnings.push(
              `failed to remove ${target}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    }
    return warnings;
  }

  async *subscribe(sessionId: string, afterSeq: number): AsyncIterable<EventEnvelope> {
    if (this.sessions.get(sessionId) === null) {
      throw new DaemonError('not_found', `session not found: ${sessionId}`);
    }
    let last = afterSeq;
    let dirty = false;
    let wake: (() => void) | null = null;
    const unsubscribe = this.bus.subscribeDurable(sessionId, () => {
      dirty = true;
      const resolve = wake;
      wake = null;
      resolve?.();
    });
    try {
      while (true) {
        // The durable repository is the queue: read on demand instead of
        // retaining an unbounded per-subscriber copy of published events.
        for (;;) {
          const page = this.events.readAfter(sessionId, last, DEFAULT_EVENT_PAGE_SIZE);
          if (page.length === 0) break;
          for (const event of page) {
            if (event.seq <= last) continue;
            last = event.seq;
            yield event;
          }
          if (page.length < DEFAULT_EVENT_PAGE_SIZE) break;
        }
        if (dirty) {
          dirty = false;
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      unsubscribe();
    }
  }

  observeDurable(sessionId: string, listener: (event: EventEnvelope) => void): () => void {
    return this.bus.subscribeDurable(sessionId, listener);
  }

  /** Snapshot of the active turn, if any, for a new live subscriber. */
  liveSnapshot(sessionId: string): LiveEventEnvelope | undefined {
    const active = this.activeTurns.get(sessionId);
    if (active === undefined) return undefined;
    this.flushForLiveSnapshot(sessionId, active);
    const nativeTail = this.workers.get(sessionId)?.transcriptSource() === 'native-tail';
    const items = active.transcript
      .filter(
        (item) =>
          !active.durableItemIds.has(item.id) &&
          (!nativeTail || !isTerminalItemStatus(item.status)),
      )
      .map((item) => ({ ...item }));
    return {
      sessionId,
      turnId: active.turn.id,
      type: 'turn.snapshot',
      payload: {
        turnId: active.turn.id,
        agentId: active.agentId,
        provider: active.provider,
        status: 'running',
        items,
      },
      createdAt: this.now(),
    };
  }

  /**
   * Mirror completed native transcript lines into durable rows before building
   * a live snapshot so the snapshot only carries items that are still in
   * progress. Synthesized turns already persist each completed item directly.
   */
  private flushForLiveSnapshot(sessionId: string, active: ActiveTurn): void {
    const session = this.sessions.get(sessionId);
    const worker = this.workers.get(sessionId);
    if (
      session !== null &&
      worker !== undefined &&
      worker.transcriptSource() === 'native-tail'
    ) {
      this.drainNative(session, worker, active.turn.id);
    }
  }

  private discardActiveTurn(sessionId: string): void {
    const active = this.activeTurns.get(sessionId);
    if (active === undefined) return;
    active.stopDurableTracking();
    this.activeTurns.delete(sessionId);
  }

  /**
   * The current persisted prompt suggestion for an idle session, revalidated
   * against the session's latest completed turn. A stale row is cleared.
   */
  promptSuggestionSnapshot(sessionId: string): LiveEventEnvelope | undefined {
    const suggestion = this.promptSuggestions.get(sessionId);
    if (suggestion === null) return undefined;
    if (!this.promptSuggestionEligible(sessionId, suggestion.turnId)) {
      this.promptSuggestions.clear(sessionId);
      return undefined;
    }
    return {
      sessionId,
      turnId: suggestion.turnId,
      type: PROMPT_SUGGESTION_EVENT,
      payload: suggestion,
      createdAt: this.now(),
    };
  }

  /** Observe subsequent live events without replaying a snapshot. */
  observeLive(
    sessionId: string,
    listener: (event: LiveEventEnvelope) => void,
  ): () => void {
    if (this.sessions.get(sessionId) === null) {
      throw new DaemonError('not_found', `session not found: ${sessionId}`);
    }
    return this.bus.subscribeLive(sessionId, listener);
  }

  async *subscribeLive(sessionId: string): AsyncIterable<LiveEventEnvelope> {
    if (this.sessions.get(sessionId) === null) {
      throw new DaemonError('not_found', `session not found: ${sessionId}`);
    }
    const live: QueuedLiveEvent[] = [];
    let queuedBytes = 0;
    let lagged = false;
    let wake: (() => void) | null = null;
    const unsubscribe = this.bus.subscribeLive(sessionId, (event) => {
      if (lagged) return;
      const bytes = estimateLiveEventBytes(event, LIVE_SUBSCRIPTION_MAX_BYTES);
      live.push({ event, bytes });
      queuedBytes += bytes;
      // Allow a single oversized event through, but never let it accumulate
      // with more pending events past the byte budget.
      if (
        live.length > LIVE_SUBSCRIPTION_MAX_EVENTS ||
        (live.length > 1 && queuedBytes > LIVE_SUBSCRIPTION_MAX_BYTES)
      ) {
        lagged = true;
        live.length = 0;
        queuedBytes = 0;
        unsubscribe();
        const resolve = wake;
        wake = null;
        resolve?.();
        return;
      }
      const resolve = wake;
      wake = null;
      resolve?.();
    });
    try {
      const active = this.activeTurns.get(sessionId);
      if (active !== undefined) {
        yield {
          sessionId,
          turnId: active.turn.id,
          type: 'turn.snapshot',
          payload: {
            turnId: active.turn.id,
            agentId: active.agentId,
            provider: active.provider,
            status: 'running',
            items: active.transcript.map((item) => ({ ...item })),
          },
          createdAt: this.now(),
        };
      } else {
        const suggestion = this.promptSuggestionSnapshot(sessionId);
        if (suggestion !== undefined) yield suggestion;
      }
      while (true) {
        if (lagged) throw new LiveSubscriptionLaggedError();
        const next = live.shift();
        if (next !== undefined) {
          queuedBytes -= next.bytes;
          yield next.event;
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      unsubscribe();
      live.length = 0;
      queuedBytes = 0;
    }
  }

  listEvents(
    sessionId: string,
    options: {
      afterSeq?: number;
      beforeSeq?: number;
      limit?: number;
      maxBytes?: number;
    } = {},
  ): { events: EventEnvelope[]; lastSeq: number; firstSeq: number } {
    if (this.sessions.get(sessionId) === null) {
      throw new DaemonError('not_found', `session not found: ${sessionId}`);
    }
    const requested =
      options.limit !== undefined && Number.isFinite(options.limit)
        ? Math.floor(options.limit)
        : DEFAULT_EVENT_PAGE_SIZE;
    const pageSize =
      requested > 0
        ? Math.min(requested, MAX_EVENT_PAGE_SIZE)
        : DEFAULT_EVENT_PAGE_SIZE;
    const events =
      options.beforeSeq === undefined
        ? this.events.readAfter(sessionId, options.afterSeq ?? 0, pageSize, options.maxBytes)
        : this.events.readBefore(sessionId, options.beforeSeq, pageSize, options.maxBytes);
    return {
      events,
      lastSeq: this.events.lastSeq(sessionId),
      firstSeq: this.events.firstSeq(sessionId),
    };
  }

  /** Paginated session catalog changes ordered by (changed_at, session_id). */
  listSessionChanges(input: {
    afterUpdatedAt?: number;
    afterSessionId?: string;
    limit?: number;
  }): SessionCatalogChanges {
    const limit = Math.max(1, Math.min(input.limit ?? 200, 500));
    const afterAt = input.afterUpdatedAt ?? 0;
    const afterId = input.afterSessionId ?? '';
    const sessions = this.sessions.listChangedAfter(afterAt, afterId, limit + 1);
    const tombstones = this.sessions.listTombstonesAfter(afterAt, afterId, limit + 1);
    const merged: SessionCatalogChange[] = [];
    let sessionIndex = 0;
    let tombstoneIndex = 0;
    while (
      (sessionIndex < sessions.length || tombstoneIndex < tombstones.length) &&
      merged.length < limit + 1
    ) {
      const nextSession = sessions[sessionIndex];
      const nextTombstone = tombstones[tombstoneIndex];
      if (
        nextTombstone === undefined ||
        (nextSession !== undefined &&
          (nextSession.updatedAt < nextTombstone.deletedAt ||
            (nextSession.updatedAt === nextTombstone.deletedAt &&
              nextSession.id <= nextTombstone.sessionId)))
      ) {
        merged.push({
          sessionId: nextSession!.id,
          changedAt: nextSession!.updatedAt,
          session: nextSession as SessionRecord,
        });
        sessionIndex += 1;
      } else {
        merged.push({
          sessionId: nextTombstone.sessionId,
          changedAt: nextTombstone.deletedAt,
          deletedAt: nextTombstone.deletedAt,
        });
        tombstoneIndex += 1;
      }
    }
    const page = merged.slice(0, limit);
    const last = page.at(-1);
    return {
      changes: page,
      hasMore: merged.length > limit,
      ...(last === undefined
        ? {}
        : { nextUpdatedAt: last.changedAt, nextSessionId: last.sessionId }),
      storeEpoch: this.storeEpochValue,
    };
  }

  /** Converges sessions left running/pending by a crashed previous Daemon. */
  reconcileInterruptedTurns(): void {
    reconcileInterruptedTurnsFromStore({
      sessions: this.sessions,
      save: (session) => this.saveSession(session),
      turns: this.turns,
      permissions: this.permissions,
      planApprovals: this.planApprovals,
      nativeContexts: this.nativeContexts,
      emit: (sessionId, type, payload, turnId) => {
        this.emitDurable(sessionId, type, payload, turnId);
      },
      now: this.now,
    });
  }

  async shutdown(): Promise<void> {
    for (const [turnId, timer] of this.gatewayRevokeTimers) {
      clearTimeout(timer);
      this.gateway?.revokeTurn(turnId);
    }
    this.gatewayRevokeTimers.clear();
    for (const state of this.restartStates.values()) {
      for (const waiter of state.waiters.splice(0)) {
        waiter.reject(new DaemonError('failed_precondition', 'daemon_shutdown'));
      }
      state.running = false;
    }
    this.restartStates.clear();
    this.continuationTurns.clear();
    for (const sessionId of new Set([
      ...this.activeTurns.keys(),
      ...this.planApprovals.listPendingAll().map((approval) => approval.sessionId),
    ])) {
      this.cancelPendingPlanApprovals(sessionId, {
        status: 'canceled',
        error: 'daemon_shutdown',
      });
      const active = this.activeTurns.get(sessionId);
      if (active === undefined) continue;
      try {
        this.finalizeTurn(sessionId, active.turn.id, 'canceled', {
          code: 'daemon_shutdown',
          message: 'daemon shutting down',
        });
      } catch {
        // The next startup reconciliation converges anything left behind.
      }
    }
    for (const sessionId of this.workers.keys()) {
      this.gateway?.revokeSession(sessionId);
    }
    const workers = [...this.workers.values()];
    this.workers.clear();
    await Promise.allSettled(workers.map((worker) => worker.close()));
  }

  private initialModeFor(
    descriptor: AgentDescriptor,
    requested: string | undefined,
  ): string | undefined {
    const modes = descriptor.modes ?? [];
    if (modes.length === 0) {
      if (requested !== undefined && requested.length > 0) {
        throw new DaemonError('invalid_argument', `agent does not support modes: ${descriptor.id}`);
      }
      return undefined;
    }
    if (requested === undefined || requested.length === 0) return modes[0]?.id;
    if (!modes.some((mode) => mode.id === requested)) {
      throw new DaemonError('invalid_argument', `mode not supported: ${requested}`);
    }
    return requested;
  }

  private resolveMode(
    session: SessionRecord,
    descriptor: AgentDescriptor,
  ): string | undefined {
    const modes = descriptor.modes ?? [];
    if (modes.length === 0) return undefined;
    const desired = session.desiredMode;
    if (desired !== undefined && modes.some((mode) => mode.id === desired)) return desired;
    return modes[0]?.id;
  }

  private desiredFromSession(session: SessionRecord): DesiredModel {
    if (session.desiredModel !== undefined && session.desiredEffort !== undefined) {
      return {
        modelRef: session.desiredModel,
        effort: session.desiredEffort,
        source: session.desiredSource ?? 'default',
        updatedAt: session.desiredAt ?? session.updatedAt,
      };
    }
    return this.providers.defaultDesiredModel(session.agentId);
  }

  private async ensureWorker(session: SessionRecord): Promise<SessionWorker> {
    if (this.deletingSessions.has(session.id)) {
      throw new DaemonError('failed_precondition', `session is being deleted: ${session.id}`);
    }
    const existing = this.workers.get(session.id);
    if (existing !== undefined) return existing;
    const key = `${session.id}|${session.agentId}`;
    const pending = this.workerOpens.get(key);
    if (pending !== undefined) return pending;
    const request = this.openWorker(session).finally(() => {
      this.workerOpens.delete(key);
    });
    this.workerOpens.set(key, request);
    return request;
  }

  private async openWorker(session: SessionRecord): Promise<SessionWorker> {
    const workspace =
      session.projectPath === undefined
        ? await this.workspaces.allocate({
            sessionId: session.id,
            projectPath: this.options.home,
          })
        : {
            id: session.id,
            projectId: session.projectId ?? '',
            path: session.projectPath,
          };
    const adapter = this.options.registry.get(session.agentId);
    const transcriptSink =
      adapter.transcriptSource() === 'native-tail'
        ? {
            append: (lines: readonly NativeTranscriptLine[]) => {
              const kept = lines.filter((line) => {
                if (isSyntheticNoResponseLine(line.entry)) return false;
                if (line.turnId === undefined) return true;
                if ((line.subpath ?? '') !== '') return true;
                if (line.entry.isSidechain === true) return true;
                const active = this.activeTurns.get(session.id);
                if (
                  (active?.continuation === true && active.turn.id === line.turnId) ||
                  this.continuationTurns.get(session.id)?.has(line.turnId) === true
                ) {
                  if (isPureNativePromptEntry(line.entry)) return false;
                }
                if (
                  !this.events.hasLineUuid(
                    session.id,
                    acceptedUserLineUuid(line.turnId),
                  )
                ) {
                  return true;
                }
                return !isPureNativePromptEntry(line.entry);
              });
              if (kept.length === 0) return;
              const envelopes = this.events.appendLines(
                kept.map((line) => ({
                  sessionId: session.id,
                  ...(line.turnId === undefined ? {} : { turnId: line.turnId }),
                  nativeSessionId: line.nativeSessionId,
                  subpath: line.subpath ?? '',
                  provider: line.provider,
                  entry: line.entry,
                  createdAt: line.createdAt ?? this.now(),
                })),
              );
              for (const envelope of envelopes) this.bus.publishDurable(envelope);
            },
          }
        : undefined;
    const worker = new SessionWorker({
      adapter,
      sessionId: session.id,
      workspacePath: workspace.path,
      ...(transcriptSink === undefined ? {} : { transcriptSink }),
    });
    await worker.open();
    const current = this.sessions.get(session.id);
    if (
      current !== null &&
      (current.status === 'ended' || current.agentId !== session.agentId)
    ) {
      await worker.close();
      throw new DaemonError('failed_precondition', 'session changed while opening worker');
    }
    const raced = this.workers.get(session.id);
    if (raced !== undefined) {
      await worker.close();
      return raced;
    }
    this.workers.set(session.id, worker);
    return worker;
  }

  private rememberContinuationTurn(sessionId: string, turnId: string): void {
    let turns = this.continuationTurns.get(sessionId);
    if (turns === undefined) {
      turns = new Set();
      this.continuationTurns.set(sessionId, turns);
    }
    turns.add(turnId);
  }

  private forgetContinuationTurn(sessionId: string, turnId: string): void {
    const turns = this.continuationTurns.get(sessionId);
    if (turns === undefined) return;
    turns.delete(turnId);
    if (turns.size === 0) this.continuationTurns.delete(sessionId);
  }

  /**
   * Clean up a reserved continuation turn that failed before it ever started.
   * A record referenced by durable events is kept and marked failed instead of
   * being deleted; an untouched reserved row is removed so it cannot block
   * future turns. The continuation marker is always cleared here because no
   * provider transcript can exist for a turn that never started.
   */
  private discardReservedTurn(sessionId: string, turnId: string): void {
    const active = this.activeTurns.get(sessionId);
    if (active?.turn.id === turnId && !active.finalized) return;
    const turn = this.turns.get(turnId);
    if (turn !== null && turn.status === 'running') {
      if (this.events.hasTurnEvents(sessionId, turnId)) {
        this.turns.updateStatus(turnId, 'failed', this.now(), {
          code: 'internal',
          message: 'continuation turn failed to start',
        });
        if (active?.turn.id === turnId) this.discardActiveTurn(sessionId);
        const session = this.sessions.get(sessionId);
        if (
          session !== null &&
          session.status === 'running' &&
          !this.activeTurns.has(sessionId)
        ) {
          session.status = 'completed';
          session.activeTurnId = null;
          session.updatedAt = this.now();
          this.saveSession(session);
          this.emitDurable(
            sessionId,
            'session.status.changed',
            { status: 'completed' },
            turnId,
          );
        }
      } else {
        this.turns.delete(turnId);
      }
    }
    this.forgetContinuationTurn(sessionId, turnId);
  }

  private async runTurn(
    session: SessionRecord,
    turn: TurnRecord,
    input: string,
    resolution: SnapshotResolution,
    gatewayInfo?: GatewayTurnInfo,
    nativePlan?: NativeTurnPlan,
    command?: boolean,
    attachments: readonly TurnAttachmentInput[] = [],
    attachmentDelivery?: AttachmentDelivery,
  ): Promise<void> {
    this.promptSuggestions.clear(session.id);
    const worker = this.workers.get(session.id);
    if (worker === undefined) {
      this.finalizeTurn(session.id, turn.id, 'failed', {
        code: 'worker_missing',
        message: 'session worker is not available',
      });
      return;
    }
    const synth =
      worker.transcriptSource() === 'daemon-synthesis'
        ? this.synthesizerFor(session.id)
        : undefined;
    const descriptor = this.options.registry.describe(session.agentId);
    const protocol =
      resolution.snapshot.resolvedProtocol ??
      (descriptor.inboundProtocol === 'fake_jsonl'
        ? undefined
        : descriptor.inboundProtocol);
    const modelContextWindow =
      protocol === undefined
        ? undefined
        : this.providers.effectiveCapabilitiesFor(
            resolution.snapshot.modelRef,
            protocol,
          )?.contextWindow;
    let accumulated = '';
    let usage: TokenUsage | null = null;
    // Transient progress usage (e.g. Claude per-assistant-message usage) feeds
    // the live status line only; persisted usage still comes from final `usage`.
    let liveUsage: TokenUsage | null = null;
    let contextUsage: { usedTokens: number; windowTokens: number } | null = null;
    const activeBeforeRun = this.activeTurns.get(session.id);
    try {
      for await (const event of worker.runTurn({
        sessionId: session.id,
        turnId: turn.id,
        agentId: session.agentId,
        input,
        modelRef: resolution.snapshot.modelRef,
        effort: resolution.snapshot.effort,
        route: resolution.snapshot.route,
        ...(resolution.snapshot.mode === undefined
          ? {}
          : { mode: resolution.snapshot.mode }),
        ...(gatewayInfo === undefined ? {} : { gateway: gatewayInfo }),
        ...(nativePlan?.ref === undefined ? {} : { nativeContext: nativePlan.ref }),
        ...(nativePlan?.context === undefined ? {} : { context: nativePlan.context }),
        ...(command === true ? { command: true } : {}),
        ...(attachments.length === 0
          ? {}
          : {
              attachments: [...attachments],
              ...(attachmentDelivery === undefined ? {} : { attachmentDelivery }),
            }),
        ...(activeBeforeRun === undefined ? {} : { originalInput: activeBeforeRun.originalInput }),
        ...(activeBeforeRun?.continuation === true ? { continuation: true } : {}),
        ...(activeBeforeRun?.freshNativeContext === true
          ? { freshNativeContext: true }
          : {}),
        onPromptSuggestion: (text) => {
          this.promptSuggestions.offer(session.id, turn.id, text);
          this.releaseGatewayTurnAfterSuggestion(turn.id);
        },
      })) {
        const active = this.activeTurns.get(session.id);
        if (active === undefined || active.finalized) return;
        switch (event.type) {
          case 'delta': {
            accumulated += event.text;
            const item = this.appendDelta(active, event);
            synth?.agentEvent(event, { itemId: item.id });
            this.publishLive(
              session.id,
              'turn.delta',
              {
                turnId: turn.id,
                itemId: item.id,
                text: event.text,
                provider: item.provider ?? active.provider,
                ...(event.parentToolUseId === undefined
                  ? {}
                  : { parentToolUseId: event.parentToolUseId }),
              },
              turn.id,
            );
            break;
          }
          case 'item_started': {
            this.closeAgentMessage(active);
            synth?.agentEvent(event);
            const item = this.upsertTranscriptItem(active, event.item, turn.id);
            this.publishLive(session.id, 'turn.item.started', { turnId: turn.id, item }, turn.id);
            break;
          }
          case 'item_completed': {
            this.closeAgentMessage(active);
            synth?.agentEvent(event);
            const item = this.upsertTranscriptItem(active, event.item, turn.id);
            this.publishLive(session.id, 'turn.item.completed', { turnId: turn.id, item }, turn.id);
            break;
          }
          case 'tool_use': {
            this.closeAgentMessage(active);
            synth?.agentEvent(event);
            const item = this.upsertTranscriptItem(
              active,
              {
                type: 'toolCall',
                id: event.id,
                turnId: turn.id,
                name: event.name,
                kind: 'other',
                provider: active.provider,
                status: 'inProgress',
                input: event.input,
              },
              turn.id,
            );
            this.publishLive(session.id, 'turn.item.started', { turnId: turn.id, item }, turn.id);
            break;
          }
          case 'usage_progress': {
            const progressUsage: TokenUsage = {
              ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
              ...(event.cachedInputTokens === undefined
                ? {}
                : { cachedInputTokens: event.cachedInputTokens }),
              ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
              ...(event.requestCount === undefined ? {} : { requestCount: event.requestCount }),
            };
            if (
              progressUsage.inputTokens === undefined &&
              progressUsage.cachedInputTokens === undefined &&
              progressUsage.outputTokens === undefined &&
              progressUsage.requestCount === undefined
            ) {
              break;
            }
            liveUsage = addTokenUsage(liveUsage ?? {}, progressUsage);
            this.publishLive(session.id, 'turn.usage', { turnId: turn.id, usage: liveUsage }, turn.id);
            break;
          }
          case 'usage': {
            const recordUsage: TokenUsage = {
              ...(event.inputTokens === undefined ? {} : { inputTokens: event.inputTokens }),
              ...(event.cachedInputTokens === undefined
                ? {}
                : { cachedInputTokens: event.cachedInputTokens }),
              ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
              requestCount: event.requestCount ?? 1,
            };
            const modelRef = active.liveModelRef ?? active.turn.snapshot?.modelRef;
            this.usages.insert({
              sessionId: session.id,
              turnId: turn.id,
              agentId: active.agentId,
              providerId: modelRef?.providerId ?? '',
              modelId: modelRef?.modelId ?? '',
              createdAt: this.now(),
              inputTokens: Math.max(0, event.inputTokens ?? 0),
              cachedInputTokens: Math.max(0, event.cachedInputTokens ?? 0),
              outputTokens: Math.max(0, event.outputTokens ?? 0),
              requestCount: Math.max(0, event.requestCount ?? 1),
            });
            usage = addTokenUsage(usage ?? {}, recordUsage);
            this.publishLive(session.id, 'turn.usage', { turnId: turn.id, usage }, turn.id);
            break;
          }
          case 'context_usage': {
            const windowTokens = event.windowTokens ?? modelContextWindow;
            if (
              windowTokens === undefined ||
              windowTokens <= 0 ||
              event.usedTokens <= 0
            ) {
              break;
            }
            contextUsage = {
              usedTokens: Math.max(0, Math.round(event.usedTokens)),
              windowTokens,
            };
            this.publishLive(
              session.id,
              'turn.usage',
              {
                turnId: turn.id,
                ...(usage === null ? {} : { usage }),
                contextUsage,
              },
              turn.id,
            );
            break;
          }
          case 'permission_request': {
            await this.blockForPermission(session.id, turn.id, event, active);
            break;
          }
          case 'plan_proposed': {
            if (event.text.trim().length > 0) {
              active.proposedPlan = {
                text: event.text,
                ...(event.contextUsage === undefined
                  ? {}
                  : { contextUsage: event.contextUsage }),
              };
            }
            break;
          }
          case 'plan_approval_request': {
            await this.blockForPlanApproval(session.id, turn.id, event, active);
            break;
          }
          case 'mode_observed': {
            const current = this.sessions.get(session.id);
            if (current === null) break;
            const modes = descriptor.modes ?? [];
            if (!modes.some((candidate) => candidate.id === event.mode)) break;
            if (current.desiredMode === event.mode) {
              active.liveMode = event.mode;
              break;
            }
            const previousMode = current.desiredMode;
            current.desiredMode = event.mode;
            current.desiredSource = 'agent_observed';
            current.desiredAt = this.now();
            active.liveMode = event.mode;
            this.saveSession(current);
            this.emitDurable(
              session.id,
              'session.mode.changed',
              {
                mode: event.mode,
                previousMode: previousMode ?? '',
                effectiveAt: 'current_turn',
                reason: 'agent_observed',
                restart: false,
                turnId: turn.id,
              },
              turn.id,
            );
            break;
          }
          case 'native_context': {
            const plannedSessionId = active.plan?.ref?.nativeSessionId;
            if (
              plannedSessionId !== undefined &&
              event.ref.nativeSessionId !== plannedSessionId
            ) {
              active.rebound = true;
            }
            this.nativeContext.onNativeEvent(
              session,
              event,
              active.plan?.transferId === undefined
                ? undefined
                : { transferId: active.plan.transferId },
            );
            break;
          }
          case 'local_command': {
            synth?.agentEvent(event);
            break;
          }
          case 'context_compaction': {
            synth?.agentEvent(event);
            break;
          }
          case 'completed': {
            this.closeAgentMessage(active);
            synth?.agentEvent(event);
            const transcriptText = active.transcript
              .filter(
                (item): item is Extract<typeof item, { type: 'agentMessage' }> =>
                  item.type === 'agentMessage',
              )
              .map((item) => item.text)
              .join('');
            const finalText =
              event.text.length > 0
                ? event.text
                : accumulated.length > 0
                  ? accumulated
                  : transcriptText;
            const hasTextItem = active.transcript.some(
              (item) => item.type === 'agentMessage' && item.text.length > 0,
            );
            if (!hasTextItem && finalText.length > 0) {
              this.upsertTranscriptItem(
                active,
                {
                  type: 'agentMessage',
                  id: randomUUID(),
                  turnId: turn.id,
                  text: finalText,
                  provider: active.provider,
                  status: 'completed',
                },
                turn.id,
              );
            }
            this.markTranscriptTerminal(active, 'completed');
            this.finalizeTurn(session.id, turn.id, 'completed', {
              turnId: turn.id,
              usage,
              modelRef: active.liveModelRef ?? resolution.snapshot.modelRef,
              route: resolution.snapshot.route,
              fallback: false,
              ...(contextUsage === null ? {} : { contextUsage }),
            });
            return;
          }
          case 'error': {
            const status = active.cancelRequested || event.code === 'canceled' ? 'canceled' : 'failed';
            this.closeAgentMessage(active);
            synth?.agentEvent(event);
            this.markTranscriptTerminal(active, status);
            this.finalizeTurn(session.id, turn.id, status, {
              ...(event.code === undefined ? {} : { code: event.code }),
              message: event.message,
              ...(usage === null ? {} : { usage }),
              ...(contextUsage === null ? {} : { contextUsage }),
            });
            return;
          }
          default:
            break;
        }
      }
      const active = this.activeTurns.get(session.id);
      if (active !== undefined && !active.finalized) {
        this.closeAgentMessage(active);
        this.markTranscriptTerminal(active, 'failed');
        this.finalizeTurn(session.id, turn.id, 'failed', {
          code: 'worker_exit',
          message: 'worker ended without a terminal event',
          ...(usage === null ? {} : { usage }),
          ...(contextUsage === null ? {} : { contextUsage }),
        });
      }
    } catch (error) {
      const active = this.activeTurns.get(session.id);
      if (active !== undefined && !active.finalized) {
        this.closeAgentMessage(active);
        this.markTranscriptTerminal(active, 'failed');
      }
      this.finalizeTurn(session.id, turn.id, 'failed', {
        code: 'internal',
        message: error instanceof Error ? error.message : 'turn failed',
        ...(usage === null ? {} : { usage }),
        ...(contextUsage === null ? {} : { contextUsage }),
      });
    } finally {
      synth?.endTurn(turn.id);
    }
  }

  private appendDelta(
    active: ActiveTurn,
    event: { text: string; itemId?: string; provider?: string; parentToolUseId?: string | null },
  ): TranscriptItem {
    let item =
      active.openAgentMessageId === null
        ? undefined
        : active.itemsById.get(active.openAgentMessageId);
    if (
      item !== undefined &&
      event.itemId !== undefined &&
      item.id !== event.itemId
    ) {
      // A new provider item id starts a new transcript item. This keeps output
      // produced after a steered user message after that message instead of
      // merging it back into the earlier assistant bubble.
      this.closeAgentMessage(active);
      item = undefined;
    }
    if (item === undefined || item.type !== 'agentMessage') {
      const id = event.itemId ?? randomUUID();
      item = {
        type: 'agentMessage',
        id,
        turnId: active.turn.id,
        text: '',
        provider: event.provider ?? active.provider,
        status: 'inProgress',
        ...(event.parentToolUseId === undefined
          ? {}
          : { parentToolUseId: event.parentToolUseId }),
      };
      active.transcript.push(item);
      active.itemsById.set(id, item);
      active.openAgentMessageId = id;
    }
    item.text += event.text;
    item.status = 'inProgress';
    return item;
  }

  private closeAgentMessage(active: ActiveTurn): void {
    active.openAgentMessageId = null;
  }

  private upsertTranscriptItem(
    active: ActiveTurn,
    item: TranscriptItem,
    turnId: string,
  ): TranscriptItem {
    const normalized = {
      ...item,
      turnId: item.turnId ?? turnId,
      provider: item.provider ?? active.provider,
    } as TranscriptItem;
    const existing = active.itemsById.get(normalized.id);
    if (existing !== undefined) {
      const merged = mergeTranscriptItem(existing, normalized);
      const index = active.transcript.findIndex((entry) => entry.id === normalized.id);
      if (index >= 0) active.transcript[index] = merged;
      active.itemsById.set(normalized.id, merged);
      return merged;
    }
    active.transcript.push(normalized);
    active.itemsById.set(normalized.id, normalized);
    return normalized;
  }

  private markTranscriptTerminal(
    active: ActiveTurn,
    status: 'completed' | 'failed' | 'canceled',
  ): void {
    for (const item of active.transcript) {
      if (item.status === 'inProgress' || item.status === undefined) {
        item.status = status;
      }
      if (item.completedAt === undefined) item.completedAt = this.now();
    }
  }

  private async blockForPermission(
    sessionId: string,
    turnId: string,
    event: { requestId: string; kind: string; detail: string },
    active: ActiveTurn,
  ): Promise<void> {
    const now = this.now();
    const permissionId = this.permissions.create({
      sessionId,
      turnId,
      status: 'pending',
      request: { requestId: event.requestId, kind: event.kind, detail: event.detail },
      resolution: null,
      createdAt: now,
      resolvedAt: null,
    });
    const session = this.sessions.get(sessionId);
    if (session !== null) {
      const transitioned = transition(session, { type: 'permissionRequested' });
      if (transitioned.ok) {
        session.status = transitioned.state.status;
        session.updatedAt = now;
        this.saveSession(session);
      }
    }
    this.emitDurable(sessionId, 'session.status.changed', { status: 'pending' }, turnId);
    this.emitDurable(
      sessionId,
      'permission.requested',
      {
        permissionId,
        requestId: event.requestId,
        kind: event.kind,
        detail: event.detail,
      },
      turnId,
    );
    await new Promise<boolean>((resolve) => {
      this.pendingPermissions.set(permissionId, { resolve });
    });
    if (active.finalized) {
      this.pendingPermissions.delete(permissionId);
      return;
    }
  }

  private finalizeTurn(
    sessionId: string,
    turnId: string,
    status: 'completed' | 'failed' | 'canceled',
    details: Record<string, unknown>,
  ): void {
    const active = this.activeTurns.get(sessionId);
    if (active === undefined || active.finalized || active.turn.id !== turnId) return;
    active.finalized = true;
    if (status !== 'completed') this.promptSuggestions.clear(sessionId);
    const now = this.now();
    const session = this.sessions.get(sessionId);
    if (session?.projectPath !== undefined) {
      this.gitInfo.invalidateWorkspace(session.projectPath);
    }
    if (session !== null) {
      session.status = 'completed';
      session.activeTurnId = null;
      session.updatedAt = now;
      this.saveSession(session);
    }
    const error =
      status === 'failed'
        ? {
            ...(typeof details.code === 'string' ? { code: details.code } : {}),
            message: typeof details.message === 'string' ? details.message : 'turn failed',
          }
        : null;
    const usage =
      typeof details.usage === 'object' && details.usage !== null
        ? (details.usage as TokenUsage)
        : null;
    this.turns.updateStatus(turnId, status, now, error, usage);
    const finalWorker = this.workers.get(sessionId);
    if (session !== null && finalWorker !== undefined) {
      this.drainNative(session, finalWorker, turnId);
    }
    this.ensureFallbackUserLine(sessionId, turnId, active, session, now);
    for (const permission of this.permissions.listPending(sessionId)) {
      this.permissions.resolve(permission.id, false, now);
      const pending = this.pendingPermissions.get(permission.id);
      this.pendingPermissions.delete(permission.id);
      pending?.resolve(false);
      this.emitDurable(sessionId, 'permission.resolved', {
        permissionId: permission.id,
        allow: false,
        canceled: true,
      });
    }
    this.cancelPendingPlanApprovals(sessionId, {
      turnId,
      status: 'canceled',
      error: status === 'canceled' ? 'turn_canceled' : 'turn_ended',
    });
    this.discardActiveTurn(sessionId);
    if (establishesNativeContext(status) && active.deferred === undefined) {
      const worker = this.workers.get(sessionId);
      if (worker !== undefined) this.establishedWorkers.add(worker);
    }
    if (session !== null) {
      this.emitDurable(sessionId, 'session.status.changed', { status: 'completed' }, turnId);
    }
    const eventType =
      status === 'completed' ? 'turn.completed' : status === 'canceled' ? 'turn.canceled' : 'turn.failed';
    const payload = Object.fromEntries(
      Object.entries(details).filter(([key]) => key !== 'transcript' && key !== 'text'),
    );
    this.emitDurable(sessionId, eventType, { turnId, ...payload }, turnId);
    if (session !== null) {
      this.nativeContext.onTurnFinalized(session, status, {
        ...(error === null ? {} : { error: error.message }),
        ...(active.plan === undefined ? {} : { plan: active.plan }),
        ...(active.deferred === undefined ? {} : { deferred: true }),
        ...(active.rebound === true ? { rebound: true } : {}),
      });
    }
    if (active.turn.snapshot?.route === 'gateway') {
      if (status === 'completed' && session?.agentId === 'claude') {
        this.deferGatewayTurnRevoke(turnId);
      } else {
        this.gateway?.revokeTurn(turnId);
      }
    }
    if (status === 'failed') {
      const worker = this.workers.get(sessionId);
      this.workers.delete(sessionId);
      if (worker !== undefined) void worker.close().catch(() => undefined);
    }
    if (status === 'completed' && session !== null && active.proposedPlan !== undefined) {
      this.createPostTurnPlanApproval(session, active);
    }
  }

  private createPostTurnPlanApproval(session: SessionRecord, active: ActiveTurn): void {
    let descriptor: AgentDescriptor;
    try {
      descriptor = this.options.registry.describe(session.agentId);
    } catch {
      return;
    }
    const planApproval = descriptor.planApproval;
    const proposed = active.proposedPlan;
    if (
      planApproval === undefined ||
      planApproval.placement !== 'post_turn' ||
      proposed === undefined ||
      proposed.text.trim().length === 0
    ) {
      return;
    }
    const now = this.now();
    const record: PlanApprovalRecord = {
      id: randomUUID(),
      sessionId: session.id,
      turnId: active.turn.id,
      placement: 'post_turn',
      status: 'pending',
      plan: proposed.text,
      options: [...planApproval.options],
      contextUsage: proposed.contextUsage ?? null,
      selectedOptionId: null,
      feedback: null,
      targetMode: null,
      resultTurnId: null,
      error: null,
      createdAt: now,
      resolvedAt: null,
    };
    this.planApprovals.create(record);
    this.pendingPlanApprovals.set(record.id, { record });
    this.emitDurable(
      session.id,
      'plan.approval.requested',
      {
        approvalId: record.id,
        placement: 'post_turn',
        plan: record.plan,
        options: record.options,
        ...(record.contextUsage === null ? {} : { contextUsage: record.contextUsage }),
        turnId: record.turnId,
      },
      record.turnId,
    );
  }

  private async blockForPlanApproval(
    sessionId: string,
    turnId: string,
    event: {
      approvalId: string;
      plan: string;
      options: readonly PlanApprovalOption[];
      contextUsage?: PlanContextUsage;
    },
    active: ActiveTurn,
  ): Promise<void> {
    const descriptor = this.options.registry.describe(active.agentId);
    const planApproval = descriptor.planApproval;
    if (planApproval === undefined || planApproval.placement !== 'in_turn') return;
    const session = this.sessions.get(sessionId);
    const worker = this.workers.get(sessionId);
    if (session !== null && worker !== undefined) {
      // Mirror the planning output that produced this plan before the card row.
      // Native transcripts are otherwise drained at turn end, which would place
      // the approval card before every tool call it followed.
      this.synthesizers.get(sessionId)?.flushPending();
      this.drainNative(session, worker, turnId);
    }
    const now = this.now();
    const record: PlanApprovalRecord = {
      id: event.approvalId,
      sessionId,
      turnId,
      placement: 'in_turn',
      status: 'pending',
      plan: event.plan,
      options: [...event.options],
      contextUsage: event.contextUsage ?? null,
      selectedOptionId: null,
      feedback: null,
      targetMode: null,
      resultTurnId: null,
      error: null,
      createdAt: now,
      resolvedAt: null,
    };
    this.planApprovals.create(record);
    if (session !== null) {
      const transitioned = transition(session, { type: 'permissionRequested' });
      if (transitioned.ok) {
        session.status = transitioned.state.status;
        session.updatedAt = now;
        this.saveSession(session);
      }
    }
    this.emitDurable(sessionId, 'session.status.changed', { status: 'pending' }, turnId);
    this.emitDurable(
      sessionId,
      'plan.approval.requested',
      {
        approvalId: record.id,
        placement: 'in_turn',
        plan: record.plan,
        options: record.options,
        ...(record.contextUsage === null ? {} : { contextUsage: record.contextUsage }),
        turnId,
      },
      turnId,
    );
    await new Promise<SwitchResult>((resolve) => {
      this.pendingPlanApprovals.set(record.id, { record, settle: resolve });
    });
    if (active.finalized) this.pendingPlanApprovals.delete(record.id);
  }

  /**
   * If the SDK mirror dropped the user line for this turn, persist a fallback
   * line so history never loses the prompt. The parser prefers a real line.
   */
  private ensureFallbackUserLine(
    sessionId: string,
    turnId: string,
    active: ActiveTurn,
    session: SessionRecord | null,
    now: number,
  ): void {
    const worker = this.workers.get(sessionId);
    const source = worker?.transcriptSource();
    if (source !== 'native-tail') return;
    if (active.continuation === true) return;
    if (active.originalInput.length === 0) return;
    if (this.events.hasLineTypeForTurn(sessionId, turnId, 'user')) return;
    const ledger =
      session === null
        ? null
        : this.nativeContexts.get({
            sessionId,
            agentId: session.agentId,
            route: this.nativeContext.routeFor(sessionId),
          });
    const uuid = `agentgo-fallback-${turnId}`;
    const envelopes = this.events.appendLines([
      {
        sessionId,
        turnId,
        nativeSessionId: ledger?.nativeSessionId ?? '',
        provider: active.provider,
        entry: {
          type: 'user',
          uuid,
          parentUuid: null,
          timestamp: new Date(now).toISOString(),
          sessionId,
          agentgoSynthetic: true,
          agentgoProvider: active.provider,
          agentgoFallback: true,
          message: { role: 'user', content: active.originalInput },
        },
        createdAt: now,
      },
    ]);
    for (const envelope of envelopes) this.bus.publishDurable(envelope);
  }

  private drainNative(session: SessionRecord, worker: SessionWorker, turnId?: string): void {
    try {
      const files = worker.nativeTranscriptFiles();
      if (files.length === 0) return;
      const continuation =
        turnId !== undefined &&
        this.continuationTurns.get(session.id)?.has(turnId) === true;
      this.nativeTailer.drain({
        session,
        files,
        route: this.nativeContext.routeFor(session.id),
        ...(turnId === undefined ? {} : { turnId }),
        ...(continuation ? { continuation: true } : {}),
      });
    } catch {
      // Tailing is best-effort; the ledger decides whether native resume is usable.
    }
  }

  private synthesizerFor(sessionId: string): DaemonLineSynthesizer {
    const existing = this.synthesizers.get(sessionId);
    if (existing !== undefined) return existing;
    const synthesizer = new DaemonLineSynthesizer({
      sessionId,
      events: this.events,
      publishDurable: (event) => this.bus.publishDurable(event),
      now: this.now,
    });
    this.synthesizers.set(sessionId, synthesizer);
    return synthesizer;
  }

  private saveSession(session: SessionRecord): void {
    session.updatedAt = this.nextChangeTime();
    this.sessions.save(session);
    this.emitDurable(
      session.id,
      'session.updated',
      { session: toProtoSessionJson(session) },
      session.activeTurnId ?? undefined,
    );
    this.bus.publishCatalog();
  }

  /** Strictly increasing catalog change time shared by sessions and tombstones. */
  private nextChangeTime(): number {
    const value = Math.max(this.now(), this.lastCatalogAt + 1);
    this.lastCatalogAt = value;
    return value;
  }

  /** Stable identifier for the current SQLite store (changes when recreated). */
  storeEpoch(): string {
    return this.storeEpochValue;
  }

  observeCatalog(listener: () => void): () => void {
    return this.bus.subscribeCatalog(listener);
  }

  sessionSummary(): SessionSummary {
    const { running, pending } = this.sessions.countActiveByStatus();
    return { running, pending };
  }

  /**
   * 当前运行中与待确认会话数量。先发一份快照，之后只在数量变化时推送；
   * 目录变更可能与本订阅无关（如改标题），重算后相同则不推送。
   */
  async *watchSessionSummary(signal?: AbortSignal): AsyncIterable<SessionSummary> {
    let dirty = true;
    let wake: (() => void) | null = null;
    const notify = (): void => {
      dirty = true;
      const resolve = wake;
      wake = null;
      resolve?.();
    };
    const unsubscribe = this.bus.subscribeCatalog(notify);
    signal?.addEventListener('abort', notify, { once: true });
    try {
      let last: SessionSummary | null = null;
      while (signal?.aborted !== true) {
        if (!dirty) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        dirty = false;
        const next = this.sessionSummary();
        if (last !== null && last.running === next.running && last.pending === next.pending) {
          continue;
        }
        last = next;
        yield next;
      }
    } finally {
      unsubscribe();
      signal?.removeEventListener('abort', notify);
    }
  }

  private emitDurable(
    sessionId: string,
    type: string,
    payload: unknown,
    turnId?: string,
  ): EventEnvelope {
    const event = this.events.appendDaemonEvent({
      sessionId,
      ...(turnId === undefined ? {} : { turnId }),
      type,
      payload,
      createdAt: this.now(),
    });
    this.bus.publishDurable(event);
    return event;
  }

  /**
   * The Claude SDK may issue the post-turn suggestion request through the
   * gateway right after the result. Keep the turn token valid for the adapter's
   * suggestion window; a suggestion callback or shutdown releases it sooner.
   */
  private deferGatewayTurnRevoke(turnId: string): void {
    const gateway = this.gateway;
    if (gateway === null) return;
    const existing = this.gatewayRevokeTimers.get(turnId);
    if (existing !== undefined) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.gatewayRevokeTimers.delete(turnId);
      gateway.revokeTurn(turnId);
    }, GATEWAY_SUGGESTION_REVOKE_DELAY_MS);
    timer.unref?.();
    this.gatewayRevokeTimers.set(turnId, timer);
  }

  private releaseGatewayTurnAfterSuggestion(turnId: string): void {
    const timer = this.gatewayRevokeTimers.get(turnId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.gatewayRevokeTimers.delete(turnId);
    this.gateway?.revokeTurn(turnId);
  }

  private promptSuggestionEligible(sessionId: string, turnId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (session === null || session.endedAt !== null || session.status !== 'completed') {
      return false;
    }
    if (this.activeTurns.has(sessionId)) return false;
    const turn = this.turns.get(turnId);
    if (turn === null || turn.sessionId !== sessionId || turn.status !== 'completed') {
      return false;
    }
    const turns = this.turns.listBySession(sessionId);
    return turns[turns.length - 1]?.id === turnId;
  }

  private publishLive(
    sessionId: string,
    type: string,
    payload: unknown,
    turnId?: string,
  ): void {
    this.bus.publishLive({
      sessionId,
      ...(turnId === undefined ? {} : { turnId }),
      type,
      payload,
      createdAt: this.now(),
    });
  }
}
