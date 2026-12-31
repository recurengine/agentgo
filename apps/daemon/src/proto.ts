import { create } from '@bufbuild/protobuf';
import { isAuthStyle, mergeCapabilities } from '@agentgo/llm/model';
import type {
  AgentCommandList,
  AgentCommandState,
} from '@agentgo/core/agent-command';
import type { EventEnvelope, LiveEventEnvelope } from '@agentgo/core/events';
import type { WorkspaceGitStatus } from '@agentgo/core/projects';
import type { SessionStatus as CoreSessionStatus, TurnStatus } from '@agentgo/core/session';
import type {
  AuthStyle as CoreAuthStyle,
  AvailabilityState as CoreAvailabilityState,
  CatalogProvider,
  CredentialSource as CoreCredentialSource,
  CustomProvider as CoreCustomProvider,
  EffortLevel as CoreEffortLevel,
  ModelAvailability as CoreModelAvailability,
  ModelCapabilities as CoreModelCapabilities,
  ModelRef as CoreModelRef,
  Protocol as CoreProtocol,
  ProtocolBinding as CoreProtocolBinding,
  ProviderEndpoint as CoreProviderEndpoint,
  ProviderModel as CoreProviderModel,
  Route as CoreRoute,
  TurnSnapshot as CoreTurnSnapshot,
} from '@agentgo/llm/model';
import {
  AgentCommandInfoSchema,
  AvailabilityState,
  CommandListState,
  CredentialSource,
  CustomProviderSchema,
  EffortLevel,
  EventSchema,
  LiveEventSchema,
  ModelAvailabilitySchema,
  ModelCapabilitiesSchema,
  ModelRefSchema,
  OfficialSubscriptionSchema,
  Protocol,
  ProtocolBindingSchema,
  ProviderEndpointSchema,
  ProviderModelSchema,
  ProviderUsageAmountSchema,
  ProviderUsageConfigSchema,
  ProviderUsageKind,
  ProviderUsageRefSchema,
  ProviderUsageSchema,
  ProviderUsageState,
  ProviderUsageWindowSchema,
  ProviderUsageWindowStatus,
  Route,
  UsageAdapterOptionSchema,
  UsageTemplateOptionSchema,
  SessionGitState,
  SessionGitStatusSchema,
  SessionNativeContextSchema,
  SessionSchema,
  SessionStatus,
  TurnSchema,
  TurnSnapshotSchema,
  TurnStatus as ProtoTurnStatus,
  type AgentCommandInfo,
  type CustomProvider as ProtoCustomProvider,
  type Event as ProtoEvent,
  type LiveEvent as ProtoLiveEvent,
  type ModelAvailability as ProtoModelAvailability,
  type ModelCapabilities as ProtoModelCapabilities,
  type ModelRef as ProtoModelRef,
  type OfficialSubscription as ProtoOfficialSubscription,
  type ProviderEndpoint as ProtoProviderEndpoint,
  type ProviderModel as ProtoProviderModel,
  type ProviderUsage as ProtoProviderUsage,
  type ProviderUsageConfig as ProtoProviderUsageConfig,
  type ProtocolBinding as ProtoProtocolBinding,
  type Session as ProtoSession,
  type SessionGitStatus as ProtoSessionGitStatus,
  type Turn as ProtoTurn,
  type TurnSnapshot as ProtoTurnSnapshot,
  type UpsertCustomProviderRequest,
} from '@agentgo/proto/daemon';
import type { UpsertProviderInput } from './providers/service.js';
import type { OfficialSubscriptionView } from './agents/subscriptions/service.js';
import type {
  ProviderUsageConfigView,
  ProviderUsageSnapshot,
} from './providers/usage/service.js';
import type { SessionRecord, TurnRecord } from './store/index.js';
import { DaemonError } from './errors.js';

export function toProtoSessionStatus(status: CoreSessionStatus): SessionStatus {
  switch (status) {
    case 'completed':
      return SessionStatus.COMPLETED;
    case 'running':
      return SessionStatus.RUNNING;
    case 'pending':
      return SessionStatus.PENDING;
    case 'ended':
      return SessionStatus.ENDED;
    default:
      return SessionStatus.UNSPECIFIED;
  }
}

export function toProtoCommandState(state: AgentCommandState): CommandListState {
  switch (state) {
    case 'ready':
      return CommandListState.READY;
    case 'unsupported':
      return CommandListState.UNSUPPORTED;
    case 'unavailable':
      return CommandListState.UNAVAILABLE;
    case 'error':
      return CommandListState.ERROR;
    default:
      return CommandListState.UNSPECIFIED;
  }
}

export function toProtoCommandList(list: AgentCommandList): {
  commands: AgentCommandInfo[];
  state: CommandListState;
  code: string;
  detail: string;
} {
  return {
    commands: list.commands.map((command) =>
      create(AgentCommandInfoSchema, {
        name: command.name,
        description: command.description,
        argumentHint: command.argumentHint ?? '',
        aliases: command.aliases ?? [],
        builtin: command.builtin === true,
        source: command.source ?? '',
      }),
    ),
    state: toProtoCommandState(list.state),
    code: list.code ?? '',
    detail: list.detail ?? '',
  };
}

export function toProtoEffort(effort: CoreEffortLevel): EffortLevel {
  switch (effort) {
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
    default:
      return EffortLevel.UNSPECIFIED;
  }
}

export function fromProtoEffort(effort: EffortLevel): CoreEffortLevel | undefined {
  switch (effort) {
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
      return undefined;
  }
}

export function toProtoProtocol(protocol: CoreProtocol): Protocol {
  switch (protocol) {
    case 'anthropic_messages':
      return Protocol.ANTHROPIC_MESSAGES;
    case 'openai_chat':
      return Protocol.OPENAI_CHAT;
    case 'openai_responses':
      return Protocol.OPENAI_RESPONSES;
    case 'gemini_generate_content':
      return Protocol.GEMINI_GENERATE_CONTENT;
    default:
      return Protocol.UNSPECIFIED;
  }
}

export function fromProtoProtocol(protocol: Protocol): CoreProtocol | undefined {
  switch (protocol) {
    case Protocol.ANTHROPIC_MESSAGES:
      return 'anthropic_messages';
    case Protocol.OPENAI_CHAT:
      return 'openai_chat';
    case Protocol.OPENAI_RESPONSES:
      return 'openai_responses';
    case Protocol.GEMINI_GENERATE_CONTENT:
      return 'gemini_generate_content';
    default:
      return undefined;
  }
}

export function toProtoRoute(route: CoreRoute): Route {
  return route === 'native' ? Route.NATIVE : Route.GATEWAY;
}

export function toProtoModelRef(ref: CoreModelRef): ProtoModelRef {
  return create(ModelRefSchema, { providerId: ref.providerId, modelId: ref.modelId });
}

export function fromProtoModelRef(ref: ProtoModelRef | undefined): CoreModelRef | undefined {
  if (ref === undefined || ref.providerId.length === 0 || ref.modelId.length === 0) {
    return undefined;
  }
  return { providerId: ref.providerId, modelId: ref.modelId };
}

export function toProtoSnapshot(snapshot: CoreTurnSnapshot): ProtoTurnSnapshot {
  return create(TurnSnapshotSchema, {
    turnId: BigInt(snapshot.turnId),
    model: toProtoModelRef(snapshot.modelRef),
    effort: toProtoEffort(snapshot.effort),
    route: toProtoRoute(snapshot.route),
    ...(snapshot.mode === undefined ? {} : { mode: snapshot.mode }),
    ...(snapshot.resolvedProtocol === undefined
      ? {}
      : { resolvedProtocol: toProtoProtocol(snapshot.resolvedProtocol) }),
    ...(snapshot.resolvedUpstreamModelId === undefined
      ? {}
      : { resolvedUpstreamModelId: snapshot.resolvedUpstreamModelId }),
    ...(snapshot.agentVersion === undefined ? {} : { agentVersion: snapshot.agentVersion }),
    ...(snapshot.gatewayVersion === undefined ? {} : { gatewayVersion: snapshot.gatewayVersion }),
  });
}

export interface NativeContextSummary {
  agentId: string;
  route: 'native' | 'gateway';
  state: string;
  coveredThroughSeq: number;
}

export function toProtoNativeContext(info: NativeContextSummary) {
  return create(SessionNativeContextSchema, {
    agentId: info.agentId,
    route: info.route,
    state: info.state,
    coveredThroughSeq: BigInt(info.coveredThroughSeq),
  });
}

export function toProtoGitStatus(status: WorkspaceGitStatus): ProtoSessionGitStatus {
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

export function toProtoSession(
  session: SessionRecord,
  nativeContext?: NativeContextSummary,
  gitStatus?: WorkspaceGitStatus,
  gitBranch?: string,
): ProtoSession {
  return create(SessionSchema, {
    id: BigInt(session.id),
    agentId: session.agentId,
    status: toProtoSessionStatus(session.status),
    title: session.title,
    createdAt: BigInt(session.createdAt),
    updatedAt: BigInt(session.updatedAt),
    lastUserMessageAt: BigInt(session.lastUserMessageAt),
    ...(session.desiredModel === undefined
      ? {}
      : { desiredModel: toProtoModelRef(session.desiredModel) }),
    ...(session.desiredEffort === undefined
      ? {}
      : { desiredEffort: toProtoEffort(session.desiredEffort) }),
    ...(session.desiredMode === undefined ? {} : { desiredMode: session.desiredMode }),
    ...(session.projectId === undefined ? {} : { projectId: BigInt(session.projectId) }),
    ...(session.projectPath === undefined ? {} : { projectPath: session.projectPath }),
    ...(nativeContext === undefined
      ? {}
      : { nativeContext: toProtoNativeContext(nativeContext) }),
    ...(gitStatus === undefined ? {} : { gitStatus: toProtoGitStatus(gitStatus) }),
    ...(gitBranch === undefined || gitBranch.length === 0 ? {} : { gitBranch }),
  });
}

/** JSON-safe session snapshot for event payloads (timestamps as numbers). */
export function toProtoSessionJson(session: SessionRecord): Record<string, unknown> {
  const snapshot = toProtoSession(session);
  const { projectId, ...rest } = snapshot;
  return {
    ...rest,
    id: snapshot.id.toString(),
    ...(projectId === undefined ? {} : { projectId: projectId.toString() }),
    createdAt: Number(snapshot.createdAt),
    updatedAt: Number(snapshot.updatedAt),
    lastUserMessageAt: Number(snapshot.lastUserMessageAt),
  };
}

export function toProtoTurnStatus(status: TurnStatus): ProtoTurnStatus {
  switch (status) {
    case 'running':
      return ProtoTurnStatus.RUNNING;
    case 'completed':
      return ProtoTurnStatus.COMPLETED;
    case 'failed':
      return ProtoTurnStatus.FAILED;
    case 'canceled':
      return ProtoTurnStatus.CANCELED;
    default:
      return ProtoTurnStatus.UNSPECIFIED;
  }
}

export function toProtoTurn(turn: TurnRecord): ProtoTurn {
  return create(TurnSchema, {
    id: BigInt(turn.id),
    sessionId: BigInt(turn.sessionId),
    clientTurnId: turn.clientTurnId,
    status: toProtoTurnStatus(turn.status),
    createdAt: BigInt(turn.createdAt),
    ...(turn.snapshot === undefined ? {} : { snapshot: toProtoSnapshot(turn.snapshot) }),
  });
}

export function toProtoEvent(event: EventEnvelope): ProtoEvent {
  return create(EventSchema, {
    seq: BigInt(event.seq),
    sessionId: BigInt(event.sessionId),
    ...(event.turnId === undefined ? {} : { turnId: BigInt(event.turnId) }),
    type: event.type,
    payloadJson: JSON.stringify(event.payload),
    createdAt: BigInt(event.createdAt),
    rowKind: event.rowKind,
    uuid: event.uuid ?? '',
    parentUuid: event.parentUuid ?? '',
    subpath: event.subpath ?? '',
    isSidechain: event.isSidechain === true,
    timestamp: event.timestamp ?? '',
    provider: event.provider ?? '',
  });
}

export function toProtoLiveEvent(event: LiveEventEnvelope): ProtoLiveEvent {
  return create(LiveEventSchema, {
    sessionId: BigInt(event.sessionId),
    ...(event.turnId === undefined ? {} : { turnId: BigInt(event.turnId) }),
    type: event.type,
    payloadJson: JSON.stringify(event.payload),
    createdAt: BigInt(event.createdAt),
  });
}

export function toProtoCapabilities(
  capabilities: CoreModelCapabilities,
): ProtoModelCapabilities {
  return create(ModelCapabilitiesSchema, {
    toolCalling: capabilities.toolCalling,
    vision: capabilities.vision,
    reasoning: capabilities.reasoning,
    contextWindow: BigInt(capabilities.contextWindow),
    effortLevels: capabilities.effortLevels.map(toProtoEffort),
  });
}

function toProtoEndpoint(endpoint: CoreProviderEndpoint): ProtoProviderEndpoint {
  return create(ProviderEndpointSchema, {
    protocol: toProtoProtocol(endpoint.protocol),
    baseUrl: endpoint.baseUrl,
    ...(endpoint.authStyle === undefined ? {} : { authStyle: endpoint.authStyle }),
    ...(endpoint.keyRef === undefined ? {} : { keyRef: endpoint.keyRef }),
    authHeader: endpoint.authHeader ?? '',
    headers: { ...(endpoint.headers ?? {}) },
    query: { ...(endpoint.query ?? {}) },
    extraBodyJson:
      endpoint.extraBody === undefined ? '' : JSON.stringify(endpoint.extraBody),
    allowLoopback: endpoint.allowLoopback === true,
  });
}

function toProtoBinding(
  binding: CoreProtocolBinding,
  base: CoreModelCapabilities,
): ProtoProtocolBinding {
  return create(ProtocolBindingSchema, {
    protocol: toProtoProtocol(binding.protocol),
    ...(binding.upstreamModelId === undefined
      ? {}
      : { upstreamModelId: binding.upstreamModelId }),
    ...(binding.capabilities === undefined
      ? {}
      : { capabilities: toProtoCapabilities(mergeCapabilities(base, binding.capabilities)) }),
  });
}

function toProtoModel(model: CoreProviderModel): ProtoProviderModel {
  return create(ProviderModelSchema, {
    modelId: model.modelId,
    upstreamModelId: model.upstreamModelId,
    capabilities: toProtoCapabilities(model.capabilities),
    bindings: model.bindings.map((binding) => toProtoBinding(binding, model.capabilities)),
  });
}

export function toProtoProvider(provider: CatalogProvider | CoreCustomProvider): ProtoCustomProvider {
  return create(CustomProviderSchema, {
    providerId: provider.providerId,
    name: provider.name,
    ...(provider.keyRef === undefined ? {} : { keyRef: provider.keyRef }),
    endpoints: provider.endpoints.map(toProtoEndpoint),
    models: provider.models.map(toProtoModel),
    ...(provider.presetId === undefined ? {} : { presetId: provider.presetId }),
    ...(provider.regionId === undefined ? {} : { regionId: provider.regionId }),
    ...(provider.category === undefined ? {} : { category: provider.category }),
    ...(provider.defaultModelId === undefined
      ? {}
      : { defaultModelId: provider.defaultModelId }),
    ...(provider.defaultEffort === undefined
      ? {}
      : { defaultEffort: toProtoEffort(provider.defaultEffort) }),
  });
}

export function toProtoAvailability(
  modelRef: CoreModelRef,
  availability: CoreModelAvailability,
  provider: { name: string; official: boolean; vision: boolean },
): ProtoModelAvailability {
  return create(ModelAvailabilitySchema, {
    model: toProtoModelRef(modelRef),
    state: toProtoAvailabilityState(availability.state),
    reasons: availability.reasons,
    route: toProtoRoute(availability.route),
    credentialSource: toProtoCredentialSource(availability.credentialSource),
    ...(availability.endpointProtocol === undefined
      ? {}
      : { endpointProtocol: toProtoProtocol(availability.endpointProtocol) }),
    ...(availability.protocolPair === undefined
      ? {}
      : { protocolPair: availability.protocolPair }),
    effectiveEffortLevels: availability.effectiveEffortLevels.map(toProtoEffort),
    warnings: availability.warnings,
    providerName: provider.name,
    providerOfficial: provider.official,
    vision: provider.vision,
  });
}

function toProtoAvailabilityState(state: CoreAvailabilityState): AvailabilityState {
  switch (state) {
    case 'available':
      return AvailabilityState.AVAILABLE;
    case 'degraded':
      return AvailabilityState.DEGRADED;
    case 'unavailable':
      return AvailabilityState.UNAVAILABLE;
    default:
      return AvailabilityState.UNSPECIFIED;
  }
}

function toProtoCredentialSource(source: CoreCredentialSource): CredentialSource {
  switch (source) {
    case 'subscription':
      return CredentialSource.SUBSCRIPTION;
    case 'apiKey':
      return CredentialSource.API_KEY;
    case 'gatewayToken':
      return CredentialSource.GATEWAY_TOKEN;
    case 'none':
      return CredentialSource.NONE;
    default:
      return CredentialSource.UNSPECIFIED;
  }
}

function fromProtoAuthStyle(value: string): CoreAuthStyle | undefined {
  if (value.length === 0) return undefined;
  if (!isAuthStyle(value)) {
    throw new DaemonError('invalid_argument', `unknown endpoint auth style: ${value}`);
  }
  return value;
}

function parseExtraBodyJson(value: string): Record<string, unknown> | undefined {
  if (value.trim().length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new DaemonError('invalid_argument', 'endpoint extraBodyJson must be valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new DaemonError('invalid_argument', 'endpoint extraBodyJson must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

export function fromProtoProviderInput(
  request: UpsertCustomProviderRequest,
): UpsertProviderInput {
  const defaultEffort = fromProtoEffort(request.defaultEffort);
  return {
    ...(request.providerId.length === 0 ? {} : { providerId: request.providerId }),
    name: request.name,
    ...(request.apiKey.length === 0 ? {} : { apiKey: request.apiKey }),
    ...(request.credentialRef.length === 0 ? {} : { credentialRef: request.credentialRef }),
    ...(request.presetId.length === 0 ? {} : { presetId: request.presetId }),
    ...(request.regionId.length === 0 ? {} : { regionId: request.regionId }),
    ...(request.category.length === 0 ? {} : { category: request.category }),
    ...(request.defaultModelId.length === 0 ? {} : { defaultModelId: request.defaultModelId }),
    ...(defaultEffort === undefined ? {} : { defaultEffort }),
    endpoints: request.endpoints.map((endpoint) => {
      const protocol = fromProtoProtocol(endpoint.protocol);
      if (protocol === undefined) {
        throw new Error('endpoint protocol is required');
      }
      const authStyle = fromProtoAuthStyle(endpoint.authStyle);
      const headers = { ...(endpoint.headers ?? {}) };
      const query = { ...(endpoint.query ?? {}) };
      const extraBody = parseExtraBodyJson(endpoint.extraBodyJson ?? '');
      return {
        protocol,
        baseUrl: endpoint.baseUrl,
        ...(authStyle === undefined ? {} : { authStyle }),
        ...(endpoint.authHeader.length === 0 ? {} : { authHeader: endpoint.authHeader }),
        ...(Object.keys(headers).length === 0 ? {} : { headers }),
        ...(Object.keys(query).length === 0 ? {} : { query }),
        ...(extraBody === undefined ? {} : { extraBody }),
        ...(endpoint.allowLoopback ? { allowLoopback: true } : {}),
        ...(endpoint.apiKey.length === 0 ? {} : { apiKey: endpoint.apiKey }),
        ...(endpoint.keyRef.length === 0 ? {} : { keyRef: endpoint.keyRef }),
      };
    }),
    models: request.models.map((model) => ({
      modelId: model.modelId,
      upstreamModelId:
        model.upstreamModelId.length === 0 ? model.modelId : model.upstreamModelId,
      ...(model.capabilities === undefined
        ? {}
        : {
            capabilities: fromProtoCapabilities(model.capabilities),
          }),
      bindings: model.bindings.map((binding) => {
        const protocol = fromProtoProtocol(binding.protocol);
        if (protocol === undefined) throw new Error('binding protocol is required');
        return {
          protocol,
          ...(binding.upstreamModelId.length === 0
            ? {}
            : { upstreamModelId: binding.upstreamModelId }),
          ...(binding.capabilities === undefined
            ? {}
            : { capabilities: fromProtoCapabilities(binding.capabilities) }),
        };
      }),
    })),
  };
}

function fromProtoCapabilities(
  capabilities: ProtoModelCapabilities,
): CoreModelCapabilities {
  return {
    toolCalling: capabilities.toolCalling,
    vision: capabilities.vision,
    reasoning: capabilities.reasoning,
    contextWindow: Number(capabilities.contextWindow),
    effortLevels: capabilities.effortLevels
      .map(fromProtoEffort)
      .filter((level): level is CoreEffortLevel => level !== undefined),
  };
}

function toProtoUsageState(state: ProviderUsageSnapshot['usage']['state']): ProviderUsageState {
  switch (state) {
    case 'available':
      return ProviderUsageState.AVAILABLE;
    case 'unavailable':
      return ProviderUsageState.UNAVAILABLE;
    default:
      return ProviderUsageState.UNSUPPORTED;
  }
}

function toProtoUsageKind(kind: ProviderUsageSnapshot['ref']['kind']): ProviderUsageKind {
  return kind === 'official_subscription'
    ? ProviderUsageKind.OFFICIAL_SUBSCRIPTION
    : ProviderUsageKind.ADDED_PROVIDER;
}

function toProtoWindowStatus(
  status: ProviderUsageSnapshot['usage']['windows'][number]['status'],
): ProviderUsageWindowStatus {
  return status === 'rate_limited'
    ? ProviderUsageWindowStatus.RATE_LIMITED
    : ProviderUsageWindowStatus.OK;
}

export function toProtoProviderUsage(snapshot: ProviderUsageSnapshot): ProtoProviderUsage {
  return create(ProviderUsageSchema, {
    ref: create(ProviderUsageRefSchema, {
      kind: toProtoUsageKind(snapshot.ref.kind),
      id: snapshot.ref.id,
    }),
    state: toProtoUsageState(snapshot.usage.state),
    reason: snapshot.usage.reason ?? '',
    planName: snapshot.usage.planName ?? '',
    amounts: snapshot.usage.amounts.map((item) =>
      create(ProviderUsageAmountSchema, {
        id: item.id,
        label: item.label,
        unit: item.unit,
        total: item.total ?? '',
        granted: item.granted ?? '',
        toppedUp: item.toppedUp ?? '',
        used: item.used ?? '',
      }),
    ),
    windows: snapshot.usage.windows.map((item) =>
      create(ProviderUsageWindowSchema, {
        id: item.id,
        label: item.label,
        usedPercent: item.usedPercent,
        resetsAt: BigInt(item.resetsAt ?? 0),
        status: toProtoWindowStatus(item.status),
        usedValueUsd: item.usedValueUsd ?? '',
        maxValueUsd: item.maxValueUsd ?? '',
      }),
    ),
    fetchedAt: BigInt(snapshot.fetchedAt),
    stale: snapshot.stale,
    staleReason: snapshot.staleReason ?? '',
  });
}

export function toProtoOfficialSubscription(
  view: OfficialSubscriptionView,
): ProtoOfficialSubscription {
  return create(OfficialSubscriptionSchema, {
    agentId: view.agentId,
    agentName: view.agentName,
    providerName: view.providerName,
    installed: view.installed,
    authenticated: view.authenticated,
    subscriptionLogin: view.subscriptionLogin,
    loginStatus: view.loginStatus,
    planName: view.planName,
  });
}

export function toProtoProviderUsageConfig(
  view: ProviderUsageConfigView,
): ProtoProviderUsageConfig {
  return create(ProviderUsageConfigSchema, {
    enabled: view.enabled,
    adapter: view.adapter,
    baseUrl: view.baseUrl,
    variant: view.variant,
    organizationId: view.organizationId,
    projectId: view.projectId,
    hasExtraCredentials: view.hasExtraCredentials,
    detectedAdapter: view.detectedAdapter,
    adapters: view.adapters.map((item) =>
      create(UsageAdapterOptionSchema, { id: item.id, label: item.label }),
    ),
    customRecipeJson: view.customRecipeJson,
    template: view.template,
    templates: view.templates.map((item) =>
      create(UsageTemplateOptionSchema, {
        id: item.id,
        label: item.label,
        recipeJson: item.recipeJson,
      }),
    ),
  });
}
