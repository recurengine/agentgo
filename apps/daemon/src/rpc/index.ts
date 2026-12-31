import {
  Code,
  ConnectError,
  type Interceptor,
  type ServiceImpl,
} from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { create } from '@bufbuild/protobuf';
import {
  AgentService,
  DaemonErrorDetailSchema,
  AttachmentService,
  CloudService,
  DaemonService,
  EventService,
  ImportService as ImportRpcService,
  MobileRelayService as MobileRelayRpcService,
  ModelService,
  ProviderOauthStatus,
  ProviderUsageKind,
  ProviderUsageState,
  PowerService,
  ProjectService as ProjectRpcService,
  ProjectSessionPreferenceField as ProtoProjectSessionPreferenceField,
  EffortLevel as ProtoEffortLevel,
  SessionService,
  StatsService,
  StorageService as StorageRpcService,
  TurnService,
  UsageGranularity as ProtoUsageGranularity,
  HostSleepPolicy as ProtoHostSleepPolicy,
  SwitchEffectiveAt,
  SwitchStrategy,
} from '@agentgo/proto/daemon';
import type { UsageGranularity } from '@agentgo/core/usage-stats';
import type { SessionPreferenceField, SessionPreferenceValues, SessionLaunchSettings } from '@agentgo/core/session-preferences';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DaemonError, daemonErrorCode, LiveSubscriptionLaggedError } from '../errors.js';
import { withEntityIdCodec, type DomainServiceImpl } from './id-codec.js';
import type { SessionManager } from '../sessions/index.js';
import type { MobileRelayService } from '../mobile/service.js';
import type { NativeImportService } from '../imports/service.js';
import type { StorageSettingsService } from '../storage/index.js';
import type { CloudGateway } from '../cloud/gateway.js';
import type { AgentView } from '../agents/index.js';
import type { ProjectView } from '../projects/index.js';
import type { NativeContextCapabilities } from '@agentgo/provider';
import {
  unknownHostPowerStatus,
  type HostSleepPolicy,
  type PowerStatusProbe,
} from '../power/index.js';
import {
  inspectChanges,
  inspectFiles,
  readWorkspaceFile,
  readWorkspaceImage,
} from '../sessions/inspect.js';
import {
  agentViewForDescriptor,
  appendAttachment,
  beginAttachment,
  commitAttachment,
  createProjectSession,
  createSession,
  getProjectSessionPreferences,
  setProjectSessionDefault,
  sessionViewWithGitInfo,
  sessionViewsWithGitInfo,
  toProtoSessionView,
  setSessionMode,
  setSessionModel,
  startTurn,
  steerTurn,
  abortAttachment,
  type CommandDeps,
  type DaemonFeatureServices,
} from '../commands/index.js';

function toProtoSwitchEffectiveAt(
  value: 'current_turn' | 'next_turn',
): SwitchEffectiveAt {
  return value === 'current_turn'
    ? SwitchEffectiveAt.CURRENT_TURN
    : SwitchEffectiveAt.NEXT_TURN;
}

function toProtoSwitchStrategy(
  value: 'live' | 'restart' | 'none',
): SwitchStrategy {
  switch (value) {
    case 'live':
      return SwitchStrategy.LIVE;
    case 'restart':
      return SwitchStrategy.RESTART;
    default:
      return SwitchStrategy.NONE;
  }
}

function toProtoPreferenceSelection(values: SessionPreferenceValues): {
  agentId: string;
  mode: string;
  providerId: string;
  model?: ReturnType<typeof toProtoModelRef> | undefined;
  effort: ProtoEffortLevel;
  syncWorktree?: boolean | undefined;
} {
  return {
    agentId: values.agentId ?? '',
    mode: values.mode ?? '',
    providerId: values.providerId ?? '',
    ...(values.model === undefined ? {} : { model: toProtoModelRef(values.model) }),
    effort: values.effort === undefined ? ProtoEffortLevel.UNSPECIFIED : toProtoEffort(values.effort),
    ...(values.syncWorktree === undefined
      ? {}
      : { syncWorktree: values.syncWorktree }),
  };
}

function fromProtoSelection(value: {
  agentId: string;
  mode: string;
  providerId: string;
  model?: ReturnType<typeof toProtoModelRef> | undefined;
  effort: ProtoEffortLevel;
  syncWorktree?: boolean | undefined;
}): SessionPreferenceValues {
  const model = value.model === undefined ? undefined : fromProtoModelRef(value.model);
  const effort = fromProtoEffort(value.effort);
  return {
    ...(value.agentId.length === 0 ? {} : { agentId: value.agentId }),
    ...(value.mode.length === 0 ? {} : { mode: value.mode }),
    ...(value.providerId.length === 0 ? {} : { providerId: value.providerId }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(value.syncWorktree === undefined ? {} : { syncWorktree: value.syncWorktree }),
  };
}

function fromProtoPreferenceField(field: ProtoProjectSessionPreferenceField): SessionPreferenceField {
  switch (field) {
    case ProtoProjectSessionPreferenceField.AGENT:
      return 'agent';
    case ProtoProjectSessionPreferenceField.MODE:
      return 'mode';
    case ProtoProjectSessionPreferenceField.PROVIDER:
      return 'provider';
    case ProtoProjectSessionPreferenceField.MODEL:
      return 'model';
    case ProtoProjectSessionPreferenceField.EFFORT:
      return 'effort';
    case ProtoProjectSessionPreferenceField.SYNC_WORKTREE:
      return 'syncWorktree';
    default:
      throw new DaemonError('invalid_argument', 'unknown preference field');
  }
}

function toProtoPreferences(preferences: {
  defaults: SessionPreferenceValues;
  lastUsed: SessionPreferenceValues;
  resolved: SessionLaunchSettings;
}) {
  return {
    defaults: toProtoPreferenceSelection(preferences.defaults),
    lastUsed: toProtoPreferenceSelection(preferences.lastUsed),
    resolved: toProtoPreferenceSelection(preferences.resolved),
  };
}

type DaemonHandlers = DomainServiceImpl<ServiceImpl<typeof DaemonService>> &
  DomainServiceImpl<ServiceImpl<typeof SessionService>> &
  DomainServiceImpl<ServiceImpl<typeof TurnService>> &
  DomainServiceImpl<ServiceImpl<typeof AttachmentService>> &
  DomainServiceImpl<ServiceImpl<typeof EventService>> &
  DomainServiceImpl<ServiceImpl<typeof ModelService>> &
  DomainServiceImpl<ServiceImpl<typeof AgentService>> &
  DomainServiceImpl<ServiceImpl<typeof MobileRelayRpcService>> &
  DomainServiceImpl<ServiceImpl<typeof ProjectRpcService>> &
  DomainServiceImpl<ServiceImpl<typeof StatsService>> &
  DomainServiceImpl<ServiceImpl<typeof StorageRpcService>> &
  DomainServiceImpl<ServiceImpl<typeof ImportRpcService>> &
  DomainServiceImpl<ServiceImpl<typeof PowerService>>;

function toProtoAgentView(
  agent: AgentView,
  modes: readonly string[] = [],
  nativeContext?: NativeContextCapabilities,
): {
  id: string;
  name: string;
  version: string;
  inboundProtocol: string;
  switchMode: string;
  toolCalling: boolean;
  vision: boolean;
  reasoning: boolean;
  modelSwitch: boolean;
  steering: boolean;
  installed: boolean;
  latestVersion: string;
  executablePath: string;
  loginStatus: string;
  updateAvailable: boolean;
  isDefault: boolean;
  modes: string[];
  nativeContext?: {
    supported: boolean;
    resume: boolean;
    export: string;
    seed: string;
    persistentHome: boolean;
  };
} {
  return {
    id: agent.id,
    name: agent.name,
    version: agent.version,
    inboundProtocol: agent.inboundProtocol,
    switchMode: agent.switchMode,
    toolCalling: agent.capabilities.toolCalling,
    vision: agent.capabilities.vision,
    reasoning: agent.capabilities.reasoning,
    modelSwitch: agent.capabilities.modelSwitch,
    steering: agent.capabilities.steering === true,
    installed: agent.installed,
    latestVersion: agent.latestVersion,
    executablePath: agent.executablePath,
    loginStatus: agent.loginStatus,
    updateAvailable: agent.updateAvailable,
    isDefault: agent.default,
    modes: [...modes],
    ...(nativeContext === undefined
      ? {}
      : {
          nativeContext: {
            supported: nativeContext.supported,
            resume: nativeContext.resume,
            export: nativeContext.export,
            seed: nativeContext.seed,
            persistentHome: nativeContext.persistentHome,
          },
        }),
  };
}

function agentModes(manager: SessionManager, agentId: string): string[] {
  const descriptor = manager.listAgents().find((agent) => agent.id === agentId);
  return (descriptor?.modes ?? []).map((mode) => mode.id);
}

function agentNativeContext(
  manager: SessionManager,
  agentId: string,
): NativeContextCapabilities | undefined {
  return manager.listAgents().find((agent) => agent.id === agentId)?.nativeContext;
}

function toProtoProject(project: ProjectView) {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    currentBranch: project.currentBranch,
    sessionCount: project.sessionCount,
    branchCount: project.branchCount,
    worktreeCount: project.worktreeCount,
    isGit: project.isGit,
    available: project.available,
    unavailableReason: project.unavailableReason,
    ...(project.lastSelectedAt === undefined
      ? {}
      : { lastSelectedAt: BigInt(project.lastSelectedAt) }),
  };
}

import {
  fromProtoEffort,
  fromProtoModelRef,
  fromProtoProviderInput,
  toProtoAvailability,
  toProtoCommandList,
  toProtoEffort,
  toProtoEvent,
  toProtoLiveEvent,
  toProtoModelRef,
  toProtoOfficialSubscription,
  toProtoProvider,
  toProtoProviderUsage,
  toProtoProviderUsageConfig,
  toProtoSnapshot,
  toProtoTurn,
} from '../proto.js';
import { DAEMON_BUILD_ID, DAEMON_VERSION, PROTOCOL_VERSION } from '../version.js';

function fromProtoUsageGranularity(value: ProtoUsageGranularity): UsageGranularity {
  switch (value) {
    case ProtoUsageGranularity.MONTH:
      return 'month';
    case ProtoUsageGranularity.HOUR:
      return 'hour';
    case ProtoUsageGranularity.DAY:
    default:
      return 'day';
  }
}

function toConnectError(error: unknown): ConnectError {
  if (error instanceof ConnectError) return error;
  if (error instanceof LiveSubscriptionLaggedError) {
    return new ConnectError(error.message, Code.ResourceExhausted);
  }
  if (error instanceof DaemonError) {
    const code = daemonErrorCode(error.code);
    return new ConnectError(error.message, code as unknown as Code, undefined, [
      {
        desc: DaemonErrorDetailSchema,
        value: create(DaemonErrorDetailSchema, { code, message: error.message }),
      },
    ]);
  }
  return new ConnectError(error instanceof Error ? error.message : 'internal error', Code.Internal);
}

function requireCloud(cloud: CloudGateway | undefined): CloudGateway {
  if (cloud === undefined) {
    throw new ConnectError('cloud gateway is unavailable', Code.FailedPrecondition);
  }
  return cloud;
}

/**
 * Forward every CloudService procedure to the matching CloudGateway method.
 * The gateway keeps the typed per-procedure surface; this only removes the
 * hand-written pass-through entries from the RPC adapter.
 */
function createCloudHandlers(cloud: CloudGateway | undefined): ServiceImpl<typeof CloudService> {
  const handlers: Record<string, (request: unknown) => unknown> = {};
  for (const localName of Object.keys(CloudService.method)) {
    handlers[localName] = (request: unknown) => {
      const gateway = requireCloud(cloud);
      const method = (
        gateway as unknown as Record<string, ((req: unknown) => unknown) | undefined>
      )[localName];
      if (method === undefined) {
        throw new ConnectError(`unsupported cloud method: ${localName}`, Code.Unimplemented);
      }
      return method.call(gateway, request);
    };
  }
  return handlers as unknown as ServiceImpl<typeof CloudService>;
}

function errorMapper(): Interceptor {
  return (next) => async (request) => {
    try {
      return await next(request);
    } catch (error) {
      throw toConnectError(error);
    }
  };
}

function bearerInterceptor(token: string): Interceptor {
  return (next) => async (request) => {
    const header = request.header.get('authorization');
    if (header !== `Bearer ${token}`) {
      throw new ConnectError('unauthorized', Code.Unauthenticated);
    }
    return next(request);
  };
}

/** 把内部策略映射为 proto 枚举。 */
function toProtoHostSleepPolicy(policy: HostSleepPolicy): ProtoHostSleepPolicy {
  switch (policy) {
    case 'never':
      return ProtoHostSleepPolicy.NEVER;
    case 'idle':
      return ProtoHostSleepPolicy.IDLE;
    default:
      return ProtoHostSleepPolicy.UNSPECIFIED;
  }
}

export function createDaemonHandler(
  manager: SessionManager,
  token: string,
  mobile?: MobileRelayService,
  features?: DaemonFeatureServices,
  cloud?: CloudGateway,
  storage?: StorageSettingsService,
  power?: PowerStatusProbe,
  imports?: NativeImportService,
): (request: IncomingMessage, response: ServerResponse) => void {
  const deps: CommandDeps = { manager, ...(features === undefined ? {} : { features }) };
  return connectNodeAdapter({
    interceptors: [errorMapper(), bearerInterceptor(token)],
    routes: (router) => {
      const originalService = router.service.bind(router);
      const registerService: (definition: unknown, implementation: unknown) => void = (
        definition,
        implementation,
      ) => originalService(definition as never, withEntityIdCodec(definition as { methods: never[] }, implementation as object) as never);
      const handlers: DaemonHandlers = {
        getDaemonInfo() {
          return {
            version: DAEMON_VERSION,
            protocolVersion: PROTOCOL_VERSION,
            buildId: DAEMON_BUILD_ID,
          };
        },
        async listImportAgents() {
          if (imports === undefined) {
            throw new DaemonError('failed_precondition', 'session import unavailable');
          }
          return { agents: await imports.listAgents() };
        },
        async listImportProjects(request) {
          if (imports === undefined) {
            throw new DaemonError('failed_precondition', 'session import unavailable');
          }
          const page = await imports.listProjects(
            request.agentId,
            request.cursor,
            request.limit,
            request.registeredProjectId,
          );
          return {
            projects: page.items.map((project) => ({
              ...project,
              updatedAt: BigInt(project.updatedAt),
            })),
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
          };
        },
        async listImportSessions(request) {
          if (imports === undefined) {
            throw new DaemonError('failed_precondition', 'session import unavailable');
          }
          const page = await imports.listSessions(
            request.agentId,
            request.projectKey,
            request.cursor,
            request.limit,
          );
          return {
            sessions: page.items.map((session) => ({
              ...session,
              createdAt: BigInt(session.createdAt),
              updatedAt: BigInt(session.updatedAt),
              lastUserMessageAt: BigInt(session.lastUserMessageAt),
            })),
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
          };
        },
        async importSession(request) {
          if (imports === undefined) {
            throw new DaemonError('failed_precondition', 'session import unavailable');
          }
          const result = await imports.importSession(
            request.agentId,
            request.projectKey,
            request.nativeSessionId,
          );
          const view = await sessionViewWithGitInfo(manager, result.session);
          return {
            session: toProtoSessionView(view),
            created: result.created,
            projectId: result.projectId,
          };
        },
        async getPowerStatus() {
          const status =
            power === undefined
              ? unknownHostPowerStatus(process.platform)
              : await power.status();
          return {
            platform: status.platform,
            policy: toProtoHostSleepPolicy(status.policy),
            idleSleepSeconds: status.idleSleepSeconds,
            inhibited: status.inhibited,
            onBattery: status.onBattery,
            portable: status.portable,
          };
        },
        async createSession(request) {
          const model = fromProtoModelRef(request.model);
          const effort = fromProtoEffort(request.effort);
          const session = await createSession(deps, {
            ...(request.agentId.length > 0 ? { agentId: request.agentId } : {}),
            ...(model === undefined ? {} : { model }),
            ...(effort === undefined ? {} : { effort }),
            ...(request.mode.length > 0 ? { mode: request.mode } : {}),
          });
          const view = await sessionViewWithGitInfo(manager, session);
          return { session: toProtoSessionView(view) };
        },
        async getSession(request) {
          const view = await sessionViewWithGitInfo(
            manager,
            manager.getSession(request.sessionId),
          );
          return { session: toProtoSessionView(view) };
        },
        async getSessionChanges(request) {
          manager.getSession(request.sessionId);
          const result = await inspectChanges(manager.workspacePathFor(request.sessionId));
          return { changes: result.changes, error: result.error };
        },
        async listSessionFiles(request) {
          manager.getSession(request.sessionId);
          const result = await inspectFiles(manager.workspacePathFor(request.sessionId));
          return {
            files: result.files.map((file) => ({
              path: file.path,
              size: BigInt(file.size),
              updatedAt: BigInt(file.updatedAt),
            })),
            error: result.error,
          };
        },
        async readSessionFile(request) {
          manager.getSession(request.sessionId);
          const result = await readWorkspaceFile(
            manager.workspacePathFor(request.sessionId),
            request.path,
          );
          return {
            path: result.path,
            content: result.content,
            size: BigInt(result.size),
            binary: result.binary,
            truncated: result.truncated,
            error: result.error,
          };
        },
        async readSessionFileImage(request) {
          manager.getSession(request.sessionId);
          const result = await readWorkspaceImage(
            manager.workspacePathFor(request.sessionId),
            request.path,
          );
          return {
            path: result.path,
            data: result.data,
            mimeType: result.mimeType,
            size: BigInt(result.size),
            error: result.error,
          };
        },
        async startTurn(request) {
          const model = fromProtoModelRef(request.modelOverride);
          const effort = fromProtoEffort(request.effortOverride);
          const { turn, resolution } = await startTurn(manager, {
            sessionId: request.sessionId,
            clientTurnId: request.clientTurnId,
            input: request.input,
            ...(model === undefined ? {} : { modelOverride: model }),
            ...(effort === undefined ? {} : { effortOverride: effort }),
            attachmentIds: request.attachmentIds,
          });
          return {
            turn: toProtoTurn(turn),
            snapshot: toProtoSnapshot(resolution.snapshot),
          };
        },
        async steerTurn(request) {
          const result = await steerTurn(manager, {
            sessionId: request.sessionId,
            clientMessageId: request.clientMessageId,
            input: request.input,
          });
          return { turnId: result.turnId, messageId: result.messageId };
        },
        async interruptTurn(request) {
          await manager.interruptTurn(request.sessionId);
          return {};
        },
        async respondPermission(request) {
          await manager.respondPermission(
            request.sessionId,
            request.permissionId,
            request.allow,
          );
          return {};
        },
        async respondPlanApproval(request) {
          const result = await manager.respondPlanApproval(
            request.sessionId,
            request.approvalId,
            request.optionId,
            request.feedback,
          );
          return {
            accepted: result.accepted,
            turnId: result.turnId,
            error: result.error ?? '',
          };
        },
        async beginAttachment(request) {
          const { uploadId } = await beginAttachment(manager, {
            sessionId: request.sessionId,
            clientTurnId: request.clientTurnId,
            clientAttachmentId: request.clientAttachmentId,
            name: request.name,
            mimeType: request.mimeType,
            size: Number(request.size),
            sha256: request.sha256,
          });
          return { uploadId };
        },
        async appendAttachment(request) {
          const accepted = await appendAttachment(
            manager,
            request.uploadId,
            Number(request.offset),
            request.data,
          );
          return { accepted: BigInt(accepted) };
        },
        async commitAttachment(request) {
          const attachment = await commitAttachment(manager, request.uploadId);
          return {
            attachment: {
              id: attachment.id,
              name: attachment.name,
              mimeType: attachment.mimeType,
              size: BigInt(attachment.size),
              sha256: attachment.sha256,
            },
          };
        },
        async abortAttachment(request) {
          await abortAttachment(manager, request.uploadId);
          return {};
        },
        async *readAttachment(request, context) {
          try {
            manager.getSession(request.sessionId);
            let offset = Number(request.offset);
            for (;;) {
              const chunk = await manager.attachments.read(
                request.sessionId,
                request.attachmentId,
                offset,
              );
              if (context.signal.aborted) return;
              yield {
                data: chunk.data,
                eof: chunk.eof,
                totalSize: BigInt(chunk.totalSize),
              };
              if (chunk.eof) return;
              offset += chunk.data.byteLength;
            }
          } catch (error) {
            throw toConnectError(error);
          }
        },
        async setSessionAgent(request) {
          const model = fromProtoModelRef(request.model);
          const effort =
            request.effort === undefined ? undefined : fromProtoEffort(request.effort);
          const session = await manager.setSessionAgent(
            request.sessionId,
            request.agentId,
            model,
            effort,
          );
          const view = await sessionViewWithGitInfo(manager, session);
          return { session: toProtoSessionView(view) };
        },
        async endSession(request) {
          await manager.endSession(request.sessionId);
          return {};
        },
        async deleteSession(request) {
          const result = await manager.deleteSession(request.sessionId);
          return { sessionId: result.sessionId, warnings: result.warnings };
        },
        async listAgents() {
          return { agents: await listAgentInfos(manager, features, false) };
        },
        async listSessions(request) {
          const page = manager.listSessionsPage({
            ...(request.beforeUpdatedAt === undefined
              ? {}
              : { beforeUpdatedAt: Number(request.beforeUpdatedAt) }),
            ...(request.beforeSessionId === undefined
              ? {}
              : { beforeSessionId: request.beforeSessionId }),
            ...(request.limit === undefined ? {} : { limit: request.limit }),
          });
          const views = await sessionViewsWithGitInfo(manager, page.sessions);
          return {
            sessions: views.map((view) => toProtoSessionView(view)),
            hasMore: page.hasMore,
            ...(page.nextUpdatedAt === undefined
              ? {}
              : { nextUpdatedAt: BigInt(page.nextUpdatedAt) }),
            ...(page.nextSessionId === undefined
              ? {}
              : { nextSessionId: page.nextSessionId }),
          };
        },
        async listSessionCommands(request) {
          return toProtoCommandList(
            await manager.listCommands(request.sessionId, request.refresh),
          );
        },
        async *watchSessionSummary(_request, context) {
          for await (const summary of manager.watchSessionSummary(context.signal)) {
            if (context.signal.aborted) return;
            yield { running: summary.running, pending: summary.pending };
          }
        },
        async setSessionModel(request) {
          const result = await setSessionModel(
            manager,
            request.sessionId,
            fromProtoModelRef(request.model),
            fromProtoEffort(request.effort),
            request.clientRequestId,
            { model: request.rememberModel, effort: request.rememberEffort },
            { autoFallback: request.autoFallback },
          );
          return {
            effortAdjusted: result.effortAdjusted ?? false,
            effectiveAt: toProtoSwitchEffectiveAt(result.effectiveAt),
            strategy: toProtoSwitchStrategy(result.strategy),
            turnId: result.turnId ?? '',
          };
        },
        async setSessionMode(request) {
          const result = await setSessionMode(manager, request.sessionId, request.mode);
          return {
            effectiveAt: toProtoSwitchEffectiveAt(result.effectiveAt),
            strategy: toProtoSwitchStrategy(result.strategy),
            turnId: result.turnId ?? '',
          };
        },
        async setSessionTitle(request) {
          const session = await manager.setSessionTitle(request.sessionId, request.title);
          const view = await sessionViewWithGitInfo(manager, session);
          return {
            session: toProtoSessionView(view),
          };
        },
        async listProviders() {
          return { providers: manager.providers.listProviders().map(toProtoProvider) };
        },
        async upsertCustomProvider(request) {
          const provider = await manager.providers.upsert(fromProtoProviderInput(request));
          features?.providerUsage?.invalidate(provider.providerId);
          return { provider: toProtoProvider(provider) };
        },
        async deleteCustomProvider(request) {
          manager.providers.deleteProvider(request.providerId);
          await features?.providerUsage?.removeProvider(request.providerId);
          return {};
        },
        async startProviderOAuth(request) {
          const service = features?.providerOAuth;
          if (service === undefined) {
            throw new DaemonError('failed_precondition', 'provider oauth unavailable');
          }
          const result = await service.start(request.presetId);
          return {
            loginId: result.loginId,
            userCode: result.userCode,
            verificationUri: result.verificationUri,
            expiresAt: BigInt(result.expiresAt),
            intervalSeconds: result.intervalSeconds,
          };
        },
        async pollProviderOAuth(request) {
          const service = features?.providerOAuth;
          if (service === undefined) {
            throw new DaemonError('failed_precondition', 'provider oauth unavailable');
          }
          const result = await service.poll(request.loginId);
          const status = {
            pending: ProviderOauthStatus.PENDING,
            slow_down: ProviderOauthStatus.SLOW_DOWN,
            authorized: ProviderOauthStatus.AUTHORIZED,
            expired: ProviderOauthStatus.EXPIRED,
            denied: ProviderOauthStatus.DENIED,
            failed: ProviderOauthStatus.FAILED,
          }[result.status];
          return {
            status,
            credentialRef: result.credentialRef,
            intervalSeconds: result.intervalSeconds,
          };
        },
        async listModels(request) {
          const models = await manager.listModels(request.agentId);
          const defaults = await manager.listProviderDefaults(request.agentId);
          return {
            models: models.map((item) =>
              toProtoAvailability(item.modelRef, item.availability, {
                name: item.providerName,
                official: item.providerOfficial,
                vision: item.vision,
              }),
            ),
            providerDefaults: defaults.map((item) => ({
              providerId: item.providerId,
              modelId: item.modelId,
              defaultEffort:
                item.effort === undefined
                  ? ProtoEffortLevel.UNSPECIFIED
                  : toProtoEffort(item.effort),
            })),
          };
        },
        async setDefaultModel(request) {
          const modelRef = fromProtoModelRef(request.model);
          const effort = fromProtoEffort(request.effort);
          if (modelRef === undefined || effort === undefined) {
            throw new DaemonError('invalid_argument', 'model and effort are required');
          }
          await manager.providers.setDefaultModel(modelRef, effort);
          return {};
        },
        getDefaultModel() {
          const configured = manager.providers.configuredDefaultModel();
          if (configured === null) return { configured: false };
          return {
            configured: true,
            model: toProtoModelRef(configured.modelRef),
            effort: toProtoEffort(configured.effort),
          };
        },
        clearDefaultModel() {
          manager.providers.clearDefaultModel();
          return {};
        },
        async listProviderUsages(request) {
          const entries = await features?.providerUsage?.list(request.refresh);
          return { entries: (entries ?? []).map(toProtoProviderUsage) };
        },
        async listOfficialSubscriptions() {
          const subscriptions = await features?.officialSubscriptions?.list();
          return {
            subscriptions: (subscriptions ?? []).map(toProtoOfficialSubscription),
          };
        },
        async listOfficialSubscriptionUsages(request) {
          const entries = await features?.officialSubscriptions?.listUsages(request.refresh);
          return { entries: (entries ?? []).map(toProtoProviderUsage) };
        },
        async getProviderUsage(request) {
          const target = request.target;
          if (
            target === undefined ||
            target.id.length === 0 ||
            (target.kind !== ProviderUsageKind.ADDED_PROVIDER &&
              target.kind !== ProviderUsageKind.OFFICIAL_SUBSCRIPTION)
          ) {
            throw new DaemonError('invalid_argument', 'usage target is required');
          }
          if (target.kind === ProviderUsageKind.OFFICIAL_SUBSCRIPTION) {
            const service = features?.officialSubscriptions;
            if (service === undefined) {
              return {
                usage: {
                  ref: { kind: target.kind, id: target.id },
                  state: ProviderUsageState.UNSUPPORTED,
                },
              };
            }
            return {
              usage: toProtoProviderUsage(await service.getUsage(target.id, request.refresh)),
            };
          }
          const service = features?.providerUsage;
          if (service === undefined) {
            throw new DaemonError('internal', 'provider usage unavailable');
          }
          return { usage: toProtoProviderUsage(await service.get(target.id, request.refresh)) };
        },
        async getProviderUsageConfig(request) {
          const service = features?.providerUsage;
          if (service === undefined) {
            throw new DaemonError('internal', 'provider usage unavailable');
          }
          return {
            config: toProtoProviderUsageConfig(await service.getConfig(request.providerId)),
          };
        },
        async setProviderUsageConfig(request) {
          const service = features?.providerUsage;
          if (service === undefined) {
            throw new DaemonError('internal', 'provider usage unavailable');
          }
          return {
            config: toProtoProviderUsageConfig(
              await service.setConfig({
                providerId: request.providerId,
                enabled: request.enabled,
                adapter: request.adapter,
                baseUrl: request.baseUrl,
                variant: request.variant,
                organizationId: request.organizationId,
                projectId: request.projectId,
                accessKeyId: request.accessKeyId,
                secretAccessKey: request.secretAccessKey,
                clearExtraCredentials: request.clearExtraCredentials,
                template: request.template,
                customRecipeJson: request.customRecipeJson,
              }),
            ),
          };
        },
        async addProject(request) {
          if (features === undefined) throw new DaemonError('internal', 'projects unavailable');
          return { project: toProtoProject(await features.projects.addProject(request.path)) };
        },
        async deleteProject(request) {
          if (features === undefined) throw new DaemonError('internal', 'projects unavailable');
          const result = await features.projectDeletion.deleteProject(request.projectId, {
            deleteDirectory: request.deleteDirectory,
            deleteResources: request.deleteResources,
          });
          return {
            projectId: result.projectId,
            unlinkedSessionCount: result.unlinkedSessionCount,
            deletedSessionCount: result.deletedSessionCount,
            localDirectoryRemoved: result.localDirectoryRemoved,
            worktreesRemoved: result.worktreesRemoved,
            warnings: result.warnings,
          };
        },
        async listProjects() {
          if (features === undefined) throw new ConnectError('projects unavailable', Code.Unavailable);
          return {
            projects: (await features.projects.listProjects()).map(toProtoProject),
          };
        },
        async getProject(request) {
          if (features === undefined) throw new DaemonError('internal', 'projects unavailable');
          return { project: toProtoProject(await features.projects.getProject(request.projectId)) };
        },
        async recordProjectSelection(request) {
          if (features === undefined) throw new DaemonError('internal', 'projects unavailable');
          return {
            lastSelectedAt: BigInt(
              features.projects.recordProjectSelection(request.projectId),
            ),
          };
        },
        async listBranches(request) {
          if (features === undefined) throw new DaemonError('internal', 'projects unavailable');
          const branches = await features.projects.listBranches(request.projectId);
          return { branches: branches.map((branch) => ({ name: branch.name, current: branch.current })) };
        },
        async listWorktrees(request) {
          if (features === undefined) throw new DaemonError('internal', 'projects unavailable');
          const worktrees = await features.projects.listWorktrees(request.projectId);
          return {
            worktrees: worktrees.map((worktree) => ({
              path: worktree.path,
              branch: worktree.branch,
              current: worktree.current,
            })),
          };
        },
        async createProjectSession(request) {
          const model = fromProtoModelRef(request.model);
          const effort = fromProtoEffort(request.effort);
          const session = await createProjectSession(deps, {
            projectId: request.projectId,
            baseBranch: request.baseBranch,
            ...(request.newBranch.length === 0 ? {} : { newBranch: request.newBranch }),
            ...(request.worktreeName.length === 0 ? {} : { worktreeName: request.worktreeName }),
            ...(request.agentId.length === 0 ? {} : { agentId: request.agentId }),
            ...(model === undefined ? {} : { model }),
            ...(effort === undefined ? {} : { effort }),
            ...(request.mode.length === 0 ? {} : { mode: request.mode }),
            rememberAgent: request.rememberAgent,
            ...(request.syncWorktree === undefined
              ? {}
              : { syncWorktree: request.syncWorktree }),
            rememberSyncWorktree: request.rememberSyncWorktree,
          });
          const view = await sessionViewWithGitInfo(manager, session);
          return { session: toProtoSessionView(view) };
        },
        async listProjectSessions(request) {
          const views = await sessionViewsWithGitInfo(
            manager,
            manager.listProjectSessions(request.projectId),
          );
          return {
            sessions: views.map((view) =>
              toProtoSessionView(view),
            ),
          };
        },
        async getProjectSessionPreferences(request) {
          const preferences = await getProjectSessionPreferences(deps, request.projectId, {
            resolve: !request.skipResolved,
          });
          return { preferences: toProtoPreferences(preferences) };
        },
        async setProjectSessionDefault(request) {
          const field = fromProtoPreferenceField(request.field);
          const selection = fromProtoSelection(
            request.value ?? {
              agentId: '',
              mode: '',
              providerId: '',
              effort: ProtoEffortLevel.UNSPECIFIED,
            },
          );
          let value: string | boolean | ReturnType<typeof fromProtoModelRef> | undefined;
          switch (field) {
            case 'agent':
              value = selection.agentId;
              break;
            case 'mode':
              value = selection.mode;
              break;
            case 'provider':
              value = selection.providerId;
              break;
            case 'model':
              value = selection.model;
              break;
            case 'effort':
              value = selection.effort;
              break;
            case 'syncWorktree':
              value = selection.syncWorktree;
              break;
          }
          await setProjectSessionDefault(deps, request.projectId, field, value);
          return {};
        },
        async detectAgents() {
          manager.invalidateModelCatalog();
          return { agents: await listAgentInfos(manager, features, true) };
        },
        async installAgent(request) {
          if (features === undefined) throw new DaemonError('internal', 'agents unavailable');
          const agent = await features.agentManager.install(request.agentId);
          manager.invalidateModelCatalog(request.agentId);
          return {
            agent: toProtoAgentView(
              agent,
              agentModes(manager, agent.id),
              agentNativeContext(manager, agent.id),
            ),
          };
        },
        async upgradeAgent(request) {
          if (features === undefined) throw new DaemonError('internal', 'agents unavailable');
          const agent = await features.agentManager.upgrade(request.agentId);
          manager.invalidateModelCatalog(request.agentId);
          return {
            agent: toProtoAgentView(
              agent,
              agentModes(manager, agent.id),
              agentNativeContext(manager, agent.id),
            ),
          };
        },
        async setDefaultAgent(request) {
          if (features === undefined) throw new DaemonError('internal', 'agents unavailable');
          await features.agentManager.setDefault(request.agentId);
          return {};
        },
        clearDefaultAgent() {
          if (features === undefined) throw new DaemonError('internal', 'agents unavailable');
          features.agentManager.clearDefault();
          return {};
        },
        getMobileRelayInfo() {
          if (mobile === undefined) {
            throw new ConnectError('mobile relay unavailable', Code.Unavailable);
          }
          const info = mobile.info();
          return {
            computerId: info.computerId.length > 0 ? BigInt(info.computerId) : 0n,
            pairingKey: info.pairingKey,
            enabled: info.enabled,
            connected: info.connected,
            authLost: info.authLost,
            lastError: info.lastError,
          };
        },
        async setMobileRelay(request) {
          if (mobile === undefined) {
            throw new ConnectError('mobile relay unavailable', Code.Unavailable);
          }
          const info = await mobile.configure({ enabled: request.enabled });
          return { enabled: info.enabled };
        },
        async resetMobilePairingKey() {
          if (mobile === undefined) {
            throw new ConnectError('mobile relay unavailable', Code.Unavailable);
          }
          const result = await mobile.resetPairingKey();
          return {
            ...result,
            computerId: result.computerId.length > 0 ? BigInt(result.computerId) : 0n,
          };
        },
        async *subscribeEvents(request, context) {
          try {
            for await (const event of manager.subscribe(
              request.sessionId,
              Number(request.afterSeq),
            )) {
              if (context.signal.aborted) return;
              yield { event: toProtoEvent(event) };
            }
          } catch (error) {
            throw toConnectError(error);
          }
        },
        async listSessionEvents(request) {
          const result = manager.listEvents(request.sessionId, {
            afterSeq: Number(request.afterSeq),
            ...(request.beforeSeq === undefined
              ? {}
              : { beforeSeq: Number(request.beforeSeq) }),
            limit: request.limit,
          });
          return {
            events: result.events.map(toProtoEvent),
            lastSeq: BigInt(result.lastSeq),
            firstSeq: BigInt(result.firstSeq),
          };
        },
        async *subscribeLive(request, context) {
          try {
            for await (const event of manager.subscribeLive(request.sessionId)) {
              if (context.signal.aborted) return;
              yield { event: toProtoLiveEvent(event) };
            }
          } catch (error) {
            throw toConnectError(error);
          }
        },
        async getUsageStats(request) {
          const result = manager.getUsageStats({
            from: Number(request.from),
            to: Number(request.to),
            granularity: fromProtoUsageGranularity(request.granularity),
            agentIds: request.agentIds,
            providerIds: request.providerIds,
            modelIds: request.modelIds,
          });
          return {
            buckets: result.buckets.map((bucket) => ({
              start: BigInt(bucket.start),
              inputCachedTokens: BigInt(bucket.inputCachedTokens),
              inputUncachedTokens: BigInt(bucket.inputUncachedTokens),
              outputTokens: BigInt(bucket.outputTokens),
              turnCount: BigInt(bucket.turnCount),
              modelRequestCount: BigInt(bucket.modelRequestCount),
            })),
            totals: {
              inputCachedTokens: BigInt(result.totals.inputCachedTokens),
              inputUncachedTokens: BigInt(result.totals.inputUncachedTokens),
              outputTokens: BigInt(result.totals.outputTokens),
              turnCount: BigInt(result.totals.turnCount),
              modelRequestCount: BigInt(result.totals.modelRequestCount),
              turnsWithUsage: BigInt(result.totals.turnsWithUsage),
            },
            agents: result.agents,
            providers: result.providers,
            models: result.models,
          };
        },
        getStorageSettings() {
          if (storage === undefined) {
            throw new DaemonError('failed_precondition', 'storage settings unavailable');
          }
          return { settings: storage.getSettings() };
        },
        async updateStorageSettings(request) {
          if (storage === undefined) {
            throw new DaemonError('failed_precondition', 'storage settings unavailable');
          }
          return {
            settings: await storage.updateSettings({
              ...(request.usageRetentionMonths === undefined
                ? {}
                : { usageRetentionMonths: request.usageRetentionMonths }),
              ...(request.sessionRetentionMonths === undefined
                ? {}
                : { sessionRetentionMonths: request.sessionRetentionMonths }),
            }),
          };
        },
      };

      registerService(DaemonService, {
        getDaemonInfo: handlers.getDaemonInfo,
      });
      registerService(CloudService, createCloudHandlers(cloud));
      registerService(SessionService, {
        createSession: handlers.createSession,
        getSession: handlers.getSession,
        getSessionChanges: handlers.getSessionChanges,
        listSessionFiles: handlers.listSessionFiles,
        readSessionFile: handlers.readSessionFile,
        readSessionFileImage: handlers.readSessionFileImage,
        setSessionAgent: handlers.setSessionAgent,
        endSession: handlers.endSession,
        deleteSession: handlers.deleteSession,
        setSessionModel: handlers.setSessionModel,
        setSessionMode: handlers.setSessionMode,
        setSessionTitle: handlers.setSessionTitle,
        listSessions: handlers.listSessions,
        watchSessionSummary: handlers.watchSessionSummary,
        listSessionCommands: handlers.listSessionCommands,
      });
      registerService(TurnService, {
        startTurn: handlers.startTurn,
        steerTurn: handlers.steerTurn,
        interruptTurn: handlers.interruptTurn,
        respondPermission: handlers.respondPermission,
        respondPlanApproval: handlers.respondPlanApproval,
      });
      registerService(AttachmentService, {
        beginAttachment: handlers.beginAttachment,
        appendAttachment: handlers.appendAttachment,
        commitAttachment: handlers.commitAttachment,
        abortAttachment: handlers.abortAttachment,
        readAttachment: handlers.readAttachment,
      });
      registerService(EventService, {
        subscribeEvents: handlers.subscribeEvents,
        listSessionEvents: handlers.listSessionEvents,
        subscribeLive: handlers.subscribeLive,
      });
      registerService(ModelService, {
        listProviders: handlers.listProviders,
        upsertCustomProvider: handlers.upsertCustomProvider,
        deleteCustomProvider: handlers.deleteCustomProvider,
        startProviderOAuth: handlers.startProviderOAuth,
        pollProviderOAuth: handlers.pollProviderOAuth,
        listModels: handlers.listModels,
        setDefaultModel: handlers.setDefaultModel,
        getDefaultModel: handlers.getDefaultModel,
        clearDefaultModel: handlers.clearDefaultModel,
        listProviderUsages: handlers.listProviderUsages,
        listOfficialSubscriptions: handlers.listOfficialSubscriptions,
        listOfficialSubscriptionUsages: handlers.listOfficialSubscriptionUsages,
        getProviderUsage: handlers.getProviderUsage,
        getProviderUsageConfig: handlers.getProviderUsageConfig,
        setProviderUsageConfig: handlers.setProviderUsageConfig,
      });
      registerService(AgentService, {
        listAgents: handlers.listAgents,
        detectAgents: handlers.detectAgents,
        installAgent: handlers.installAgent,
        upgradeAgent: handlers.upgradeAgent,
        setDefaultAgent: handlers.setDefaultAgent,
        clearDefaultAgent: handlers.clearDefaultAgent,
      });
      registerService(MobileRelayRpcService, {
        getMobileRelayInfo: handlers.getMobileRelayInfo,
        setMobileRelay: handlers.setMobileRelay,
        resetMobilePairingKey: handlers.resetMobilePairingKey,
      });
      registerService(ProjectRpcService, {
        addProject: handlers.addProject,
        deleteProject: handlers.deleteProject,
        listProjects: handlers.listProjects,
        getProject: handlers.getProject,
        recordProjectSelection: handlers.recordProjectSelection,
        listBranches: handlers.listBranches,
        listWorktrees: handlers.listWorktrees,
        createProjectSession: handlers.createProjectSession,
        listProjectSessions: handlers.listProjectSessions,
        getProjectSessionPreferences: handlers.getProjectSessionPreferences,
        setProjectSessionDefault: handlers.setProjectSessionDefault,
      });
      registerService(StatsService, {
        getUsageStats: handlers.getUsageStats,
      });
      registerService(StorageRpcService, {
        getStorageSettings: handlers.getStorageSettings,
        updateStorageSettings: handlers.updateStorageSettings,
      });
      registerService(PowerService, {
        getPowerStatus: handlers.getPowerStatus,
      });
      registerService(ImportRpcService, {
        listImportAgents: handlers.listImportAgents,
        listImportProjects: handlers.listImportProjects,
        listImportSessions: handlers.listImportSessions,
        importSession: handlers.importSession,
      });
    },
  });
}

async function listAgentInfos(
  manager: SessionManager,
  features: DaemonFeatureServices | undefined,
  checkLatest: boolean,
): Promise<ReturnType<typeof toProtoAgentView>[]> {
  const views = features === undefined ? [] : await features.agentManager.list(checkLatest);
  const byId = new Map(views.map((view) => [view.id, view]));
  const descriptors = manager.listAgents();
  const descriptorsById = new Map(descriptors.map((descriptor) => [descriptor.id, descriptor]));
  const modesById = new Map(
    descriptors.map((descriptor) => [
      descriptor.id,
      (descriptor.modes ?? []).map((mode) => mode.id),
    ]),
  );
  const result: ReturnType<typeof toProtoAgentView>[] = [];
  const seen = new Set<string>();
  for (const descriptor of descriptors) {
    const view = byId.get(descriptor.id);
    seen.add(descriptor.id);
    result.push(
      view === undefined
        ? toProtoAgentView(
            agentViewForDescriptor(
              descriptor,
              features?.agentManager.defaultAgentId() === descriptor.id,
            ),
            modesById.get(descriptor.id) ?? [],
            descriptor.nativeContext,
          )
        : toProtoAgentView(
            view,
            modesById.get(descriptor.id) ?? [],
            descriptorsById.get(descriptor.id)?.nativeContext,
          ),
    );
  }
  for (const view of views) {
    if (!seen.has(view.id)) {
      result.push(
        toProtoAgentView(
          view,
          modesById.get(view.id) ?? [],
          descriptorsById.get(view.id)?.nativeContext,
        ),
      );
    }
  }
  return result;
}
