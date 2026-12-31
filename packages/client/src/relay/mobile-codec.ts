import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { record } from '@agentgo/core/json';
import {
  DaemonErrorCode,
  ProviderUsageAmountSchema,
  ProviderUsageKind,
  ProviderUsageRefSchema,
  ProviderUsageSchema,
  ProviderUsageState,
  ProviderUsageWindowSchema,
  ProviderUsageWindowStatus,
} from '@agentgo/proto/daemon';
import {
  AddProjectCallSchema,
  AddProjectResultSchema,
  AgentCommandSchema,
  AvailabilityState,
  BrowseDirSchema,
  BrowseDirsCallSchema,
  BrowseDirsResultSchema,
  CommandState,
  EffortLevel,
  Route,
} from '@agentgo/proto/relay';
import {
  AgentNativeContextSchema,
  AgentSchema,
  ListAgentsResultSchema,
  AttachmentMetaSchema,
  BranchSchema,
  ListBranchesResultSchema,
  ChangeSchema,
  GetChangesResultSchema,
  GetChangeDiffCallSchema,
  GetChangeDiffResultSchema,
  ReadWorkspaceFileCallSchema,
  ReadWorkspaceFileResultSchema,
  StageWorkspaceContentCallSchema,
  StageWorkspaceContentResultSchema,
  WorkspaceContentKind as WireWorkspaceContentKind,
  ListCommandsResultSchema,
  CreateFileSessionCallSchema,
  CreateFileSessionResultSchema,
  CreateProjectSessionCallSchema,
  CreateProjectSessionResultSchema,
  GetProjectSessionPreferencesCallSchema,
  RecordProjectSelectionCallSchema,
  RecordProjectSelectionResultSchema,
  GetProjectSessionPreferencesResultSchema,
  ProjectSessionPreferencesSchema,
  ProjectSessionPreferenceField,
  SessionPreferenceSelectionSchema,
  SetProjectSessionDefaultCallSchema,
  SetProjectSessionDefaultResultSchema,
  DetectAgentsCallSchema,
  DetectAgentsResultSchema,
  EmptyResultSchema,
  EventSchema,
  EventType,
  LiveEventType,
  DirEntrySchema,
  ListDirCallSchema,
  ListDirResultSchema,
  GetChangesCallSchema,
  GetProjectCallSchema,
  GetSessionCallSchema,
  GetStorageSettingsCallSchema,
  GetStorageSettingsResultSchema,
  GetUsageStatsCallSchema,
  GetUsageStatsResultSchema,
  InterruptTurnCallSchema,
  OpenUrlOnComputerCallSchema,
  SteerTurnCallSchema,
  SteerTurnResultSchema,
  ListAgentsCallSchema,
  ListBranchesCallSchema,
  ListCommandsCallSchema,
  AuthorizedAiCallSchema,
  GetAiRecipientCallSchema,
  GetAiRecipientResultSchema,
  ListModelsCallSchema,
  ListProjectSessionsCallSchema,
  ListProjectSessionsResultSchema,
  ListProjectsCallSchema,
  ListProvidersCallSchema,
  ListUsagesCallSchema,
  ListUsagesResultSchema,
  GetProviderUsageCallSchema,
  GetProviderUsageResultSchema,
  ListSessionEventsCallSchema,
  ListSessionsCallSchema,
  ListWorktreesCallSchema,
  LiveEventSchema,
  ModesSchema,
  ModelAvailabilitySchema,
  ListModelsResultSchema,
  ProviderModelDefaultsSchema,
  OfficialSubscriptionSchema,
  PingCallSchema,
  PingResultSchema,
  GetProjectResultSchema,
  ProjectSchema,
  ListProjectsResultSchema,
  ProviderEndpointSchema,
  ProviderSchema,
  ListProvidersResultSchema,
  ReadAttachmentCallSchema,
  ReadAttachmentResultSchema,
  RequestSchema,
  RespondPermissionCallSchema,
  RespondPlanApprovalCallSchema,
  RespondPlanApprovalResultSchema,
  DaemonPushSchema,
  ResponseSchema,
  RowKind,
  ListSessionEventsResultSchema,
  SessionGitState,
  SessionGitStatusSchema,
  SessionNativeContextSchema,
  GetSessionResultSchema,
  SessionSchema,
  SessionStatus,
  ListSessionsResultSchema,
  SetSessionAgentCallSchema,
  SetSessionAgentResultSchema,
  SetSessionModeCallSchema,
  SetSessionModeResultSchema,
  SwitchEffectiveAt,
  SwitchStrategy,
  SetSessionModelCallSchema,
  SetSessionModelResultSchema,
  SetSessionTitleCallSchema,
  SetSessionTitleResultSchema,
  DeleteSessionCallSchema,
  DeleteSessionResultSchema,
  StageAttachmentAbortCallSchema,
  StageAttachmentBeginCallSchema,
  StageAttachmentBeginResultSchema,
  StageAttachmentChunkCallSchema,
  StageAttachmentChunkResultSchema,
  StageAttachmentCommitCallSchema,
  StageAttachmentCommitResultSchema,
  StartTurnCallSchema,
  StartTurnResultSchema,
  StorageSettingsSchema,
  SyncSubscriptionsCallSchema,
  SyncSubscriptionsResultSchema,
  SessionEventsChangedSchema,
  SessionsChangedSchema,
  ResubscribeRequiredSchema,
  SessionDeletionSchema,
  SessionChangeSchema,
  ListSessionChangesCallSchema,
  ListSessionChangesResultSchema,
  TurnSchema,
  TurnStatus as WireTurnStatus,
  UpdateStorageSettingsCallSchema,
  UpdateStorageSettingsResultSchema,
  UsageBucketSchema,
  UsageFacetSchema,
  UsageGranularity as WireUsageGranularity,
  UsageTotalsSchema,
  WorktreeSchema,
  ListWorktreesResultSchema,
  ImportAgentSchema,
  ImportProjectSchema,
  ImportSessionSchema,
  ImportSessionCallSchema,
  ImportSessionResultSchema,
  ListImportAgentsCallSchema,
  ListImportAgentsResultSchema,
  ListImportProjectsCallSchema,
  ListImportProjectsResultSchema,
  ListImportSessionsCallSchema,
  ListImportSessionsResultSchema,
} from '@agentgo/proto/relay';
import type {
  Agent as WireAgent,
  Event as WireEvent,
  LiveEvent as WireLiveEvent,
  ModelAvailability as WireModelAvailability,
  Request as WireRequest,
  Response as WireResponse,
  Session as WireSession,
  SessionChange as WireSessionChange,
  UsageBucket as WireUsageBucket,
  UsageFacet as WireUsageFacet,
  UsageTotals as WireUsageTotals,
  AgentCommand as WireAgentCommand,
  ImportAgent as WireImportAgent,
  ImportProject as WireImportProject,
  ImportSession as WireImportSession,
} from '@agentgo/proto/relay';
import type {
  MobileAgent,
  MobileBranch,
  MobileBrowseDirsResult,
  MobileChange,
  MobileChangeDiff,
  MobileChangesResult,
  MobileDirEntry,
  MobileDirResult,
  MobileEvent,
  MobileImportAgent,
  MobileImportPage,
  MobileImportProject,
  MobileImportSession,
  MobileWorkspaceFileContent,
  MobileLiveEvent,
  MobileMethod,
  MobileModelAvailability,
  MobileProviderModelDefaults,
  MobileOfficialSubscription,
  MobileProject,
  MobileProvider,
  MobileProviderUsage,
  MobileProviderUsageResult,
  MobileUsagesResult,
  MobileProviderUsageRefKind,
  MobileProviderUsageState,
  MobilePush,
  MobileRequest,
  MobileResponse,
  MobileSession,
  MobileSessionChange,
  MobileSessionChangesPage,
  MobileStagedWorkspaceContent,
  MobileSessionStatus as MobileSessionStatusValue,
  MobileStorageSettings,
  MobileUsageBucket,
  MobileUsageFacet,
  MobileUsageGranularity,
  MobileUsageStatsResult,
  MobileUsageTotals,
  MobileWorktree,
} from '@agentgo/core/mobile';
import { WORKSPACE_TRANSFER_PROGRESS_EVENT } from '@agentgo/core/mobile';
import type { AgentCommand, AgentCommandState } from '@agentgo/core/agent-command';
import { fromBase64, toBase64 } from '@agentgo/crypto';
import { int64, number64 } from './wire.js';

function switchEffectiveAtFromWire(value: SwitchEffectiveAt): 'current_turn' | 'next_turn' {
  return value === SwitchEffectiveAt.CURRENT_TURN ? 'current_turn' : 'next_turn';
}

function switchEffectiveAtToWire(value: unknown): SwitchEffectiveAt {
  return value === 'current_turn'
    ? SwitchEffectiveAt.CURRENT_TURN
    : SwitchEffectiveAt.NEXT_TURN;
}

function switchStrategyFromWire(value: SwitchStrategy): 'live' | 'restart' | 'none' {
  if (value === SwitchStrategy.LIVE) return 'live';
  if (value === SwitchStrategy.RESTART) return 'restart';
  return 'none';
}

function switchStrategyToWire(value: unknown): SwitchStrategy {
  if (value === 'live') return SwitchStrategy.LIVE;
  if (value === 'restart') return SwitchStrategy.RESTART;
  return SwitchStrategy.NONE;
}

type ModelRef = NonNullable<MobileSession['desiredModel']>;
type EffortLevelValue = NonNullable<MobileSession['desiredEffort']>;
type RouteValue = MobileModelAvailability['route'];
type AvailabilityValue = MobileModelAvailability['state'];
type TurnStatusValue = 'running' | 'completed' | 'failed' | 'canceled';

type MobileAttachmentMeta = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
};

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function optNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function bool(value: unknown): boolean {
  return value === true;
}

function optBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function stringArray(value: unknown): string[] {
  return array(value).filter((item): item is string => typeof item === 'string');
}

function effortToWire(value: EffortLevelValue): EffortLevel {
  switch (value) {
    case 'low':
      return EffortLevel.LOW;
    case 'medium':
      return EffortLevel.MEDIUM;
    case 'high':
      return EffortLevel.HIGH;
    case 'xhigh':
      return EffortLevel.XHIGH;
    case 'max':
      return EffortLevel.MAX;
    case 'ultra':
      return EffortLevel.ULTRA;
    case 'persistent':
      return EffortLevel.PERSISTENT;
  }
}

function effortFromWire(value: EffortLevel): EffortLevelValue {
  switch (value) {
    case EffortLevel.LOW:
      return 'low';
    case EffortLevel.MEDIUM:
      return 'medium';
    case EffortLevel.HIGH:
      return 'high';
    case EffortLevel.XHIGH:
      return 'xhigh';
    case EffortLevel.MAX:
      return 'max';
    case EffortLevel.ULTRA:
      return 'ultra';
    case EffortLevel.PERSISTENT:
      return 'persistent';
    default:
      throw new Error(`unknown effort level: ${value}`);
  }
}

function routeToWire(value: RouteValue): Route {
  return value === 'gateway' ? Route.GATEWAY : Route.NATIVE;
}

function routeFromWire(value: Route): RouteValue {
  switch (value) {
    case Route.GATEWAY:
      return 'gateway';
    case Route.NATIVE:
      return 'native';
    default:
      throw new Error(`unknown route: ${value}`);
  }
}

function availabilityToWire(value: AvailabilityValue): AvailabilityState {
  switch (value) {
    case 'available':
      return AvailabilityState.AVAILABLE;
    case 'degraded':
      return AvailabilityState.DEGRADED;
    case 'unavailable':
      return AvailabilityState.UNAVAILABLE;
  }
}

function availabilityFromWire(value: AvailabilityState): AvailabilityValue {
  switch (value) {
    case AvailabilityState.AVAILABLE:
      return 'available';
    case AvailabilityState.DEGRADED:
      return 'degraded';
    case AvailabilityState.UNAVAILABLE:
      return 'unavailable';
    default:
      throw new Error(`unknown availability state: ${value}`);
  }
}

function sessionStatusToWire(value: MobileSessionStatusValue): SessionStatus {
  switch (value) {
    case 'completed':
      return SessionStatus.COMPLETED;
    case 'running':
      return SessionStatus.RUNNING;
    case 'pending':
      return SessionStatus.PENDING;
    case 'ended':
      return SessionStatus.ENDED;
  }
}

function sessionStatusFromWire(value: SessionStatus): MobileSessionStatusValue {
  switch (value) {
    case SessionStatus.COMPLETED:
      return 'completed';
    case SessionStatus.RUNNING:
      return 'running';
    case SessionStatus.PENDING:
      return 'pending';
    case SessionStatus.ENDED:
      return 'ended';
    default:
      throw new Error(`unknown session status: ${value}`);
  }
}

function rowKindToWire(value: 'line' | 'daemon'): RowKind {
  return value === 'line' ? RowKind.LINE : RowKind.DAEMON;
}

function rowKindFromWire(value: RowKind): 'line' | 'daemon' | undefined {
  switch (value) {
    case RowKind.LINE:
      return 'line';
    case RowKind.DAEMON:
      return 'daemon';
    default:
      return undefined;
  }
}

// Durable 事件两套词汇：1–99 为 transcript 行类型，100 起为 Daemon 生命周期事件。
const DURABLE_EVENT_TYPES: ReadonlyMap<string, EventType> = new Map([
  ['user', EventType.LINE_USER],
  ['assistant', EventType.LINE_ASSISTANT],
  ['system', EventType.LINE_SYSTEM],
  ['attachment', EventType.LINE_ATTACHMENT],
  ['session.created', EventType.DAEMON_SESSION_CREATED],
  ['session.updated', EventType.DAEMON_SESSION_UPDATED],
  ['session.status.changed', EventType.DAEMON_SESSION_STATUS_CHANGED],
  ['session.ended', EventType.DAEMON_SESSION_ENDED],
  ['session.agent.changed', EventType.DAEMON_SESSION_AGENT_CHANGED],
  ['session.mode.changed', EventType.DAEMON_SESSION_MODE_CHANGED],
  ['session.model.changed', EventType.DAEMON_SESSION_MODEL_CHANGED],
  ['session.effort.changed', EventType.DAEMON_SESSION_EFFORT_CHANGED],
  ['session.native.changed', EventType.DAEMON_SESSION_NATIVE_CHANGED],
  ['turn.started', EventType.DAEMON_TURN_STARTED],
  ['turn.completed', EventType.DAEMON_TURN_COMPLETED],
  ['turn.failed', EventType.DAEMON_TURN_FAILED],
  ['turn.canceled', EventType.DAEMON_TURN_CANCELED],
  ['permission.requested', EventType.DAEMON_PERMISSION_REQUESTED],
  ['permission.resolved', EventType.DAEMON_PERMISSION_RESOLVED],
  ['plan.approval.requested', EventType.DAEMON_PLAN_APPROVAL_REQUESTED],
  ['plan.approval.resolved', EventType.DAEMON_PLAN_APPROVAL_RESOLVED],
]);

const DURABLE_EVENT_NAMES = new Map<EventType, string>(
  [...DURABLE_EVENT_TYPES].map(([name, value]): [EventType, string] => [value, name]),
);

function eventTypeToWire(type: string): EventType {
  const value = DURABLE_EVENT_TYPES.get(type);
  if (value === undefined) throw new Error(`unknown mobile event type: ${type}`);
  return value;
}

function eventTypeFromWire(value: EventType): string {
  return DURABLE_EVENT_NAMES.get(value) ?? `unknown.${value}`;
}

const LIVE_EVENT_TYPES: ReadonlyMap<string, LiveEventType> = new Map([
  ['turn.snapshot', LiveEventType.TURN_SNAPSHOT],
  ['turn.delta', LiveEventType.TURN_DELTA],
  ['turn.item.started', LiveEventType.TURN_ITEM_STARTED],
  ['turn.item.completed', LiveEventType.TURN_ITEM_COMPLETED],
  ['turn.usage', LiveEventType.TURN_USAGE],
  ['workspace.summary', LiveEventType.WORKSPACE_SUMMARY],
  [WORKSPACE_TRANSFER_PROGRESS_EVENT, LiveEventType.WORKSPACE_TRANSFER_PROGRESS],
]);

const LIVE_EVENT_NAMES = new Map<LiveEventType, string>(
  [...LIVE_EVENT_TYPES].map(([name, value]): [LiveEventType, string] => [value, name]),
);

function liveEventTypeToWire(type: string): LiveEventType {
  const value = LIVE_EVENT_TYPES.get(type);
  if (value === undefined) throw new Error(`unknown mobile live event type: ${type}`);
  return value;
}

function liveEventTypeFromWire(value: LiveEventType): string {
  return LIVE_EVENT_NAMES.get(value) ?? `unknown.${value}`;
}

function turnStatusToWire(value: TurnStatusValue): WireTurnStatus {
  switch (value) {
    case 'running':
      return WireTurnStatus.RUNNING;
    case 'completed':
      return WireTurnStatus.COMPLETED;
    case 'failed':
      return WireTurnStatus.FAILED;
    case 'canceled':
      return WireTurnStatus.CANCELED;
  }
}

function turnStatusFromWire(value: WireTurnStatus): TurnStatusValue {
  switch (value) {
    case WireTurnStatus.RUNNING:
      return 'running';
    case WireTurnStatus.COMPLETED:
      return 'completed';
    case WireTurnStatus.FAILED:
      return 'failed';
    case WireTurnStatus.CANCELED:
      return 'canceled';
    default:
      throw new Error(`unknown turn status: ${value}`);
  }
}

function commandStateToWire(value: AgentCommandState): CommandState {
  switch (value) {
    case 'ready':
      return CommandState.READY;
    case 'unsupported':
      return CommandState.UNSUPPORTED;
    case 'unavailable':
      return CommandState.UNAVAILABLE;
    case 'error':
      return CommandState.ERROR;
  }
}

function commandStateFromWire(value: CommandState): AgentCommandState {
  switch (value) {
    case CommandState.READY:
      return 'ready';
    case CommandState.UNSUPPORTED:
      return 'unsupported';
    case CommandState.UNAVAILABLE:
      return 'unavailable';
    case CommandState.ERROR:
      return 'error';
    default:
      return 'unavailable';
  }
}

function toWireModelRef(model: ModelRef) {
  return { providerId: model.providerId, modelId: model.modelId };
}

function fromWireModelRef(model: { providerId: string; modelId: string }): ModelRef {
  return { providerId: model.providerId, modelId: model.modelId };
}

function preferenceFieldToWire(value: string): ProjectSessionPreferenceField {
  switch (value) {
    case 'agent':
      return ProjectSessionPreferenceField.AGENT;
    case 'mode':
      return ProjectSessionPreferenceField.MODE;
    case 'provider':
      return ProjectSessionPreferenceField.PROVIDER;
    case 'model':
      return ProjectSessionPreferenceField.MODEL;
    case 'effort':
      return ProjectSessionPreferenceField.EFFORT;
    case 'syncWorktree':
      return ProjectSessionPreferenceField.SYNC_WORKTREE;
    default:
      throw new Error(`unknown project preference field: ${value}`);
  }
}

function fieldFromWire(value: ProjectSessionPreferenceField): string {
  switch (value) {
    case ProjectSessionPreferenceField.AGENT:
      return 'agent';
    case ProjectSessionPreferenceField.MODE:
      return 'mode';
    case ProjectSessionPreferenceField.PROVIDER:
      return 'provider';
    case ProjectSessionPreferenceField.MODEL:
      return 'model';
    case ProjectSessionPreferenceField.EFFORT:
      return 'effort';
    case ProjectSessionPreferenceField.SYNC_WORKTREE:
      return 'syncWorktree';
    default:
      return 'agent';
  }
}

function preferenceSelectionToWire(value: unknown) {
  const selection = value === undefined || value === null ? {} : record(value);
  const model = selection.model === undefined || selection.model === null ? undefined : record(selection.model);
  return {
    agentId: typeof selection.agentId === 'string' ? selection.agentId : '',
    mode: typeof selection.mode === 'string' ? selection.mode : '',
    providerId: typeof selection.providerId === 'string' ? selection.providerId : '',
    ...(model === undefined ? {} : { model: toWireModelRef(model as unknown as ModelRef) }),
    ...(typeof selection.effort === 'string'
      ? { effort: effortToWire(selection.effort as EffortLevelValue) }
      : {}),
    ...(typeof selection.syncWorktree === 'boolean'
      ? { syncWorktree: selection.syncWorktree }
      : {}),
  };
}

function preferenceSelectionFromWire(value: {
  agentId: string;
  mode: string;
  providerId: string;
  model?: { providerId: string; modelId: string } | undefined;
  effort: EffortLevel;
  syncWorktree?: boolean | undefined;
}): Record<string, unknown> {
  return {
    ...(value.agentId.length === 0 ? {} : { agentId: value.agentId }),
    ...(value.mode.length === 0 ? {} : { mode: value.mode }),
    ...(value.providerId.length === 0 ? {} : { providerId: value.providerId }),
    ...(value.model === undefined ? {} : { model: fromWireModelRef(value.model) }),
    ...(value.effort === EffortLevel.UNSPECIFIED
      ? {}
      : { effort: effortFromWire(value.effort) }),
    ...(value.syncWorktree === undefined ? {} : { syncWorktree: value.syncWorktree }),
  };
}


type GitStatusValue = NonNullable<MobileSession['gitStatus']>;

function gitStatusToWire(status: GitStatusValue) {
  return create(SessionGitStatusSchema, {
    state:
      status.state === 'uncommitted'
        ? SessionGitState.UNCOMMITTED
        : SessionGitState.UNMERGED,
    branch: status.branch,
    changeCount: status.changeCount,
    commitCount: status.commitCount,
  });
}

function gitStatusFromWire(
  status: WireSession['gitStatus'],
): MobileSession['gitStatus'] | undefined {
  if (status === undefined || status.state === SessionGitState.UNSPECIFIED) return undefined;
  return {
    state:
      status.state === SessionGitState.UNCOMMITTED ? 'uncommitted' : 'unmerged',
    branch: status.branch,
    changeCount: status.changeCount,
    commitCount: status.commitCount,
  };
}

function toWireSession(session: MobileSession): WireSession {
  return create(SessionSchema, {
    id: session.id,
    agentId: session.agentId,
    status: sessionStatusToWire(session.status),
    title: session.title,
    createdAt: int64(session.createdAt),
    updatedAt: int64(session.updatedAt),
    lastUserMessageAt: int64(session.lastUserMessageAt),
    ...(session.desiredModel === undefined
      ? {}
      : { desiredModel: toWireModelRef(session.desiredModel) }),
    ...(session.desiredEffort === undefined
      ? {}
      : { desiredEffort: effortToWire(session.desiredEffort) }),
    ...(session.desiredMode === undefined ? {} : { desiredMode: session.desiredMode }),
    ...(session.projectId === undefined ? {} : { projectId: session.projectId }),
    ...(session.projectPath === undefined ? {} : { projectPath: session.projectPath }),
    lastSeq: int64(session.lastSeq),
    ...(session.nativeContext === undefined
      ? {}
      : {
          nativeContext: create(SessionNativeContextSchema, {
            agentId: session.nativeContext.agentId,
            route: session.nativeContext.route,
            state: session.nativeContext.state,
            coveredThroughSeq: int64(session.nativeContext.coveredThroughSeq),
          }),
        }),
    ...(session.gitStatus === undefined
      ? {}
      : { gitStatus: gitStatusToWire(session.gitStatus) }),
    ...(session.gitBranch === undefined || session.gitBranch.length === 0
      ? {}
      : { gitBranch: session.gitBranch }),
  });
}

function fromWireSession(session: WireSession): MobileSession {
  const gitStatus = gitStatusFromWire(session.gitStatus);
  return {
    id: session.id,
    agentId: session.agentId,
    status: sessionStatusFromWire(session.status),
    title: session.title,
    createdAt: number64(session.createdAt),
    updatedAt: number64(session.updatedAt),
    lastUserMessageAt: number64(session.lastUserMessageAt),
    ...(session.desiredModel === undefined
      ? {}
      : { desiredModel: fromWireModelRef(session.desiredModel) }),
    ...(session.desiredEffort === undefined
      ? {}
      : { desiredEffort: effortFromWire(session.desiredEffort) }),
    ...(session.desiredMode === undefined ? {} : { desiredMode: session.desiredMode }),
    ...(session.projectId === undefined ? {} : { projectId: session.projectId }),
    ...(session.projectPath === undefined ? {} : { projectPath: session.projectPath }),
    lastSeq: number64(session.lastSeq),
    ...(session.nativeContext === undefined
      ? {}
      : {
          nativeContext: {
            agentId: session.nativeContext.agentId,
            route: session.nativeContext.route,
            state: session.nativeContext.state,
            coveredThroughSeq: number64(session.nativeContext.coveredThroughSeq),
          },
        }),
    ...(gitStatus === undefined ? {} : { gitStatus }),
    ...(session.gitBranch === undefined || session.gitBranch.length === 0
      ? {}
      : { gitBranch: session.gitBranch }),
  };
}

function loginStatusFromWire(value: string): MobileAgent['loginStatus'] {
  return value === 'authenticated' || value === 'unauthenticated' ? value : 'unknown';
}

function toWireAgent(agent: MobileAgent): WireAgent {
  return create(AgentSchema, {
    id: agent.id,
    name: agent.name,
    version: agent.version,
    inboundProtocol: agent.inboundProtocol,
    switchMode: agent.switchMode,
    toolCalling: agent.toolCalling,
    vision: agent.vision,
    reasoning: agent.reasoning,
    modelSwitch: agent.modelSwitch,
    ...(agent.steering === undefined ? {} : { steering: agent.steering === true }),
    installed: agent.installed,
    latestVersion: agent.latestVersion,
    executablePath: agent.executablePath,
    loginStatus: agent.loginStatus,
    updateAvailable: agent.updateAvailable,
    isDefault: agent.isDefault,
    sessionCount: int64(agent.sessionCount),
    ...(agent.modes === undefined
      ? {}
      : { modes: create(ModesSchema, { modes: agent.modes }) }),
    ...(agent.nativeContext === undefined
      ? {}
      : {
          nativeContext: create(AgentNativeContextSchema, {
            supported: agent.nativeContext.supported,
            resume: agent.nativeContext.resume,
            export: agent.nativeContext.export,
            seed: agent.nativeContext.seed,
            persistentHome: agent.nativeContext.persistentHome,
          }),
        }),
  });
}

function fromWireAgent(agent: WireAgent): MobileAgent {
  return {
    id: agent.id,
    name: agent.name,
    version: agent.version,
    inboundProtocol: agent.inboundProtocol,
    switchMode: agent.switchMode,
    toolCalling: agent.toolCalling,
    vision: agent.vision,
    reasoning: agent.reasoning,
    modelSwitch: agent.modelSwitch,
    ...(agent.steering === undefined ? {} : { steering: agent.steering === true }),
    installed: agent.installed,
    latestVersion: agent.latestVersion,
    executablePath: agent.executablePath,
    loginStatus: loginStatusFromWire(agent.loginStatus),
    updateAvailable: agent.updateAvailable,
    isDefault: agent.isDefault,
    sessionCount: number64(agent.sessionCount),
    ...(agent.modes === undefined ? {} : { modes: [...agent.modes.modes] }),
    ...(agent.nativeContext === undefined
      ? {}
      : {
          nativeContext: {
            supported: agent.nativeContext.supported,
            resume: agent.nativeContext.resume,
            export: agent.nativeContext.export,
            seed: agent.nativeContext.seed,
            persistentHome: agent.nativeContext.persistentHome,
          },
        }),
  };
}

function toWireAvailability(model: MobileModelAvailability) {
  return create(ModelAvailabilitySchema, {
    model: toWireModelRef(model.model),
    state: availabilityToWire(model.state),
    reasons: model.reasons,
    route: routeToWire(model.route),
    effectiveEffortLevels: model.effectiveEffortLevels.map(effortToWire),
    ...(model.providerName === undefined ? {} : { providerName: model.providerName }),
    ...(model.providerOfficial === undefined
      ? {}
      : { providerOfficial: model.providerOfficial }),
    ...(model.vision === undefined ? {} : { vision: model.vision }),
  });
}

function toWireProviderDefaults(value: MobileProviderModelDefaults) {
  return create(ProviderModelDefaultsSchema, {
    providerId: value.providerId,
    modelId: value.modelId,
    ...(value.effort === undefined ? {} : { defaultEffort: effortToWire(value.effort) }),
  });
}

function fromWireProviderDefaults(
  value: { providerId: string; modelId: string; defaultEffort?: EffortLevel | undefined },
): MobileProviderModelDefaults {
  return {
    providerId: value.providerId,
    modelId: value.modelId,
    ...(value.defaultEffort === undefined
      ? {}
      : { effort: effortFromWire(value.defaultEffort) }),
  };
}

function fromWireAvailability(
  model: WireModelAvailability,
): MobileModelAvailability {
  return {
    model: fromWireModelRef(model.model ?? { providerId: '', modelId: '' }),
    state: availabilityFromWire(model.state),
    reasons: [...model.reasons],
    route: routeFromWire(model.route),
    effectiveEffortLevels: model.effectiveEffortLevels.map(effortFromWire),
    ...(model.providerName === undefined ? {} : { providerName: model.providerName }),
    ...(model.providerOfficial === undefined
      ? {}
      : { providerOfficial: model.providerOfficial }),
    ...(model.vision === undefined ? {} : { vision: model.vision }),
  };
}

function toWireChange(change: MobileChange) {
  return create(ChangeSchema, {
    path: change.path,
    status: change.status,
    additions: change.additions,
    deletions: change.deletions,
    binary: change.binary,
    truncated: change.truncated,
  });
}

function fromWireChange(change: {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
}): MobileChange {
  return {
    path: change.path,
    status: change.status,
    additions: change.additions,
    deletions: change.deletions,
    binary: change.binary,
    truncated: change.truncated,
  };
}

function toWireDirEntry(entry: MobileDirEntry) {
  return create(DirEntrySchema, {
    path: entry.path,
    name: entry.name,
    directory: entry.directory,
    size: int64(entry.size),
    updatedAt: int64(entry.updatedAt),
  });
}

function fromWireDirEntry(entry: {
  path: string;
  name: string;
  directory: boolean;
  size: bigint;
  updatedAt: bigint;
}): MobileDirEntry {
  return {
    path: entry.path,
    name: entry.name,
    directory: entry.directory,
    size: number64(entry.size),
    updatedAt: number64(entry.updatedAt),
  };
}

function toWireEvent(event: MobileEvent): WireEvent {
  return create(EventSchema, {
    seq: int64(event.seq),
    sessionId: event.sessionId,
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    type: eventTypeToWire(event.type),
    payloadJson: event.payloadJson,
    createdAt: int64(event.createdAt),
    ...(event.rowKind === undefined ? {} : { rowKind: rowKindToWire(event.rowKind) }),
    ...(event.uuid === undefined ? {} : { uuid: event.uuid }),
    ...(event.parentUuid === undefined ? {} : { parentUuid: event.parentUuid }),
    ...(event.subpath === undefined ? {} : { subpath: event.subpath }),
    ...(event.isSidechain === undefined ? {} : { isSidechain: event.isSidechain }),
    ...(event.timestamp === undefined ? {} : { timestamp: event.timestamp }),
    ...(event.provider === undefined ? {} : { provider: event.provider }),
  });
}

function fromWireEvent(event: WireEvent): MobileEvent {
  const rowKind =
    event.rowKind === undefined ? undefined : rowKindFromWire(event.rowKind);
  return {
    seq: number64(event.seq),
    sessionId: event.sessionId,
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    type: eventTypeFromWire(event.type),
    payloadJson: event.payloadJson,
    createdAt: number64(event.createdAt),
    ...(rowKind === undefined ? {} : { rowKind }),
    ...(event.uuid === undefined ? {} : { uuid: event.uuid }),
    ...(event.parentUuid === undefined ? {} : { parentUuid: event.parentUuid }),
    ...(event.subpath === undefined ? {} : { subpath: event.subpath }),
    ...(event.isSidechain === undefined ? {} : { isSidechain: event.isSidechain }),
    ...(event.timestamp === undefined ? {} : { timestamp: event.timestamp }),
    ...(event.provider === undefined ? {} : { provider: event.provider }),
  };
}

function toWireLiveEvent(event: MobileLiveEvent): WireLiveEvent {
  return create(LiveEventSchema, {
    sessionId: event.sessionId,
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    type: liveEventTypeToWire(event.type),
    payloadJson: event.payloadJson,
    createdAt: int64(event.createdAt),
  });
}

function fromWireLiveEvent(event: WireLiveEvent): MobileLiveEvent {
  return {
    sessionId: event.sessionId,
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
    type: liveEventTypeFromWire(event.type),
    payloadJson: event.payloadJson,
    createdAt: number64(event.createdAt),
  };
}

function toWireSessionChange(change: MobileSessionChange): WireSessionChange {
  if (change.kind === 'deletion') {
    return create(SessionChangeSchema, {
      changedAt: int64(change.changedAt),
      change: {
        case: 'deleted',
        value: create(SessionDeletionSchema, {
          sessionId: change.sessionId,
          deletedAt: int64(change.deletedAt),
        }),
      },
    });
  }
  return create(SessionChangeSchema, {
    changedAt: int64(change.changedAt),
    change: { case: 'session', value: toWireSession(change.session) },
  });
}

function fromWireSessionChange(change: WireSessionChange): MobileSessionChange {
  if (change.change.case === 'session') {
    return {
      kind: 'session',
      changedAt: number64(change.changedAt),
      session: fromWireSession(change.change.value),
    };
  }
  if (change.change.case === 'deleted') {
    return {
      kind: 'deletion',
      changedAt: number64(change.changedAt),
      sessionId: change.change.value.sessionId,
      deletedAt: number64(change.change.value.deletedAt),
    };
  }
  throw new Error('invalid session change');
}

function toWireBranch(branch: MobileBranch) {
  return create(BranchSchema, { name: branch.name, current: branch.current });
}

function fromWireBranch(branch: { name: string; current: boolean }): MobileBranch {
  return { name: branch.name, current: branch.current };
}

function toWireWorktree(worktree: MobileWorktree) {
  return create(WorktreeSchema, {
    path: worktree.path,
    branch: worktree.branch,
    current: worktree.current,
  });
}

function fromWireWorktree(worktree: {
  path: string;
  branch: string;
  current: boolean;
}): MobileWorktree {
  return { path: worktree.path, branch: worktree.branch, current: worktree.current };
}

function toWireProject(project: MobileProject) {
  return create(ProjectSchema, {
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
      : { lastSelectedAt: BigInt(project.lastSelectedAt) }),
  });
}

function fromWireProject(project: {
  id: string;
  name: string;
  path: string;
  currentBranch: string;
  isGit: boolean;
  sessionCount: number;
  branchCount: number;
  worktreeCount: number;
  lastSelectedAt?: bigint | undefined;
}): MobileProject {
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
      : { lastSelectedAt: Number(project.lastSelectedAt) }),
  };
}

function toWireImportAgent(agent: MobileImportAgent) {
  return create(ImportAgentSchema, {
    id: agent.id,
    name: agent.name,
    version: agent.version,
    importable: agent.importable,
    unavailableReason: agent.unavailableReason ?? '',
  });
}

function fromWireImportAgent(agent: WireImportAgent): MobileImportAgent {
  return {
    id: agent.id,
    name: agent.name,
    version: agent.version,
    importable: agent.importable,
    ...(agent.unavailableReason.length === 0
      ? {}
      : { unavailableReason: agent.unavailableReason }),
  };
}

function toWireImportProject(project: MobileImportProject) {
  return create(ImportProjectSchema, {
    key: project.key,
    name: project.name,
    path: project.path,
    sessionCount: project.sessionCount,
    updatedAt: int64(project.updatedAt),
    registeredProjectId: project.registeredProjectId ?? '',
    available: project.available,
  });
}

function fromWireImportProject(project: WireImportProject): MobileImportProject {
  return {
    key: project.key,
    name: project.name,
    path: project.path,
    sessionCount: project.sessionCount,
    updatedAt: number64(project.updatedAt),
    ...(project.registeredProjectId.length === 0
      ? {}
      : { registeredProjectId: project.registeredProjectId }),
    available: project.available,
  };
}

function toWireImportSession(session: MobileImportSession) {
  return create(ImportSessionSchema, {
    id: session.id,
    title: session.title,
    preview: session.preview,
    createdAt: int64(session.createdAt),
    updatedAt: int64(session.updatedAt),
    lastUserMessageAt: int64(session.lastUserMessageAt),
    imported: session.imported,
    importedSessionId: session.importedSessionId ?? '',
  });
}

function fromWireImportSession(session: WireImportSession): MobileImportSession {
  return {
    id: session.id,
    title: session.title,
    preview: session.preview,
    createdAt: number64(session.createdAt),
    updatedAt: number64(session.updatedAt),
    lastUserMessageAt: number64(session.lastUserMessageAt),
    imported: session.imported,
    ...(session.importedSessionId.length === 0
      ? {}
      : { importedSessionId: session.importedSessionId }),
  };
}

function toWireProvider(provider: MobileProvider) {
  return create(ProviderSchema, {
    providerId: provider.providerId,
    name: provider.name,
    presetId: provider.presetId,
    endpoints: provider.endpoints.map((endpoint) =>
      create(ProviderEndpointSchema, {
        protocol: endpoint.protocol,
        baseUrl: endpoint.baseUrl,
      }),
    ),
    models: provider.models,
  });
}

function fromWireProvider(provider: {
  providerId: string;
  name: string;
  presetId: string;
  endpoints: { protocol: string; baseUrl: string }[];
  models: string[];
}): MobileProvider {
  return {
    providerId: provider.providerId,
    name: provider.name,
    presetId: provider.presetId,
    endpoints: provider.endpoints.map((endpoint) => ({
      protocol: endpoint.protocol,
      baseUrl: endpoint.baseUrl,
    })),
    models: [...provider.models],
  };
}

function toWireOfficialSubscription(subscription: MobileOfficialSubscription) {
  return create(OfficialSubscriptionSchema, {
    agentId: subscription.agentId,
    agentName: subscription.agentName,
    providerName: subscription.providerName,
    installed: subscription.installed,
    authenticated: subscription.authenticated,
    subscriptionLogin: subscription.subscriptionLogin,
    loginStatus: subscription.loginStatus,
    planName: subscription.planName,
  });
}

function fromWireOfficialSubscription(subscription: {
  agentId: string;
  agentName: string;
  providerName: string;
  installed: boolean;
  authenticated: boolean;
  subscriptionLogin: boolean;
  loginStatus: string;
  planName: string;
}): MobileOfficialSubscription {
  return {
    agentId: subscription.agentId,
    agentName: subscription.agentName,
    providerName: subscription.providerName,
    installed: subscription.installed,
    authenticated: subscription.authenticated,
    subscriptionLogin: subscription.subscriptionLogin,
    loginStatus: loginStatusFromWire(subscription.loginStatus),
    planName: subscription.planName,
  };
}

function providerUsageKindToWire(value: MobileProviderUsageRefKind): ProviderUsageKind {
  return value === 'official_subscription'
    ? ProviderUsageKind.OFFICIAL_SUBSCRIPTION
    : ProviderUsageKind.ADDED_PROVIDER;
}

function providerUsageKindFromWire(value: ProviderUsageKind): MobileProviderUsageRefKind {
  return value === ProviderUsageKind.OFFICIAL_SUBSCRIPTION
    ? 'official_subscription'
    : 'added_provider';
}

function providerUsageStateToWire(value: MobileProviderUsageState): ProviderUsageState {
  switch (value) {
    case 'available':
      return ProviderUsageState.AVAILABLE;
    case 'unavailable':
      return ProviderUsageState.UNAVAILABLE;
    case 'unsupported':
      return ProviderUsageState.UNSUPPORTED;
  }
}

function providerUsageStateFromWire(value: ProviderUsageState): MobileProviderUsageState {
  switch (value) {
    case ProviderUsageState.AVAILABLE:
      return 'available';
    case ProviderUsageState.UNAVAILABLE:
      return 'unavailable';
    case ProviderUsageState.UNSUPPORTED:
      return 'unsupported';
    default:
      return 'unsupported';
  }
}

function providerUsageWindowStatusToWire(
  value: MobileProviderUsage['windows'][number]['status'],
): ProviderUsageWindowStatus {
  return value === 'rate_limited'
    ? ProviderUsageWindowStatus.RATE_LIMITED
    : ProviderUsageWindowStatus.OK;
}

function providerUsageWindowStatusFromWire(
  value: ProviderUsageWindowStatus,
): MobileProviderUsage['windows'][number]['status'] {
  return value === ProviderUsageWindowStatus.RATE_LIMITED ? 'rate_limited' : 'ok';
}

function toWireProviderUsage(usage: MobileProviderUsage) {
  return create(ProviderUsageSchema, {
    ref: create(ProviderUsageRefSchema, {
      kind: providerUsageKindToWire(usage.ref.kind),
      id: usage.ref.id,
    }),
    state: providerUsageStateToWire(usage.state),
    reason: usage.reason,
    planName: usage.planName,
    amounts: usage.amounts.map((amount) =>
      create(ProviderUsageAmountSchema, {
        id: amount.id,
        label: amount.label,
        unit: amount.unit,
        total: amount.total,
        granted: amount.granted,
        toppedUp: amount.toppedUp,
        used: amount.used,
      }),
    ),
    windows: usage.windows.map((window) =>
      create(ProviderUsageWindowSchema, {
        id: window.id,
        label: window.label,
        usedPercent: window.usedPercent,
        resetsAt: int64(window.resetsAt),
        status: providerUsageWindowStatusToWire(window.status),
      }),
    ),
    fetchedAt: int64(usage.fetchedAt),
    stale: usage.stale,
    staleReason: usage.staleReason,
  });
}

function fromWireProviderUsage(usage: {
  ref?: { kind: ProviderUsageKind; id: string } | undefined;
  state: ProviderUsageState;
  reason: string;
  planName: string;
  amounts: Array<{
    id: string;
    label: string;
    unit: string;
    total: string;
    granted: string;
    toppedUp: string;
    used: string;
  }>;
  windows: Array<{
    id: string;
    label: string;
    usedPercent: number;
    resetsAt: bigint;
    status: ProviderUsageWindowStatus;
  }>;
  fetchedAt: bigint;
  stale: boolean;
  staleReason: string;
}): MobileProviderUsage {
  if (usage.ref === undefined) throw new Error('provider usage missing ref');
  return {
    ref: {
      kind: providerUsageKindFromWire(usage.ref.kind),
      id: usage.ref.id,
    },
    state: providerUsageStateFromWire(usage.state),
    reason: usage.reason,
    planName: usage.planName,
    amounts: usage.amounts.map((amount) => ({
      id: amount.id,
      label: amount.label,
      unit: amount.unit,
      total: amount.total,
      granted: amount.granted,
      toppedUp: amount.toppedUp,
      used: amount.used,
    })),
    windows: usage.windows.map((window) => ({
      id: window.id,
      label: window.label,
      usedPercent: window.usedPercent,
      resetsAt: number64(window.resetsAt),
      status: providerUsageWindowStatusFromWire(window.status),
    })),
    fetchedAt: number64(usage.fetchedAt),
    stale: usage.stale,
    staleReason: usage.staleReason,
  };
}

function toWireAttachment(attachment: MobileAttachmentMeta) {
  return create(AttachmentMetaSchema, {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: int64(attachment.size),
    sha256: attachment.sha256,
  });
}

function fromWireAttachment(attachment: {
  id: string;
  name: string;
  mimeType: string;
  size: bigint;
  sha256: string;
}): MobileAttachmentMeta {
  return {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: number64(attachment.size),
    sha256: attachment.sha256,
  };
}

function toWireCommands(commands: AgentCommand[]) {
  return commands.map((command) =>
    create(AgentCommandSchema, {
      name: command.name,
      description: command.description,
      ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
      ...(command.aliases === undefined ? {} : { aliases: command.aliases }),
      ...(command.builtin === undefined ? {} : { builtin: command.builtin }),
      ...(command.source === undefined ? {} : { source: command.source }),
    }),
  );
}

function fromWireCommands(commands: WireAgentCommand[]): AgentCommand[] {
  return commands.map((command) => ({
    name: command.name,
    description: command.description,
    ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
    ...(command.aliases.length === 0 ? {} : { aliases: [...command.aliases] }),
    ...(command.builtin === undefined ? {} : { builtin: command.builtin }),
    ...(command.source === undefined ? {} : { source: command.source }),
  }));
}

function toWireStorageSettings(settings: MobileStorageSettings) {
  return create(StorageSettingsSchema, {
    usageRetentionMonths: settings.usageRetentionMonths,
    sessionRetentionMonths: settings.sessionRetentionMonths,
  });
}

function fromWireStorageSettings(settings: {
  usageRetentionMonths: number;
  sessionRetentionMonths: number;
}): MobileStorageSettings {
  return {
    usageRetentionMonths: settings.usageRetentionMonths,
    sessionRetentionMonths: settings.sessionRetentionMonths,
  };
}

const USAGE_GRANULARITY_TO_WIRE: Record<MobileUsageGranularity, WireUsageGranularity> = {
  month: WireUsageGranularity.MONTH,
  day: WireUsageGranularity.DAY,
  hour: WireUsageGranularity.HOUR,
};

function usageGranularityToWire(value: unknown): WireUsageGranularity {
  return typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(USAGE_GRANULARITY_TO_WIRE, value)
    ? USAGE_GRANULARITY_TO_WIRE[value as MobileUsageGranularity]
    : WireUsageGranularity.HOUR;
}

function usageGranularityFromWire(value: WireUsageGranularity): MobileUsageGranularity {
  switch (value) {
    case WireUsageGranularity.MONTH:
      return 'month';
    case WireUsageGranularity.DAY:
      return 'day';
    case WireUsageGranularity.HOUR:
    default:
      return 'hour';
  }
}

function toWireUsageBucket(bucket: MobileUsageBucket): WireUsageBucket {
  return create(UsageBucketSchema, {
    start: int64(bucket.start),
    inputCachedTokens: int64(bucket.inputCachedTokens),
    inputUncachedTokens: int64(bucket.inputUncachedTokens),
    outputTokens: int64(bucket.outputTokens),
    turnCount: int64(bucket.turnCount),
    modelRequestCount: int64(bucket.modelRequestCount),
  });
}

function fromWireUsageBucket(bucket: WireUsageBucket): MobileUsageBucket {
  return {
    start: number64(bucket.start),
    inputCachedTokens: number64(bucket.inputCachedTokens),
    inputUncachedTokens: number64(bucket.inputUncachedTokens),
    outputTokens: number64(bucket.outputTokens),
    turnCount: number64(bucket.turnCount),
    modelRequestCount: number64(bucket.modelRequestCount),
  };
}

function toWireUsageTotals(totals: MobileUsageTotals): WireUsageTotals {
  return create(UsageTotalsSchema, {
    inputCachedTokens: int64(totals.inputCachedTokens),
    inputUncachedTokens: int64(totals.inputUncachedTokens),
    outputTokens: int64(totals.outputTokens),
    turnCount: int64(totals.turnCount),
    modelRequestCount: int64(totals.modelRequestCount),
    turnsWithUsage: int64(totals.turnsWithUsage),
  });
}

function fromWireUsageTotals(totals: WireUsageTotals): MobileUsageTotals {
  return {
    inputCachedTokens: number64(totals.inputCachedTokens),
    inputUncachedTokens: number64(totals.inputUncachedTokens),
    outputTokens: number64(totals.outputTokens),
    turnCount: number64(totals.turnCount),
    modelRequestCount: number64(totals.modelRequestCount),
    turnsWithUsage: number64(totals.turnsWithUsage),
  };
}

function toWireUsageFacet(facet: MobileUsageFacet): WireUsageFacet {
  return create(UsageFacetSchema, { id: facet.id, name: facet.name });
}

function fromWireUsageFacet(facet: WireUsageFacet): MobileUsageFacet {
  return { id: facet.id, name: facet.name };
}

/** Encode a mobile RPC request into protobuf bytes (without sealing). */
export function encodeMobileRequest(request: MobileRequest): Uint8Array {
  const method = toWireMethod(request);
  const recipientId = request.params.aiRecipientId;
  if (recipientId !== undefined) {
    // A separate oneof case prevents a downlevel computer from ignoring consent metadata.
    if (
      typeof recipientId !== 'string' || recipientId.trim() === '' ||
      !(method.case === 'startTurn' || method.case === 'steerTurn' ||
        method.case === 'respondPermission' || method.case === 'respondPlanApproval' ||
        method.case === 'setSessionModel' || method.case === 'setSessionMode')
    ) throw new Error('invalid AI authorization');
    return toBinary(RequestSchema, create(RequestSchema, {
      id: request.id,
      method: {
        case: 'authorizedAi',
        value: create(AuthorizedAiCallSchema, { recipientId, action: method }),
      },
    }));
  }
  const message = create(RequestSchema, { id: request.id, method });
  return toBinary(RequestSchema, message);
}

function toWireMethod(request: MobileRequest): WireRequest['method'] {
  const params = request.params;
  switch (request.method) {
    case 'ping':
      return { case: 'ping', value: create(PingCallSchema, {}) };
    case 'list_sessions': {
      const before =
        typeof params.beforeUpdatedAt === 'number'
          ? BigInt(params.beforeUpdatedAt)
          : undefined;
      const beforeSessionId =
        typeof params.beforeSessionId === 'string' ? params.beforeSessionId : undefined;
      const limit = typeof params.limit === 'number' ? params.limit : undefined;
      return {
        case: 'listSessions',
        value: create(ListSessionsCallSchema, {
          ...(before === undefined ? {} : { beforeUpdatedAt: before }),
          ...(beforeSessionId === undefined ? {} : { beforeSessionId }),
          ...(limit === undefined ? {} : { limit }),
        }),
      };
    }
    case 'get_session':
      return {
        case: 'getSession',
        value: create(GetSessionCallSchema, {
          sessionId: str(params.sessionId),
        }),
      };
    case 'list_agents':
      return { case: 'listAgents', value: create(ListAgentsCallSchema, {}) };
    case 'detect_agents':
      return { case: 'detectAgents', value: create(DetectAgentsCallSchema, {}) };
    case 'get_ai_recipient': {
      const model = record(params.model);
      return {
        case: 'getAiRecipient',
        value: create(GetAiRecipientCallSchema, {
          sessionId: str(params.sessionId),
          switching: params.switching === true,
          ...(params.model === undefined ? {} : {
            model: { providerId: str(model.providerId), modelId: str(model.modelId) },
          }),
        }),
      };
    }
    case 'list_models':
      return {
        case: 'listModels',
        value: create(ListModelsCallSchema, {
          agentId: str(params.agentId),
        }),
      };
    case 'start_turn':
      return {
        case: 'startTurn',
        value: create(StartTurnCallSchema, {
          sessionId: str(params.sessionId),
          clientTurnId: str(params.clientTurnId),
          input: str(params.input),
          attachmentIds: stringArray(params.attachmentIds),
        }),
      };
    case 'steer_turn':
      return {
        case: 'steerTurn',
        value: create(SteerTurnCallSchema, {
          sessionId: str(params.sessionId),
          clientMessageId: str(params.clientMessageId),
          input: str(params.input),
        }),
      };
    case 'stage_attachment_begin':
      return {
        case: 'stageAttachmentBegin',
        value: create(StageAttachmentBeginCallSchema, {
          sessionId: str(params.sessionId),
          clientTurnId: str(params.clientTurnId),
          clientAttachmentId: str(params.clientAttachmentId),
          name: str(params.name),
          mimeType: str(params.mimeType),
          size: int64(num(params.size)),
          sha256: str(params.sha256),
        }),
      };
    case 'stage_attachment_chunk':
      return {
        case: 'stageAttachmentChunk',
        value: create(StageAttachmentChunkCallSchema, {
          sessionId: str(params.sessionId),
          uploadId: str(params.uploadId),
          offset: int64(num(params.offset)),
          data: fromBase64(str(params.data)),
        }),
      };
    case 'stage_attachment_commit':
      return {
        case: 'stageAttachmentCommit',
        value: create(StageAttachmentCommitCallSchema, {
          sessionId: str(params.sessionId),
          uploadId: str(params.uploadId),
        }),
      };
    case 'stage_attachment_abort':
      return {
        case: 'stageAttachmentAbort',
        value: create(StageAttachmentAbortCallSchema, {
          sessionId: str(params.sessionId),
          uploadId: str(params.uploadId),
        }),
      };
    case 'read_attachment': {
      const offset = optNum(params.offset);
      const length = optNum(params.length);
      return {
        case: 'readAttachment',
        value: create(ReadAttachmentCallSchema, {
          sessionId: str(params.sessionId),
          attachmentId: str(params.attachmentId),
          ...(offset === undefined ? {} : { offset: int64(offset) }),
          ...(length === undefined ? {} : { length: int64(length) }),
        }),
      };
    }
    case 'interrupt_turn':
      return {
        case: 'interruptTurn',
        value: create(InterruptTurnCallSchema, {
          sessionId: str(params.sessionId),
        }),
      };
    case 'respond_permission':
      return {
        case: 'respondPermission',
        value: create(RespondPermissionCallSchema, {
          sessionId: str(params.sessionId),
          permissionId: str(params.permissionId),
          allow: bool(params.allow),
        }),
      };
    case 'respond_plan_approval':
      return {
        case: 'respondPlanApproval',
        value: create(RespondPlanApprovalCallSchema, {
          sessionId: str(params.sessionId),
          approvalId: str(params.approvalId),
          optionId: str(params.optionId),
          feedback: str(params.feedback),
        }),
      };
    case 'set_session_model': {
      const model = record(params.model);
      return {
        case: 'setSessionModel',
        value: create(SetSessionModelCallSchema, {
          sessionId: str(params.sessionId),
          model: { providerId: str(model.providerId), modelId: str(model.modelId) },
          effort: effortToWire(
            (typeof params.effort === 'string' ? params.effort : 'low') as EffortLevelValue,
          ),
          clientRequestId: str(params.clientRequestId),
          rememberModel: params.rememberModel === true,
          rememberEffort: params.rememberEffort === true,
          autoFallback: params.autoFallback === true,
        }),
      };
    }
    case 'set_session_mode':
      return {
        case: 'setSessionMode',
        value: create(SetSessionModeCallSchema, {
          sessionId: str(params.sessionId),
          mode: str(params.mode),
        }),
      };
    case 'set_session_title':
      return {
        case: 'setSessionTitle',
        value: create(SetSessionTitleCallSchema, {
          sessionId: str(params.sessionId),
          title: str(params.title),
        }),
      };
    case 'delete_session':
      return {
        case: 'deleteSession',
        value: create(DeleteSessionCallSchema, {
          sessionId: str(params.sessionId),
        }),
      };
    case 'set_session_agent': {
      const model = params.model === undefined ? undefined : record(params.model);
      return {
        case: 'setSessionAgent',
        value: create(SetSessionAgentCallSchema, {
          sessionId: str(params.sessionId),
          agentId: str(params.agentId),
          ...(model === undefined
            ? {}
            : {
                model: {
                  providerId: str(model.providerId),
                  modelId: str(model.modelId),
                },
              }),
          ...(typeof params.effort === 'string'
            ? { effort: effortToWire(params.effort as EffortLevelValue) }
            : {}),
          remember: params.remember === true,
        }),
      };
    }
    case 'list_projects':
      return { case: 'listProjects', value: create(ListProjectsCallSchema, {}) };
    case 'record_project_selection':
      return {
        case: 'recordProjectSelection',
        value: create(RecordProjectSelectionCallSchema, {
          projectId: str(params.projectId),
        }),
      };
    case 'get_project':
      return {
        case: 'getProject',
        value: create(GetProjectCallSchema, { projectId: str(params.projectId) }),
      };
    case 'add_project':
      return {
        case: 'addProject',
        value: create(AddProjectCallSchema, { path: str(params.path) }),
      };
    case 'browse_dirs': {
      const path = optStr(params.path);
      return {
        case: 'browseDirs',
        value: create(BrowseDirsCallSchema, {
          ...(path === undefined ? {} : { path }),
        }),
      };
    }
    case 'list_project_sessions':
      return {
        case: 'listProjectSessions',
        value: create(ListProjectSessionsCallSchema, {
          projectId: str(params.projectId),
        }),
      };
    case 'create_file_session': {
      const agentId = optStr(params.agentId);
      return {
        case: 'createFileSession',
        value: create(CreateFileSessionCallSchema, {
          clientRequestId: str(params.clientRequestId),
          ...(agentId === undefined ? {} : { agentId }),
        }),
      };
    }
    case 'create_project_session': {
      const newBranch = optStr(params.newBranch);
      const worktreeName = optStr(params.worktreeName);
      const agentId = optStr(params.agentId);
      return {
        case: 'createProjectSession',
        value: create(CreateProjectSessionCallSchema, {
          projectId: str(params.projectId),
          baseBranch: str(params.baseBranch),
          ...(newBranch === undefined ? {} : { newBranch }),
          ...(worktreeName === undefined ? {} : { worktreeName }),
          ...(agentId === undefined ? {} : { agentId }),
          rememberAgent: params.rememberAgent === true,
          ...(typeof params.syncWorktree === 'boolean'
            ? { syncWorktree: params.syncWorktree }
            : {}),
          rememberSyncWorktree: params.rememberSyncWorktree === true,
        }),
      };
    }
    case 'get_project_session_preferences':
      return {
        case: 'getProjectSessionPreferences',
        value: create(GetProjectSessionPreferencesCallSchema, {
          projectId: str(params.projectId),
          skipResolved: params.skipResolved === true,
        }),
      };
    case 'set_project_session_default':
      return {
        case: 'setProjectSessionDefault',
        value: create(SetProjectSessionDefaultCallSchema, {
          projectId: str(params.projectId),
          field: preferenceFieldToWire(str(params.field)),
          value: create(SessionPreferenceSelectionSchema, preferenceSelectionToWire(params.value)),
        }),
      };
    case 'list_branches':
      return {
        case: 'listBranches',
        value: create(ListBranchesCallSchema, { projectId: str(params.projectId) }),
      };
    case 'list_worktrees':
      return {
        case: 'listWorktrees',
        value: create(ListWorktreesCallSchema, { projectId: str(params.projectId) }),
      };
    case 'list_providers':
      return { case: 'listProviders', value: create(ListProvidersCallSchema, {}) };
    case 'list_usages': {
      const refresh = optBool(params.refresh);
      return {
        case: 'listUsages',
        value: create(ListUsagesCallSchema, {
          ...(refresh === undefined ? {} : { refresh }),
        }),
      };
    }
    case 'get_provider_usage': {
      const refresh = optBool(params.refresh);
      return {
        case: 'getProviderUsage',
        value: create(GetProviderUsageCallSchema, {
          providerId: str(params.providerId),
          ...(refresh === undefined ? {} : { refresh }),
        }),
      };
    }
    case 'get_changes': {
      const knownRevision = optStr(params.knownRevision);
      return {
        case: 'getChanges',
        value: create(GetChangesCallSchema, {
          sessionId: str(params.sessionId),
          ...(knownRevision === undefined ? {} : { knownRevision }),
        }),
      };
    }
    case 'list_dir': {
      const directory = optStr(params.directory);
      const knownRevision = optStr(params.knownRevision);
      const limit = optNum(params.limit);
      const after = optStr(params.after);
      return {
        case: 'listDir',
        value: create(ListDirCallSchema, {
          sessionId: str(params.sessionId),
          ...(directory === undefined ? {} : { directory }),
          ...(knownRevision === undefined ? {} : { knownRevision }),
          ...(limit === undefined ? {} : { limit: Math.max(0, Math.trunc(limit)) }),
          ...(after === undefined ? {} : { after }),
        }),
      };
    }
    case 'get_change_diff':
      return {
        case: 'getChangeDiff',
        value: create(GetChangeDiffCallSchema, {
          sessionId: str(params.sessionId),
          path: str(params.path),
        }),
      };
    case 'read_workspace_file':
      return {
        case: 'readWorkspaceFile',
        value: create(ReadWorkspaceFileCallSchema, {
          sessionId: str(params.sessionId),
          path: str(params.path),
        }),
      };
    case 'stage_workspace_content': {
      const transferId = optStr(params.transferId);
      return {
        case: 'stageWorkspaceContent',
        value: create(StageWorkspaceContentCallSchema, {
          sessionId: str(params.sessionId),
          kind:
            params.kind === 'diff'
              ? WireWorkspaceContentKind.DIFF
              : WireWorkspaceContentKind.FILE,
          path: str(params.path),
          ...(transferId === undefined ? {} : { transferId }),
        }),
      };
    }
    case 'list_commands': {
      const refresh = optBool(params.refresh);
      return {
        case: 'listCommands',
        value: create(ListCommandsCallSchema, {
          sessionId: str(params.sessionId),
          ...(refresh === undefined ? {} : { refresh }),
        }),
      };
    }
    case 'sync_subscriptions':
      return {
        case: 'syncSubscriptions',
        value: create(SyncSubscriptionsCallSchema, {
          sessionIds: stringArray(params.sessionIds),
        }),
      };
    case 'list_session_events': {
      const limit = optNum(params.limit);
      const beforeSeq = optNum(params.beforeSeq);
      return {
        case: 'listSessionEvents',
        value: create(ListSessionEventsCallSchema, {
          sessionId: str(params.sessionId),
          afterSeq: int64(num(params.afterSeq)),
          ...(limit === undefined ? {} : { limit }),
          ...(beforeSeq === undefined ? {} : { beforeSeq: int64(beforeSeq) }),
        }),
      };
    }
    case 'list_session_changes': {
      const afterUpdatedAt = optNum(params.afterUpdatedAt);
      const afterSessionId = optStr(params.afterSessionId);
      const limit = optNum(params.limit);
      return {
        case: 'listSessionChanges',
        value: create(ListSessionChangesCallSchema, {
          ...(afterUpdatedAt === undefined
            ? {}
            : { afterUpdatedAt: int64(afterUpdatedAt) }),
          ...(afterSessionId === undefined ? {} : { afterSessionId }),
          ...(limit === undefined ? {} : { limit }),
        }),
      };
    }
    case 'get_storage_settings':
      return {
        case: 'getStorageSettings',
        value: create(GetStorageSettingsCallSchema, {}),
      };
    case 'update_storage_settings': {
      const usageRetentionMonths = optNum(params.usageRetentionMonths);
      const sessionRetentionMonths = optNum(params.sessionRetentionMonths);
      return {
        case: 'updateStorageSettings',
        value: create(UpdateStorageSettingsCallSchema, {
          ...(usageRetentionMonths === undefined ? {} : { usageRetentionMonths }),
          ...(sessionRetentionMonths === undefined ? {} : { sessionRetentionMonths }),
        }),
      };
    }
    case 'get_usage_stats':
      return {
        case: 'getUsageStats',
        value: create(GetUsageStatsCallSchema, {
          from: int64(num(params.from)),
          to: int64(num(params.to)),
          granularity: usageGranularityToWire(params.granularity),
          agentIds: stringArray(params.agentIds),
          providerIds: stringArray(params.providerIds),
          modelIds: stringArray(params.modelIds),
        }),
      };
    case 'list_import_agents':
      return { case: 'listImportAgents', value: create(ListImportAgentsCallSchema, {}) };
    case 'list_import_projects': {
      const cursor = optStr(params.cursor);
      const limit = optNum(params.limit);
      const registeredProjectId = optStr(params.registeredProjectId);
      return {
        case: 'listImportProjects',
        value: create(ListImportProjectsCallSchema, {
          agentId: str(params.agentId),
          ...(cursor === undefined ? {} : { cursor }),
          ...(limit === undefined ? {} : { limit }),
          ...(registeredProjectId === undefined
            ? {}
            : { registeredProjectId }),
        }),
      };
    }
    case 'list_import_sessions': {
      const cursor = optStr(params.cursor);
      const limit = optNum(params.limit);
      return {
        case: 'listImportSessions',
        value: create(ListImportSessionsCallSchema, {
          agentId: str(params.agentId),
          projectKey: str(params.projectKey),
          ...(cursor === undefined ? {} : { cursor }),
          ...(limit === undefined ? {} : { limit }),
        }),
      };
    }
    case 'open_url_on_computer':
      return {
        case: 'openUrlOnComputer',
        value: create(OpenUrlOnComputerCallSchema, {
          url: str(params.url),
        }),
      };
    case 'import_session':
      return {
        case: 'importSession',
        value: create(ImportSessionCallSchema, {
          agentId: str(params.agentId),
          projectKey: str(params.projectKey),
          nativeSessionId: str(params.nativeSessionId),
        }),
      };
  }
}

/** Decode protobuf bytes (without unsealing) into a mobile RPC request. */
export function decodeMobileRequest(bytes: Uint8Array): MobileRequest {
  const message = fromBinary(RequestSchema, bytes);
  if (message.method.case === 'authorizedAi' && message.method.value.recipientId.trim() === '') {
    throw new Error('missing AI authorization');
  }
  const body = message.method.case === 'authorizedAi' ? message.method.value.action : message.method;
  switch (body.case) {
    case 'ping':
      return request(message, 'ping', {});
    case 'listSessions':
      return request(message, 'list_sessions', {
        ...(body.value.beforeUpdatedAt === undefined
          ? {}
          : { beforeUpdatedAt: Number(body.value.beforeUpdatedAt) }),
        ...(body.value.beforeSessionId === undefined
          ? {}
          : { beforeSessionId: body.value.beforeSessionId }),
        ...(body.value.limit === undefined ? {} : { limit: body.value.limit }),
      });
    case 'getSession':
      return request(message, 'get_session', { sessionId: body.value.sessionId });
    case 'listAgents':
      return request(message, 'list_agents', {});
    case 'detectAgents':
      return request(message, 'detect_agents', {});
    case 'getAiRecipient':
      return request(message, 'get_ai_recipient', {
        sessionId: body.value.sessionId,
        ...(body.value.switching ? { switching: true } : {}),
        ...(body.value.model === undefined ? {} : { model: fromWireModelRef(body.value.model) }),
      });
    case 'listModels':
      return request(message, 'list_models', { agentId: body.value.agentId });
    case 'startTurn':
      return request(message, 'start_turn', {
        sessionId: body.value.sessionId,
        clientTurnId: body.value.clientTurnId,
        input: body.value.input,
        attachmentIds: [...body.value.attachmentIds],
      });
    case 'steerTurn':
      return request(message, 'steer_turn', {
        sessionId: body.value.sessionId,
        clientMessageId: body.value.clientMessageId,
        input: body.value.input,
      });
    case 'stageAttachmentBegin':
      return request(message, 'stage_attachment_begin', {
        sessionId: body.value.sessionId,
        clientTurnId: body.value.clientTurnId,
        clientAttachmentId: body.value.clientAttachmentId,
        name: body.value.name,
        mimeType: body.value.mimeType,
        size: number64(body.value.size),
        sha256: body.value.sha256,
      });
    case 'stageAttachmentChunk':
      return request(message, 'stage_attachment_chunk', {
        sessionId: body.value.sessionId,
        uploadId: body.value.uploadId,
        offset: number64(body.value.offset),
        data: toBase64(new Uint8Array(body.value.data)),
      });
    case 'stageAttachmentCommit':
      return request(message, 'stage_attachment_commit', {
        sessionId: body.value.sessionId,
        uploadId: body.value.uploadId,
      });
    case 'stageAttachmentAbort':
      return request(message, 'stage_attachment_abort', {
        sessionId: body.value.sessionId,
        uploadId: body.value.uploadId,
      });
    case 'readAttachment':
      return request(message, 'read_attachment', {
        sessionId: body.value.sessionId,
        attachmentId: body.value.attachmentId,
        ...(body.value.offset === undefined
          ? {}
          : { offset: number64(body.value.offset) }),
        ...(body.value.length === undefined
          ? {}
          : { length: number64(body.value.length) }),
      });
    case 'interruptTurn':
      return request(message, 'interrupt_turn', {
        sessionId: body.value.sessionId,
      });
    case 'respondPermission':
      return request(message, 'respond_permission', {
        sessionId: body.value.sessionId,
        permissionId: body.value.permissionId,
        allow: body.value.allow,
      });
    case 'respondPlanApproval':
      return request(message, 'respond_plan_approval', {
        sessionId: body.value.sessionId,
        approvalId: body.value.approvalId,
        optionId: body.value.optionId,
        feedback: body.value.feedback,
      });
    case 'setSessionModel':
      return request(message, 'set_session_model', {
        sessionId: body.value.sessionId,
        model: body.value.model === undefined ? {} : fromWireModelRef(body.value.model),
        effort: effortFromWire(body.value.effort),
        clientRequestId: body.value.clientRequestId,
        ...(body.value.rememberModel ? { rememberModel: true } : {}),
        ...(body.value.rememberEffort ? { rememberEffort: true } : {}),
        ...(body.value.autoFallback ? { autoFallback: true } : {}),
      });
    case 'setSessionMode':
      return request(message, 'set_session_mode', {
        sessionId: body.value.sessionId,
        mode: body.value.mode,
        ...(body.value.remember ? { remember: true } : {}),
      });
    case 'setSessionTitle':
      return request(message, 'set_session_title', {
        sessionId: body.value.sessionId,
        title: body.value.title,
      });
    case 'deleteSession':
      return request(message, 'delete_session', {
        sessionId: body.value.sessionId,
      });
    case 'setSessionAgent':
      return request(message, 'set_session_agent', {
        sessionId: body.value.sessionId,
        agentId: body.value.agentId,
        ...(body.value.model === undefined
          ? {}
          : { model: fromWireModelRef(body.value.model) }),
        ...(body.value.effort === undefined
          ? {}
          : { effort: effortFromWire(body.value.effort) }),
        ...(body.value.remember ? { remember: true } : {}),
      });
    case 'listProjects':
      return request(message, 'list_projects', {});
    case 'recordProjectSelection':
      return request(message, 'record_project_selection', {
        projectId: body.value.projectId,
      });
    case 'getProject':
      return request(message, 'get_project', { projectId: body.value.projectId });
    case 'addProject':
      return request(message, 'add_project', { path: body.value.path });
    case 'browseDirs':
      return request(message, 'browse_dirs', {
        ...(body.value.path === undefined ? {} : { path: body.value.path }),
      });
    case 'listProjectSessions':
      return request(message, 'list_project_sessions', {
        projectId: body.value.projectId,
      });
    case 'createFileSession':
      return request(message, 'create_file_session', {
        clientRequestId: body.value.clientRequestId,
        ...(body.value.agentId === undefined ? {} : { agentId: body.value.agentId }),
      });
    case 'createProjectSession':
      return request(message, 'create_project_session', {
        projectId: body.value.projectId,
        baseBranch: body.value.baseBranch,
        ...(body.value.newBranch === undefined ? {} : { newBranch: body.value.newBranch }),
        ...(body.value.worktreeName === undefined
          ? {}
          : { worktreeName: body.value.worktreeName }),
        ...(body.value.agentId === undefined ? {} : { agentId: body.value.agentId }),
        ...(body.value.rememberAgent ? { rememberAgent: true } : {}),
        ...(body.value.syncWorktree === undefined
          ? {}
          : { syncWorktree: body.value.syncWorktree }),
        ...(body.value.rememberSyncWorktree ? { rememberSyncWorktree: true } : {}),
      });
    case 'getProjectSessionPreferences':
      return request(message, 'get_project_session_preferences', {
        projectId: body.value.projectId,
        ...(body.value.skipResolved ? { skipResolved: true } : {}),
      });
    case 'setProjectSessionDefault':
      return request(message, 'set_project_session_default', {
        projectId: body.value.projectId,
        field: fieldFromWire(body.value.field),
        value: preferenceSelectionFromWire(
          body.value.value ?? {
            agentId: '',
            mode: '',
            providerId: '',
            effort: EffortLevel.UNSPECIFIED,
          },
        ),
      });
    case 'listBranches':
      return request(message, 'list_branches', { projectId: body.value.projectId });
    case 'listWorktrees':
      return request(message, 'list_worktrees', { projectId: body.value.projectId });
    case 'listProviders':
      return request(message, 'list_providers', {});
    case 'listUsages':
      return request(message, 'list_usages', {
        ...(body.value.refresh === undefined ? {} : { refresh: body.value.refresh }),
      });
    case 'getProviderUsage':
      return request(message, 'get_provider_usage', {
        providerId: body.value.providerId,
        ...(body.value.refresh === undefined ? {} : { refresh: body.value.refresh }),
      });
    case 'getChanges':
      return request(message, 'get_changes', {
        sessionId: body.value.sessionId,
        ...(body.value.knownRevision === undefined
          ? {}
          : { knownRevision: body.value.knownRevision }),
      });
    case 'listDir':
      return request(message, 'list_dir', {
        sessionId: body.value.sessionId,
        ...(body.value.directory === undefined ? {} : { directory: body.value.directory }),
        ...(body.value.knownRevision === undefined
          ? {}
          : { knownRevision: body.value.knownRevision }),
        ...(body.value.limit === undefined ? {} : { limit: body.value.limit }),
        ...(body.value.after === undefined ? {} : { after: body.value.after }),
      });
    case 'getChangeDiff':
      return request(message, 'get_change_diff', {
        sessionId: body.value.sessionId,
        path: body.value.path,
      });
    case 'readWorkspaceFile':
      return request(message, 'read_workspace_file', {
        sessionId: body.value.sessionId,
        path: body.value.path,
      });
    case 'stageWorkspaceContent':
      return request(message, 'stage_workspace_content', {
        sessionId: body.value.sessionId,
        kind:
          body.value.kind === WireWorkspaceContentKind.DIFF ? 'diff' : 'file',
        path: body.value.path,
        ...(body.value.transferId === undefined
          ? {}
          : { transferId: body.value.transferId }),
      });
    case 'listCommands':
      return request(message, 'list_commands', {
        sessionId: body.value.sessionId,
        ...(body.value.refresh === undefined ? {} : { refresh: body.value.refresh }),
      });
    case 'syncSubscriptions':
      return request(message, 'sync_subscriptions', {
        sessionIds: [...body.value.sessionIds],
      });
    case 'listSessionEvents':
      return request(message, 'list_session_events', {
        sessionId: body.value.sessionId,
        afterSeq: number64(body.value.afterSeq),
        ...(body.value.limit === undefined ? {} : { limit: body.value.limit }),
        ...(body.value.beforeSeq === undefined
          ? {}
          : { beforeSeq: number64(body.value.beforeSeq) }),
      });
    case 'listSessionChanges':
      return request(message, 'list_session_changes', {
        ...(body.value.afterUpdatedAt === undefined
          ? {}
          : { afterUpdatedAt: number64(body.value.afterUpdatedAt) }),
        ...(body.value.afterSessionId === undefined
          ? {}
          : { afterSessionId: body.value.afterSessionId }),
        ...(body.value.limit === undefined ? {} : { limit: body.value.limit }),
      });
    case 'getStorageSettings':
      return request(message, 'get_storage_settings', {});
    case 'updateStorageSettings':
      return request(message, 'update_storage_settings', {
        ...(body.value.usageRetentionMonths === undefined
          ? {}
          : { usageRetentionMonths: body.value.usageRetentionMonths }),
        ...(body.value.sessionRetentionMonths === undefined
          ? {}
          : { sessionRetentionMonths: body.value.sessionRetentionMonths }),
      });
    case 'getUsageStats':
      return request(message, 'get_usage_stats', {
        from: number64(body.value.from),
        to: number64(body.value.to),
        granularity: usageGranularityFromWire(body.value.granularity),
        agentIds: [...body.value.agentIds],
        providerIds: [...body.value.providerIds],
        modelIds: [...body.value.modelIds],
      });
    case 'listImportAgents':
      return request(message, 'list_import_agents', {});
    case 'listImportProjects':
      return request(message, 'list_import_projects', {
        agentId: body.value.agentId,
        ...(body.value.cursor === undefined ? {} : { cursor: body.value.cursor }),
        ...(body.value.limit === undefined ? {} : { limit: body.value.limit }),
        ...(body.value.registeredProjectId === undefined
          ? {}
          : { registeredProjectId: body.value.registeredProjectId }),
      });
    case 'listImportSessions':
      return request(message, 'list_import_sessions', {
        agentId: body.value.agentId,
        projectKey: body.value.projectKey,
        ...(body.value.cursor === undefined ? {} : { cursor: body.value.cursor }),
        ...(body.value.limit === undefined ? {} : { limit: body.value.limit }),
      });
    case 'openUrlOnComputer':
      return request(message, 'open_url_on_computer', {
        url: body.value.url,
      });
    case 'importSession':
      return request(message, 'import_session', {
        agentId: body.value.agentId,
        projectKey: body.value.projectKey,
        nativeSessionId: body.value.nativeSessionId,
      });
    case undefined:
      throw new Error('empty mobile request');
  }
}

function request(
  message: WireRequest,
  method: MobileMethod,
  params: Record<string, unknown>,
): MobileRequest {
  if (message.method.case === 'authorizedAi') {
    params.aiRecipientId = message.method.value.recipientId;
  }
  return { kind: 'request', id: message.id, method, params };
}

/** Encode a mobile RPC response for the request method (without sealing). */
export function encodeMobileResponse(
  method: MobileMethod,
  response: MobileResponse,
): Uint8Array {
  return toBinary(ResponseSchema, toWireResponse(method, response));
}

function toWireResponse(
  method: MobileMethod,
  response: MobileResponse,
): WireResponse {
  const result = response.ok ? toWireResult(method, response.result) : undefined;
  return create(ResponseSchema, {
    id: response.id,
    errorCode: response.ok
      ? 0
      : (response.errorCode ?? DaemonErrorCode.INTERNAL),
    errorMessage: response.ok ? '' : (response.error ?? ''),
    ...(result === undefined ? {} : { result }),
  });
}

function toWireResult(
  method: MobileMethod,
  result: unknown,
): WireResponse['result'] | undefined {
  switch (method) {
    case 'ping':
      return { case: 'ping', value: create(PingResultSchema, { pong: true }) };
    case 'list_sessions': {
      const sessions = array(record(result).sessions) as MobileSession[];
      const data = record(result);
      return {
        case: 'listSessions',
        value: create(ListSessionsResultSchema, {
          sessions: sessions.map(toWireSession),
          hasMore: data.hasMore === true,
          ...(typeof data.nextUpdatedAt === 'number'
            ? { nextUpdatedAt: BigInt(data.nextUpdatedAt) }
            : {}),
          ...(typeof data.nextSessionId === 'string'
            ? { nextSessionId: data.nextSessionId }
            : {}),
        }),
      };
    }
    case 'get_session': {
      const data = record(result);
      const session = data.session as MobileSession | undefined;
      if (session === undefined) throw new Error('get_session missing session');
      return {
        case: 'getSession',
        value: create(GetSessionResultSchema, {
          session: toWireSession(session),
          storeEpoch: str(data.storeEpoch),
        }),
      };
    }
    case 'list_agents': {
      const agents = array(record(result).agents) as MobileAgent[];
      return {
        case: 'listAgents',
        value: create(ListAgentsResultSchema, { agents: agents.map(toWireAgent) }),
      };
    }
    case 'detect_agents': {
      const agents = array(record(result).agents) as MobileAgent[];
      return {
        case: 'detectAgents',
        value: create(DetectAgentsResultSchema, { agents: agents.map(toWireAgent) }),
      };
    }
    case 'get_ai_recipient': {
      const recipient = record(result);
      return {
        case: 'getAiRecipient',
        value: create(GetAiRecipientResultSchema, {
          id: str(recipient.id),
          provider: str(recipient.provider),
          model: str(recipient.model),
          origin: str(recipient.origin),
          idle: recipient.idle === true,
        }),
      };
    }
    case 'list_models': {
      const models = array(record(result).models) as MobileModelAvailability[];
      const defaults = array(
        record(result).providerDefaults,
      ) as MobileProviderModelDefaults[];
      return {
        case: 'listModels',
        value: create(ListModelsResultSchema, {
          models: models.map(toWireAvailability),
          providerDefaults: defaults.map(toWireProviderDefaults),
        }),
      };
    }
    case 'start_turn': {
      const turn = record(record(result).turn);
      return {
        case: 'startTurn',
        value: create(StartTurnResultSchema, {
          turn: create(TurnSchema, {
            id: str(turn.id),
            status: turnStatusToWire((str(turn.status) || 'running') as 'running' | 'completed' | 'failed' | 'canceled'),
          }),
        }),
      };
    }
    case 'steer_turn':
      return {
        case: 'steerTurn',
        value: create(SteerTurnResultSchema, {
          turnId: str(record(result).turnId),
          messageId: str(record(result).messageId),
        }),
      };
    case 'stage_attachment_begin':
      return {
        case: 'stageAttachmentBegin',
        value: create(StageAttachmentBeginResultSchema, {
          uploadId: str(record(result).uploadId),
        }),
      };
    case 'stage_attachment_chunk':
      return {
        case: 'stageAttachmentChunk',
        value: create(StageAttachmentChunkResultSchema, {
          accepted: int64(num(record(result).accepted)),
        }),
      };
    case 'stage_attachment_commit': {
      const attachment = record(result).attachment;
      if (attachment === undefined) throw new Error('attachment missing');
      return {
        case: 'stageAttachmentCommit',
        value: create(StageAttachmentCommitResultSchema, {
          attachment: toWireAttachment(attachment as MobileAttachmentMeta),
        }),
      };
    }
    case 'stage_attachment_abort':
      return {
        case: 'stageAttachmentAbort',
        value: create(EmptyResultSchema, {}),
      };
    case 'read_attachment':
      return {
        case: 'readAttachment',
        value: create(ReadAttachmentResultSchema, {
          data: fromBase64(str(record(result).data)),
          eof: bool(record(result).eof),
          totalSize: int64(num(record(result).totalSize)),
        }),
      };
    case 'interrupt_turn':
      return { case: 'interruptTurn', value: create(EmptyResultSchema, {}) };
    case 'open_url_on_computer':
      return { case: 'openUrlOnComputer', value: create(EmptyResultSchema, {}) };
    case 'respond_permission':
      return { case: 'respondPermission', value: create(EmptyResultSchema, {}) };
    case 'respond_plan_approval':
      return {
        case: 'respondPlanApproval',
        value: create(RespondPlanApprovalResultSchema, {
          accepted: bool(record(result).accepted),
          turnId: str(record(result).turnId ?? ''),
          error: str(record(result).error ?? ''),
        }),
      };
    case 'set_session_model':
      return {
        case: 'setSessionModel',
        value: create(SetSessionModelResultSchema, {
          effortAdjusted: bool(record(result).effortAdjusted),
          effectiveAt: switchEffectiveAtToWire(record(result).effectiveAt),
          strategy: switchStrategyToWire(record(result).strategy),
          turnId: str(record(result).turnId ?? ''),
        }),
      };
    case 'set_session_mode':
      return {
        case: 'setSessionMode',
        value: create(SetSessionModeResultSchema, {
          effectiveAt: switchEffectiveAtToWire(record(result).effectiveAt),
          strategy: switchStrategyToWire(record(result).strategy),
          turnId: str(record(result).turnId ?? ''),
        }),
      };
    case 'set_session_title': {
      const session = record(result).session as MobileSession | undefined;
      if (session === undefined) throw new Error('set_session_title missing session');
      return {
        case: 'setSessionTitle',
        value: create(SetSessionTitleResultSchema, { session: toWireSession(session) }),
      };
    }
    case 'delete_session':
      return {
        case: 'deleteSession',
        value: create(DeleteSessionResultSchema, {
          sessionId: str(record(result).sessionId),
          warnings: stringArray(record(result).warnings),
        }),
      };
    case 'set_session_agent': {
      const session = record(result).session as MobileSession | undefined;
      if (session === undefined) throw new Error('set_session_agent missing session');
      return {
        case: 'setSessionAgent',
        value: create(SetSessionAgentResultSchema, { session: toWireSession(session) }),
      };
    }
    case 'record_project_selection':
      return {
        case: 'recordProjectSelection',
        value: create(RecordProjectSelectionResultSchema, {
          lastSelectedAt: BigInt(num(record(result).lastSelectedAt)),
        }),
      };
    case 'list_projects': {
      const projects = array(record(result).projects) as MobileProject[];
      return {
        case: 'listProjects',
        value: create(ListProjectsResultSchema, {
          projects: projects.map(toWireProject),
        }),
      };
    }
    case 'get_project': {
      const project = record(result).project as MobileProject | undefined;
      if (project === undefined) throw new Error('get_project missing project');
      return {
        case: 'getProject',
        value: create(GetProjectResultSchema, { project: toWireProject(project) }),
      };
    }
    case 'add_project': {
      const project = record(result).project as MobileProject | undefined;
      if (project === undefined) throw new Error('add_project missing project');
      return {
        case: 'addProject',
        value: create(AddProjectResultSchema, { project: toWireProject(project) }),
      };
    }
    case 'browse_dirs': {
      const data = record(result) as Partial<MobileBrowseDirsResult>;
      return {
        case: 'browseDirs',
        value: create(BrowseDirsResultSchema, {
          path: str(data.path),
          parent: str(data.parent),
          dirs: array(data.dirs).map((entry) => {
            const dir = record(entry);
            return create(BrowseDirSchema, {
              name: str(dir.name),
              path: str(dir.path),
            });
          }),
          error: str(data.error),
        }),
      };
    }
    case 'list_project_sessions': {
      const sessions = array(record(result).sessions) as MobileSession[];
      return {
        case: 'listProjectSessions',
        value: create(ListProjectSessionsResultSchema, {
          sessions: sessions.map(toWireSession),
        }),
      };
    }
    case 'create_file_session': {
      const session = record(result).session as MobileSession | undefined;
      if (session === undefined) throw new Error('create_file_session missing session');
      return {
        case: 'createFileSession',
        value: create(CreateFileSessionResultSchema, {
          session: toWireSession(session),
        }),
      };
    }
    case 'create_project_session': {
      const session = record(result).session as MobileSession | undefined;
      if (session === undefined) throw new Error('create_project_session missing session');
      return {
        case: 'createProjectSession',
        value: create(CreateProjectSessionResultSchema, {
          session: toWireSession(session),
        }),
      };
    }
    case 'get_project_session_preferences': {
      const preferences = record(record(result).preferences);
      return {
        case: 'getProjectSessionPreferences',
        value: create(GetProjectSessionPreferencesResultSchema, {
          preferences: create(ProjectSessionPreferencesSchema, {
            defaults: create(SessionPreferenceSelectionSchema, preferenceSelectionToWire(preferences.defaults)),
            lastUsed: create(SessionPreferenceSelectionSchema, preferenceSelectionToWire(preferences.lastUsed)),
            resolved: create(SessionPreferenceSelectionSchema, preferenceSelectionToWire(preferences.resolved)),
          }),
        }),
      };
    }
    case 'set_project_session_default':
      return {
        case: 'setProjectSessionDefault',
        value: create(SetProjectSessionDefaultResultSchema, {}),
      };
    case 'list_branches': {
      const branches = array(record(result).branches) as MobileBranch[];
      return {
        case: 'listBranches',
        value: create(ListBranchesResultSchema, {
          branches: branches.map(toWireBranch),
        }),
      };
    }
    case 'list_worktrees': {
      const worktrees = array(record(result).worktrees) as MobileWorktree[];
      return {
        case: 'listWorktrees',
        value: create(ListWorktreesResultSchema, {
          worktrees: worktrees.map(toWireWorktree),
        }),
      };
    }
    case 'list_providers': {
      const data = record(result);
      const providers = array(data.providers) as MobileProvider[];
      const officialSubscriptions = array(
        data.officialSubscriptions,
      ) as MobileOfficialSubscription[];
      return {
        case: 'listProviders',
        value: create(ListProvidersResultSchema, {
          providers: providers.map(toWireProvider),
          officialSubscriptions: officialSubscriptions.map(toWireOfficialSubscription),
        }),
      };
    }
    case 'list_usages': {
      const entries = array(record(result).entries) as MobileProviderUsage[];
      return {
        case: 'listUsages',
        value: create(ListUsagesResultSchema, {
          entries: entries.map(toWireProviderUsage),
        }),
      };
    }
    case 'get_provider_usage': {
      const usage = record(result).usage as MobileProviderUsage | undefined;
      if (usage === undefined) throw new Error('get_provider_usage missing usage');
      return {
        case: 'getProviderUsage',
        value: create(GetProviderUsageResultSchema, {
          usage: toWireProviderUsage(usage),
        }),
      };
    }
    case 'get_changes': {
      const data = record(result);
      const changes = array(data.changes) as MobileChange[];
      return {
        case: 'getChanges',
        value: create(GetChangesResultSchema, {
          changes: changes.map(toWireChange),
          error: str(data.error),
          revision: str(data.revision),
          unchanged: data.unchanged === true,
          truncated: data.truncated === true,
        }),
      };
    }
    case 'list_dir': {
      const data = record(result);
      const entries = array(data.entries) as MobileDirEntry[];
      return {
        case: 'listDir',
        value: create(ListDirResultSchema, {
          entries: entries.map(toWireDirEntry),
          error: str(data.error),
          revision: str(data.revision),
          unchanged: data.unchanged === true,
          hasMore: data.hasMore === true,
          nextAfter: str(data.nextAfter),
        }),
      };
    }
    case 'get_change_diff': {
      const data = record(result);
      return {
        case: 'getChangeDiff',
        value: create(GetChangeDiffResultSchema, {
          path: str(data.path),
          diff: str(data.diff),
          binary: data.binary === true,
          truncated: data.truncated === true,
          error: str(data.error),
          revision: str(data.revision),
          size: int64(num(data.size)),
          sha256: str(data.sha256),
          transfer: data.transfer === true,
          transferMaxBytes: int64(num(data.transferMaxBytes)),
        }),
      };
    }
    case 'read_workspace_file': {
      const data = record(result);
      return {
        case: 'readWorkspaceFile',
        value: create(ReadWorkspaceFileResultSchema, {
          path: str(data.path),
          content: str(data.content),
          size: int64(num(data.size)),
          binary: data.binary === true,
          truncated: data.truncated === true,
          error: str(data.error),
          sha256: str(data.sha256),
          transfer: data.transfer === true,
          transferMaxBytes: int64(num(data.transferMaxBytes)),
        }),
      };
    }
    case 'stage_workspace_content': {
      const data = record(result);
      return {
        case: 'stageWorkspaceContent',
        value: create(StageWorkspaceContentResultSchema, {
          sha256: str(data.sha256),
          size: int64(num(data.size)),
          binary: data.binary === true,
          error: str(data.error),
          uploaded: data.uploaded === true,
        }),
      };
    }
    case 'list_commands': {
      const data = record(result);
      const code = optStr(data.code);
      const detail = optStr(data.detail);
      return {
        case: 'listCommands',
        value: create(ListCommandsResultSchema, {
          commands: toWireCommands(array(data.commands) as AgentCommand[]),
          state: commandStateToWire((str(data.state) || 'unavailable') as AgentCommandState),
          ...(code === undefined ? {} : { code }),
          ...(detail === undefined ? {} : { detail }),
        }),
      };
    }
    case 'sync_subscriptions':
      return {
        case: 'syncSubscriptions',
        value: create(SyncSubscriptionsResultSchema, { synced: true }),
      };
    case 'list_session_events': {
      const data = record(result);
      const events = array(data.events) as MobileEvent[];
      return {
        case: 'listSessionEvents',
        value: create(ListSessionEventsResultSchema, {
          events: events.map((event) => toWireEvent(event)),
          lastSeq: int64(num(data.lastSeq)),
          firstSeq: int64(num(data.firstSeq)),
        }),
      };
    }
    case 'list_session_changes': {
      const data = record(result);
      const changes = array(data.changes) as MobileSessionChange[];
      const nextUpdatedAt = optNum(data.nextUpdatedAt);
      const nextSessionId = optStr(data.nextSessionId);
      return {
        case: 'listSessionChanges',
        value: create(ListSessionChangesResultSchema, {
          changes: changes.map(toWireSessionChange),
          hasMore: data.hasMore === true,
          ...(nextUpdatedAt === undefined
            ? {}
            : { nextUpdatedAt: int64(nextUpdatedAt) }),
          ...(nextSessionId === undefined ? {} : { nextSessionId }),
          storeEpoch: str(data.storeEpoch),
        }),
      };
    }
    case 'get_storage_settings': {
      const settings = record(result).settings as MobileStorageSettings | undefined;
      if (settings === undefined) throw new Error('get_storage_settings missing settings');
      return {
        case: 'getStorageSettings',
        value: create(GetStorageSettingsResultSchema, {
          settings: toWireStorageSettings(settings),
        }),
      };
    }
    case 'update_storage_settings': {
      const settings = record(result).settings as MobileStorageSettings | undefined;
      if (settings === undefined) {
        throw new Error('update_storage_settings missing settings');
      }
      return {
        case: 'updateStorageSettings',
        value: create(UpdateStorageSettingsResultSchema, {
          settings: toWireStorageSettings(settings),
        }),
      };
    }
    case 'get_usage_stats': {
      const data = record(result);
      const totals = data.totals as MobileUsageTotals | undefined;
      if (totals === undefined) throw new Error('get_usage_stats missing totals');
      return {
        case: 'getUsageStats',
        value: create(GetUsageStatsResultSchema, {
          buckets: (array(data.buckets) as MobileUsageBucket[]).map(toWireUsageBucket),
          totals: toWireUsageTotals(totals),
          agents: (array(data.agents) as MobileUsageFacet[]).map(toWireUsageFacet),
          providers: (array(data.providers) as MobileUsageFacet[]).map(toWireUsageFacet),
          models: (array(data.models) as MobileUsageFacet[]).map(toWireUsageFacet),
        }),
      };
    }
    case 'list_import_agents': {
      const agents = array(record(result).agents) as MobileImportAgent[];
      return {
        case: 'listImportAgents',
        value: create(ListImportAgentsResultSchema, {
          agents: agents.map(toWireImportAgent),
        }),
      };
    }
    case 'list_import_projects': {
      const data = record(result);
      const nextCursor = optStr(data.nextCursor);
      return {
        case: 'listImportProjects',
        value: create(ListImportProjectsResultSchema, {
          projects: (array(data.items) as MobileImportProject[]).map(
            toWireImportProject,
          ),
          ...(nextCursor === undefined ? {} : { nextCursor }),
          hasMore: bool(data.hasMore),
        }),
      };
    }
    case 'list_import_sessions': {
      const data = record(result);
      const nextCursor = optStr(data.nextCursor);
      return {
        case: 'listImportSessions',
        value: create(ListImportSessionsResultSchema, {
          sessions: (array(data.items) as MobileImportSession[]).map(
            toWireImportSession,
          ),
          ...(nextCursor === undefined ? {} : { nextCursor }),
          hasMore: bool(data.hasMore),
        }),
      };
    }
    case 'import_session': {
      const data = record(result);
      const session = data.session as MobileSession | undefined;
      if (session === undefined) throw new Error('import_session missing session');
      return {
        case: 'importSession',
        value: create(ImportSessionResultSchema, {
          session: toWireSession(session),
          created: bool(data.created),
          projectId: str(data.projectId ?? ''),
        }),
      };
    }
  }
}

/** Decode protobuf bytes (without unsealing) into a mobile RPC response. */
export function decodeMobileResponse(bytes: Uint8Array): MobileResponse {
  return fromWireResponse(fromBinary(ResponseSchema, bytes));
}

function fromWireResponse(message: WireResponse): MobileResponse {
  const ok = message.errorCode === 0;
  const result = ok ? fromWireResult(message.result) : undefined;
  return {
    kind: 'response',
    id: message.id,
    ok,
    ...(result === undefined ? {} : { result }),
    ...(ok
      ? {}
      : {
          error: message.errorMessage,
          errorCode: message.errorCode,
        }),
  };
}

function fromWireResult(
  body: WireResponse['result'],
): unknown {
  switch (body.case) {
    case 'ping':
      return { pong: true };
    case 'listSessions':
      return {
        sessions: body.value.sessions.map(fromWireSession),
        ...(body.value.hasMore ? { hasMore: true } : {}),
        ...(body.value.nextUpdatedAt === undefined
          ? {}
          : { nextUpdatedAt: Number(body.value.nextUpdatedAt) }),
        ...(body.value.nextSessionId === undefined
          ? {}
          : { nextSessionId: body.value.nextSessionId }),
      };
    case 'getSession':
      if (body.value.session === undefined) throw new Error('session missing');
      return {
        session: fromWireSession(body.value.session),
        storeEpoch: body.value.storeEpoch,
      };
    case 'listAgents':
      return { agents: body.value.agents.map(fromWireAgent) };
    case 'detectAgents':
      return { agents: body.value.agents.map(fromWireAgent) };
    case 'getAiRecipient': {
      const { id, provider, model, origin, idle } = body.value;
      return { id, provider, model, origin, idle };
    }
    case 'listModels': {
      const defaults = body.value.providerDefaults.map(fromWireProviderDefaults);
      return {
        models: body.value.models.map(fromWireAvailability),
        ...(defaults.length === 0 ? {} : { providerDefaults: defaults }),
      };
    }
    case 'startTurn': {
      const turn = body.value.turn;
      if (turn === undefined) throw new Error('turn missing');
      return {
        turn: { id: turn.id, status: turnStatusFromWire(turn.status) },
      };
    }
    case 'steerTurn':
      return {
        turnId: body.value.turnId,
        messageId: body.value.messageId,
      };
    case 'stageAttachmentBegin':
      return { uploadId: body.value.uploadId };
    case 'stageAttachmentChunk':
      return { accepted: number64(body.value.accepted) };
    case 'stageAttachmentCommit':
      if (body.value.attachment === undefined) throw new Error('attachment missing');
      return { attachment: fromWireAttachment(body.value.attachment) };
    case 'stageAttachmentAbort':
    case 'interruptTurn':
    case 'respondPermission':
    case 'openUrlOnComputer':
      return {};
    case 'respondPlanApproval':
      return {
        accepted: body.value.accepted,
        turnId: body.value.turnId,
        error: body.value.error,
      };
    case 'readAttachment':
      return {
        data: toBase64(new Uint8Array(body.value.data)),
        eof: body.value.eof,
        totalSize: number64(body.value.totalSize),
      };
    case 'setSessionModel':
      return {
        effortAdjusted: body.value.effortAdjusted,
        effectiveAt: switchEffectiveAtFromWire(body.value.effectiveAt),
        strategy: switchStrategyFromWire(body.value.strategy),
        turnId: body.value.turnId,
      };
    case 'setSessionMode':
      return {
        effectiveAt: switchEffectiveAtFromWire(body.value.effectiveAt),
        strategy: switchStrategyFromWire(body.value.strategy),
        turnId: body.value.turnId,
      };
    case 'setSessionTitle':
      if (body.value.session === undefined) throw new Error('session missing');
      return { session: fromWireSession(body.value.session) };
    case 'deleteSession':
      return {
        sessionId: body.value.sessionId,
        warnings: [...body.value.warnings],
      };
    case 'setSessionAgent':
      if (body.value.session === undefined) throw new Error('session missing');
      return { session: fromWireSession(body.value.session) };
    case 'listProjects':
      return { projects: body.value.projects.map(fromWireProject) };
    case 'recordProjectSelection':
      return { lastSelectedAt: Number(body.value.lastSelectedAt) };
    case 'getProject':
      if (body.value.project === undefined) throw new Error('project missing');
      return { project: fromWireProject(body.value.project) };
    case 'addProject':
      if (body.value.project === undefined) throw new Error('project missing');
      return { project: fromWireProject(body.value.project) };
    case 'browseDirs':
      return {
        path: body.value.path,
        parent: body.value.parent,
        dirs: body.value.dirs.map((dir) => ({ name: dir.name, path: dir.path })),
        ...(body.value.error.length === 0 ? {} : { error: body.value.error }),
      } satisfies MobileBrowseDirsResult;
    case 'listProjectSessions':
      return { sessions: body.value.sessions.map(fromWireSession) };
    case 'createFileSession':
    case 'createProjectSession':
      if (body.value.session === undefined) throw new Error('session missing');
      return { session: fromWireSession(body.value.session) };
    case 'getProjectSessionPreferences': {
      const preferences = body.value.preferences;
      return {
        preferences: {
          defaults: preferenceSelectionFromWire(
            preferences?.defaults ?? { agentId: '', mode: '', providerId: '', effort: EffortLevel.UNSPECIFIED },
          ),
          lastUsed: preferenceSelectionFromWire(
            preferences?.lastUsed ?? { agentId: '', mode: '', providerId: '', effort: EffortLevel.UNSPECIFIED },
          ),
          resolved: preferenceSelectionFromWire(
            preferences?.resolved ?? { agentId: '', mode: '', providerId: '', effort: EffortLevel.UNSPECIFIED },
          ),
        },
      };
    }
    case 'setProjectSessionDefault':
      return {};
    case 'listBranches':
      return { branches: body.value.branches.map(fromWireBranch) };
    case 'listWorktrees':
      return { worktrees: body.value.worktrees.map(fromWireWorktree) };
    case 'listProviders':
      return {
        providers: body.value.providers.map(fromWireProvider),
        officialSubscriptions: body.value.officialSubscriptions.map(
          fromWireOfficialSubscription,
        ),
      };
    case 'listUsages':
      return {
        entries: body.value.entries.map(fromWireProviderUsage),
      } satisfies MobileUsagesResult;
    case 'getProviderUsage':
      if (body.value.usage === undefined) {
        throw new Error('provider usage missing');
      }
      return {
        usage: fromWireProviderUsage(body.value.usage),
      } satisfies MobileProviderUsageResult;
    case 'getChanges':
      return {
        changes: body.value.changes.map(fromWireChange),
        revision: body.value.revision,
        unchanged: body.value.unchanged,
        truncated: body.value.truncated,
        ...(body.value.error.length === 0 ? {} : { error: body.value.error }),
      } satisfies MobileChangesResult;
    case 'listDir':
      return {
        entries: body.value.entries.map(fromWireDirEntry),
        revision: body.value.revision,
        unchanged: body.value.unchanged,
        hasMore: body.value.hasMore,
        nextAfter: body.value.nextAfter,
        ...(body.value.error.length === 0 ? {} : { error: body.value.error }),
      } satisfies MobileDirResult;
    case 'getChangeDiff':
      return {
        path: body.value.path,
        diff: body.value.diff,
        binary: body.value.binary,
        truncated: body.value.truncated,
        revision: body.value.revision,
        ...(body.value.size > 0 ? { size: number64(body.value.size) } : {}),
        ...(body.value.sha256.length === 0 ? {} : { sha256: body.value.sha256 }),
        ...(body.value.transfer ? { transfer: true } : {}),
        ...(body.value.transferMaxBytes > 0n
          ? { transferMaxBytes: number64(body.value.transferMaxBytes) }
          : {}),
        ...(body.value.error.length === 0 ? {} : { error: body.value.error }),
      } satisfies MobileChangeDiff;
    case 'readWorkspaceFile':
      return {
        path: body.value.path,
        content: body.value.content,
        size: number64(body.value.size),
        binary: body.value.binary,
        truncated: body.value.truncated,
        ...(body.value.sha256.length === 0 ? {} : { sha256: body.value.sha256 }),
        ...(body.value.transfer ? { transfer: true } : {}),
        ...(body.value.transferMaxBytes > 0n
          ? { transferMaxBytes: number64(body.value.transferMaxBytes) }
          : {}),
        ...(body.value.error.length === 0 ? {} : { error: body.value.error }),
      } satisfies MobileWorkspaceFileContent;
    case 'stageWorkspaceContent':
      return {
        sha256: body.value.sha256,
        size: number64(body.value.size),
        binary: body.value.binary,
        ...(body.value.uploaded ? { uploaded: true } : {}),
        ...(body.value.error.length === 0 ? {} : { error: body.value.error }),
      } satisfies MobileStagedWorkspaceContent;
    case 'listCommands':
      return {
        commands: fromWireCommands(body.value.commands),
        state: commandStateFromWire(body.value.state),
        ...(body.value.code === undefined ? {} : { code: body.value.code }),
        ...(body.value.detail === undefined ? {} : { detail: body.value.detail }),
      };
    case 'syncSubscriptions':
      return { synced: body.value.synced };
    case 'listSessionEvents':
      return {
        events: body.value.events.map(fromWireEvent),
        lastSeq: number64(body.value.lastSeq),
        firstSeq: number64(body.value.firstSeq),
      };
    case 'listSessionChanges':
      return {
        changes: body.value.changes.map(fromWireSessionChange),
        hasMore: body.value.hasMore,
        ...(body.value.nextUpdatedAt === undefined
          ? {}
          : { nextUpdatedAt: number64(body.value.nextUpdatedAt) }),
        ...(body.value.nextSessionId === undefined
          ? {}
          : { nextSessionId: body.value.nextSessionId }),
        storeEpoch: body.value.storeEpoch,
      } satisfies MobileSessionChangesPage;
    case 'getStorageSettings':
      if (body.value.settings === undefined) throw new Error('settings missing');
      return { settings: fromWireStorageSettings(body.value.settings) };
    case 'updateStorageSettings':
      if (body.value.settings === undefined) throw new Error('settings missing');
      return { settings: fromWireStorageSettings(body.value.settings) };
    case 'getUsageStats': {
      if (body.value.totals === undefined) throw new Error('totals missing');
      return {
        buckets: body.value.buckets.map(fromWireUsageBucket),
        totals: fromWireUsageTotals(body.value.totals),
        agents: body.value.agents.map(fromWireUsageFacet),
        providers: body.value.providers.map(fromWireUsageFacet),
        models: body.value.models.map(fromWireUsageFacet),
      } satisfies MobileUsageStatsResult;
    }
    case 'listImportAgents':
      return {
        agents: body.value.agents.map(fromWireImportAgent),
      } satisfies { agents: MobileImportAgent[] };
    case 'listImportProjects':
      return {
        items: body.value.projects.map(fromWireImportProject),
        hasMore: body.value.hasMore,
        ...(body.value.nextCursor === undefined
          ? {}
          : { nextCursor: body.value.nextCursor }),
      } satisfies MobileImportPage<MobileImportProject>;
    case 'listImportSessions':
      return {
        items: body.value.sessions.map(fromWireImportSession),
        hasMore: body.value.hasMore,
        ...(body.value.nextCursor === undefined
          ? {}
          : { nextCursor: body.value.nextCursor }),
      } satisfies MobileImportPage<MobileImportSession>;
    case 'importSession':
      if (body.value.session === undefined) throw new Error('session missing');
      return {
        session: fromWireSession(body.value.session),
        created: body.value.created,
        projectId: body.value.projectId,
      };
    case undefined:
      return undefined;
  }
}

/** Encode a computer→mobile push (without sealing). */
export function encodeMobilePush(push: MobilePush): Uint8Array {
  switch (push.kind) {
    case 'live_event':
      return toBinary(
        DaemonPushSchema,
        create(DaemonPushSchema, {
          body: { case: 'liveEvent', value: toWireLiveEvent(push.event) },
        }),
      );
    case 'session_events_changed':
      return toBinary(
        DaemonPushSchema,
        create(DaemonPushSchema, {
          body: {
            case: 'sessionEventsChanged',
            value: create(SessionEventsChangedSchema, {
              sessionId: push.sessionId,
              lastSeq: int64(push.lastSeq),
            }),
          },
        }),
      );
    case 'sessions_changed':
      return toBinary(
        DaemonPushSchema,
        create(DaemonPushSchema, {
          body: { case: 'sessionsChanged', value: create(SessionsChangedSchema, {}) },
        }),
      );
    case 'resubscribe_required':
      return toBinary(
        DaemonPushSchema,
        create(DaemonPushSchema, {
          body: {
            case: 'resubscribeRequired',
            value: create(ResubscribeRequiredSchema, {}),
          },
        }),
      );
  }
}

/** Decode protobuf bytes (without unsealing) into a computer→mobile push. */
export function decodeMobilePush(bytes: Uint8Array): MobilePush {
  const body = fromBinary(DaemonPushSchema, bytes).body;
  switch (body.case) {
    case 'liveEvent':
      return { kind: 'live_event', event: fromWireLiveEvent(body.value) };
    case 'sessionEventsChanged':
      return {
        kind: 'session_events_changed',
        sessionId: body.value.sessionId,
        lastSeq: number64(body.value.lastSeq),
      };
    case 'sessionsChanged':
      return { kind: 'sessions_changed' };
    case 'resubscribeRequired':
      return { kind: 'resubscribe_required' };
    case undefined:
      throw new Error('empty mobile push');
  }
}
