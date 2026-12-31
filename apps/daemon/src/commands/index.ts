import { isFileInboxProject, type WorkspaceGitStatus } from '@agentgo/core/projects';
import { createFileWorkspace } from '../sessions/file-inbox.js';
import type { AgentDescriptor, EffortLevel, ModelRef } from '@agentgo/provider';
import type { AgentManager, AgentView } from '../agents/index.js';
import type { ProjectDeletionService } from '../projects/project-deletion.js';
import type { ProjectService } from '../projects/index.js';
import type { OfficialSubscriptionService } from '../agents/subscriptions/service.js';
import type { ProviderUsageService } from '../providers/usage/service.js';
import type { ProviderOAuthService } from '../providers/oauth.js';
import type { SessionPreferenceField, ProjectSessionPreferences } from '@agentgo/core/session-preferences';
import type { SessionManager, SetSessionModelOptions } from '../sessions/index.js';
import { toProtoSession, type NativeContextSummary } from '../proto.js';
import type { Session as ProtoSession } from '@agentgo/proto/daemon';
import type { SessionRecord } from '../store/index.js';
import { DaemonError } from '../errors.js';

/** Feature surface required by the shared commands. */
export interface CommandFeatures {
  agentManager: Pick<AgentManager, 'defaultAgentId'>;
  projects: Pick<ProjectService, 'prepareSessionWorkspace' | 'resolveWorkspaceBaseline' | 'getProject'>;
}

/** Full feature bundle used by the proto RPC adapter. */
export interface DaemonFeatureServices {
  agentManager: AgentManager;
  projects: ProjectService;
  projectDeletion: ProjectDeletionService;
  providerUsage?: ProviderUsageService;
  officialSubscriptions?: OfficialSubscriptionService;
  providerOAuth?: ProviderOAuthService;
}

export interface CommandDeps {
  manager: SessionManager;
  features?: CommandFeatures;
}

/** Domain view shared by both wire adapters (proto and mobile JSON). */
export interface SessionView {
  session: SessionRecord;
  lastSeq: number;
  nativeContext?: NativeContextSummary;
  gitStatus?: WorkspaceGitStatus;
  gitBranch?: string;
}

export function agentViewForDescriptor(
  descriptor: AgentDescriptor,
  isDefault: boolean,
): AgentView {
  return {
    id: descriptor.id,
    name: descriptor.name,
    version: descriptor.version,
    inboundProtocol: descriptor.inboundProtocol,
    switchMode: descriptor.switchMode,
    capabilities: descriptor.capabilities,
    installed: true,
    latestVersion: '',
    executablePath: '',
    loginStatus: 'unknown',
    updateAvailable: false,
    default: isDefault,
  };
}

export function toProtoSessionView(view: SessionView): ProtoSession {
  return toProtoSession(view.session, view.nativeContext, view.gitStatus, view.gitBranch);
}

export async function sessionViewsWithGitInfo(
  manager: SessionManager,
  sessions: readonly SessionRecord[],
): Promise<SessionView[]> {
  const views = sessionViews(manager, sessions);
  const infos = await manager.sessionGitInfos(sessions);
  if (infos.size === 0) return views;
  return views.map((view) => {
    const info = infos.get(view.session.id);
    if (info === undefined) return view;
    const gitStatus = info.status;
    const gitBranch = info.branch.length > 0 ? info.branch : undefined;
    if (gitStatus === null && gitBranch === undefined) return view;
    return {
      ...view,
      ...(gitStatus === null ? {} : { gitStatus }),
      ...(gitBranch === undefined ? {} : { gitBranch }),
    };
  });
}

export async function sessionViewWithGitInfo(
  manager: SessionManager,
  session: SessionRecord,
): Promise<SessionView> {
  const views = await sessionViewsWithGitInfo(manager, [session]);
  return views[0] as SessionView;
}

/** Batch form: two queries for the whole list instead of per session. */
export function sessionViews(
  manager: SessionManager,
  sessions: readonly SessionRecord[],
): SessionView[] {
  const nativeContexts = manager.nativeContextInfos(sessions);
  const lastSeqs = manager.lastSeqs(sessions.map((session) => session.id));
  return sessions.map((session) => {
    const nativeContext = nativeContexts.get(session.id);
    return {
      session,
      lastSeq: lastSeqs.get(session.id) ?? 0,
      ...(nativeContext === undefined ? {} : { nativeContext }),
    };
  });
}

export interface CreateSessionInput {
  agentId?: string;
  model?: ModelRef;
  effort?: EffortLevel;
  mode?: string;
  project?: {
    projectId: string;
    projectPath: string;
    gitBaseBranch?: string;
    gitBaseOid?: string;
  };
}

export async function createSession(
  deps: CommandDeps,
  input: CreateSessionInput,
): Promise<SessionRecord> {
  const agentId =
    input.agentId !== undefined && input.agentId.length > 0
      ? input.agentId
      : deps.features?.agentManager.defaultAgentId() ?? '';
  if (agentId.length === 0) {
    throw new DaemonError('invalid_argument', 'agent is required');
  }
  return deps.manager.createSession(
    agentId,
    input.model,
    input.effort,
    input.project,
    input.mode !== undefined && input.mode.length > 0 ? input.mode : undefined,
  );
}

function launchAgentCatalog(deps: CommandDeps): {
  availableAgentIds: string[];
  defaultAgentId: string;
} {
  return {
    availableAgentIds: deps.manager.listAgentIds(),
    defaultAgentId:
      deps.features?.agentManager.defaultAgentId() ?? '',
  };
}

export async function getProjectSessionPreferences(
  deps: CommandDeps,
  projectId: string,
  options: { resolve?: boolean } = {},
): Promise<ProjectSessionPreferences> {
  if (deps.features === undefined) {
    throw new DaemonError('internal', 'projects unavailable');
  }
  const project = await deps.features.projects.getProject(projectId);
  const stored = deps.manager.readProjectSessionPreferences(projectId);
  if (options.resolve === false) {
    return { defaults: stored.defaults, lastUsed: stored.lastUsed, resolved: {} };
  }
  const resolved = await deps.manager.resolveProjectSessionLaunch(projectId, {
    ...launchAgentCatalog(deps),
    supportsWorktree: project.isGit,
  });
  return { defaults: stored.defaults, lastUsed: stored.lastUsed, resolved };
}

export async function setProjectSessionDefault(
  deps: CommandDeps,
  projectId: string,
  field: SessionPreferenceField,
  value: string | ModelRef | boolean | undefined,
): Promise<void> {
  if (deps.features === undefined) {
    throw new DaemonError('internal', 'projects unavailable');
  }
  await deps.features.projects.getProject(projectId);
  deps.manager.setProjectSessionDefault(projectId, field, value);
}

export interface CreateProjectSessionInput {
  projectId: string;
  baseBranch?: string;
  newBranch?: string;
  worktreeName?: string;
  agentId?: string;
  model?: ModelRef;
  effort?: EffortLevel;
  mode?: string;
  rememberAgent?: boolean;
  syncWorktree?: boolean;
  rememberSyncWorktree?: boolean;
}

export async function createProjectSession(
  deps: CommandDeps,
  input: CreateProjectSessionInput,
): Promise<SessionRecord> {
  if (deps.features === undefined) {
    throw new DaemonError('internal', 'projects unavailable');
  }
  const project = await deps.features.projects.getProject(input.projectId);
  const resolved = await deps.manager.resolveProjectSessionLaunch(input.projectId, {
    availableAgentIds: deps.manager.listAgentIds(),
    defaultAgentId: deps.features.agentManager.defaultAgentId() ?? '',
    ...(input.agentId === undefined || input.agentId.length === 0
      ? {}
      : { selectedAgentId: input.agentId }),
  });
  const workspace = await deps.features.projects.prepareSessionWorkspace(input.projectId, {
    baseBranch: input.baseBranch ?? '',
    ...(input.newBranch === undefined || input.newBranch.length === 0
      ? {}
      : { newBranch: input.newBranch }),
    ...(input.worktreeName === undefined || input.worktreeName.length === 0
      ? {}
      : { worktreeName: input.worktreeName }),
  });
  const inbox = isFileInboxProject(project);
  const baseline = inbox ? null : await deps.features.projects.resolveWorkspaceBaseline(workspace.projectPath);
  const requestedBaseBranch = (input.baseBranch ?? '').trim();
  const gitBaseBranch =
    workspace.worktree !== undefined && requestedBaseBranch.length > 0
      ? requestedBaseBranch
      : baseline?.branch ?? '';
  const gitBaseOid = baseline?.oid ?? '';
  const start = () => createSession(deps, {
    ...(resolved.agentId === undefined ? {} : { agentId: resolved.agentId }),
    ...((input.model ?? resolved.model) === undefined ? {} : { model: input.model ?? resolved.model }),
    ...((input.effort ?? resolved.effort) === undefined
      ? {}
      : { effort: input.effort ?? resolved.effort }),
    ...((input.mode ?? resolved.mode) === undefined
      ? {}
      : { mode: input.mode ?? resolved.mode }),
    project: {
      projectId: workspace.projectId,
      projectPath: workspace.projectPath,
      ...(gitBaseBranch.length === 0 ? {} : { gitBaseBranch }),
      ...(gitBaseOid.length === 0 ? {} : { gitBaseOid }),
    },
  });
  const session = inbox ? await createFileWorkspace(workspace.projectPath, start) : await start();
  if (input.rememberAgent === true) {
    try {
      deps.manager.recordProjectSessionChoice(session.id, { agentId: session.agentId });
    } catch {
      // 记住选择失败不应把已创建的会话报成失败。
    }
  }
  if (
    project.isGit &&
    input.rememberSyncWorktree === true &&
    input.syncWorktree !== undefined
  ) {
    try {
      deps.manager.recordProjectSessionChoice(session.id, {
        syncWorktree: input.syncWorktree,
      });
    } catch {
      // 记住选择失败不应把已创建的会话报成失败。
    }
  }
  return session;
}

export interface StartTurnInput {
  sessionId: string;
  clientTurnId: string;
  input: string;
  modelOverride?: ModelRef;
  effortOverride?: EffortLevel;
  attachmentIds: string[];
  requireInput?: boolean;
  aiRecipientId?: string;
}

export function startTurn(manager: SessionManager, input: StartTurnInput) {
  if (
    input.requireInput === true &&
    input.input.trim().length === 0 &&
    input.attachmentIds.length === 0
  ) {
    throw new DaemonError('invalid_argument', 'missing param: input');
  }
  return manager.startTurn(
    input.sessionId,
    input.clientTurnId,
    input.input,
    input.modelOverride,
    input.effortOverride,
    input.attachmentIds,
    ...(input.aiRecipientId === undefined ? [] : [{ aiRecipientId: input.aiRecipientId }]),
  );
}

export interface SteerTurnInput {
  sessionId: string;
  clientMessageId: string;
  input: string;
  aiRecipientId?: string;
}

export function steerTurn(manager: SessionManager, input: SteerTurnInput) {
  if (input.clientMessageId.trim().length === 0) {
    throw new DaemonError('invalid_argument', 'missing param: clientMessageId');
  }
  if (input.input.trim().length === 0) {
    throw new DaemonError('invalid_argument', 'missing param: input');
  }
  return manager.steerTurn(input.sessionId, input.clientMessageId, input.input, input.aiRecipientId);
}

export interface BeginAttachmentInput {
  sessionId: string;
  clientTurnId: string;
  clientAttachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export async function beginAttachment(
  manager: SessionManager,
  input: BeginAttachmentInput,
): Promise<{ uploadId: string }> {
  manager.getSession(input.sessionId);
  return manager.attachments.begin(input);
}

/** Verify an upload belongs to the given session (mobile JSON path only). */
export async function assertUploadForSession(
  manager: SessionManager,
  sessionId: string,
  uploadId: string,
): Promise<void> {
  manager.getSession(sessionId);
  if ((await manager.attachments.sessionIdForUpload(uploadId)) !== sessionId) {
    throw new DaemonError('not_found', `attachment upload not found: ${uploadId}`);
  }
}

export function appendAttachment(
  manager: SessionManager,
  uploadId: string,
  offset: number,
  data: Uint8Array,
): Promise<number> {
  return manager.attachments.append(uploadId, offset, data);
}

export function commitAttachment(manager: SessionManager, uploadId: string) {
  return manager.attachments.commit(uploadId);
}

export async function abortAttachment(manager: SessionManager, uploadId: string): Promise<void> {
  await manager.attachments.abort(uploadId);
}

export function setSessionModel(
  manager: SessionManager,
  sessionId: string,
  modelRef: ModelRef | undefined,
  effort: EffortLevel | undefined,
  clientRequestId: string,
  remember: { model?: boolean; effort?: boolean } = {},
  options: SetSessionModelOptions = {},
): Promise<Awaited<ReturnType<SessionManager['setSessionModel']>>> {
  if (modelRef === undefined || effort === undefined) {
    throw new DaemonError('invalid_argument', 'model and effort are required');
  }
  return manager
    .setSessionModel(
      sessionId,
      modelRef,
      effort,
      clientRequestId,
      options,
    )
    .then((reply) => {
      if (remember.model === true || remember.effort === true) {
        const session = manager.getSession(sessionId);
        try {
          manager.recordProjectSessionChoice(sessionId, {
            ...(remember.model === true ? { model: modelRef } : {}),
            ...(remember.effort === true && session.desiredEffort !== undefined
              ? { effort: session.desiredEffort }
              : {}),
          });
        } catch {
          // 记住选择失败不应把已成功的切换报成失败。
        }
      }
      return reply;
    });
}

export function setSessionMode(
  manager: SessionManager,
  sessionId: string,
  mode: string,
  aiRecipientId?: string,
): ReturnType<SessionManager['setSessionMode']> {
  if (mode.length === 0) {
    throw new DaemonError('invalid_argument', 'mode is required');
  }
  return manager.setSessionMode(sessionId, mode, aiRecipientId).then((reply) => {
    try {
      manager.recordProjectSessionChoice(sessionId, { mode });
    } catch {
      // 记住选择失败不应把已成功的切换报成失败。
    }
    return reply;
  });
}
