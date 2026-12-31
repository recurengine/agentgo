import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { useMessages } from '../lib/i18n.js';
import { localizedError } from '../lib/errors.js';
import { EffortLevel, type AgentInfo, type BranchInfo, type ModelAvailability } from '@agentgo/proto/daemon';
import type { Project, Session } from '@agentgo/client/daemon';
import { defaultBaseBranch, isFileInboxProject } from '@agentgo/core/projects';
import type { ModelRefValue } from '../lib/model-picker.js';
import { type SessionViewState } from '../lib/session-store.js';
import { upsertSession } from '../lib/session-list.js';
import type {
  ProjectMenuState,
  ProjectSessionFormValues,
  SessionDialogMode,
} from '../projects/types.js';
import type { SessionTab } from '../sessions/types.js';
import type { NavKey } from '../shell/nav.js';

export interface UseSessionCreationOptions {
  client: DaemonClient | null;
  nav: NavKey;
  projectId: string | null;
  selected: string | null;
  sessions: Session[];
  projects: Project[];
  agents: AgentInfo[];
  agentId: string;
  projectBranches: BranchInfo[];
  projectBranchesProjectId: string | null;
  model: ModelRefValue | null;
  modelsAgentId: string | null;
  models: ModelAvailability[];
  effort: EffortLevel;
  setAgentId: Dispatch<SetStateAction<string>>;
  setModel: Dispatch<SetStateAction<ModelRefValue | null>>;
  setModelProviderId: Dispatch<SetStateAction<string>>;
  setEffort: Dispatch<SetStateAction<EffortLevel>>;
  setMode: Dispatch<SetStateAction<string>>;
  setChat: Dispatch<SetStateAction<SessionViewState>>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setSelected: Dispatch<SetStateAction<string | null>>;
  setTab: Dispatch<SetStateAction<SessionTab>>;
  setNav: Dispatch<SetStateAction<NavKey>>;
  setProjectId: Dispatch<SetStateAction<string | null>>;
  reportError: (error: unknown) => void;
  setProjectMenu: Dispatch<SetStateAction<ProjectMenuState | null>>;
  setProjectDeleteTargetId: Dispatch<SetStateAction<string | null>>;
  loadProjects: () => Promise<void>;
  recordProjectSelection?: (projectId: string) => void;
}

export interface UseSessionCreationResult {
  sessionDialogMode: SessionDialogMode | null;
  setSessionDialogMode: Dispatch<SetStateAction<SessionDialogMode | null>>;
  sessionBranches: BranchInfo[];
  sessionBranchesProjectId: string | null;
  sessionBranchesLoading: boolean;
  sessionDialogError: string | null;
  projectForm: ProjectSessionFormValues;
  openProjectSessionDialog: () => Promise<void>;
  openNewChatDialog: () => Promise<void>;
  changeSessionProject: (nextProjectId: string) => Promise<void>;
  changeSessionForm: (next: ProjectSessionFormValues) => void;
  createSessionFromDialog: () => Promise<void>;
  cancelBranchRequests: () => void;
}

/**
 * Owns the cross-page project session creation dialog (Sessions "new chat"
 * and Projects), including branch/worktree fallback state and stale-request
 * sequencing.
 */
async function resolvedProjectPreferences(
  client: DaemonClient,
  projectId: string,
): Promise<{ agentId?: string; syncWorktree?: boolean }> {
  try {
    const response = await client.getProjectSessionPreferences({ projectId });
    const agentId = response.preferences?.resolved?.agentId ?? '';
    const syncWorktree = response.preferences?.resolved?.syncWorktree;
    return {
      ...(agentId.length > 0 ? { agentId } : {}),
      ...(syncWorktree === undefined ? {} : { syncWorktree }),
    };
  } catch {
    return {};
  }
}

export function useSessionCreation({
  client,
  nav,
  projectId,
  selected,
  sessions,
  projects,
  agents,
  agentId,
  projectBranches,
  projectBranchesProjectId,
  setAgentId,
  setModel,
  setModelProviderId,
  setEffort,
  setMode,
  setSessions,
  setSelected,
  setTab,
  setNav,
  setProjectId,
  reportError,
  setProjectMenu,
  setProjectDeleteTargetId,
  loadProjects,
  recordProjectSelection,
}: UseSessionCreationOptions): UseSessionCreationResult {
  const copy = useMessages().desktop.errors;
  const [sessionDialogMode, setSessionDialogMode] = useState<SessionDialogMode | null>(null);
  const [sessionBranches, setSessionBranches] = useState<BranchInfo[]>([]);
  const [sessionBranchesProjectId, setSessionBranchesProjectId] = useState<string | null>(null);
  const [sessionBranchesLoading, setSessionBranchesLoading] = useState(false);
  const [sessionDialogError, setSessionDialogError] = useState<string | null>(null);
  const [projectForm, setProjectForm] = useState<ProjectSessionFormValues>({
    projectId: '',
    syncWorktree: true,
    baseBranch: '',
    newBranch: '',
    worktreeName: '',
    agentId: '',
  });
  const sessionBranchesSeq = useRef(0);

  const openProjectSessionDialog = async (): Promise<void> => {
    const selectedProject = projects.find((project) => project.id === projectId) ?? null;
    if (client === null || selectedProject === null) return;
    setSessionDialogError(null);
    const seq = ++sessionBranchesSeq.current;
    const isGit = selectedProject.isGit === true;
    setSessionBranches([]);
    setSessionBranchesProjectId(selectedProject.id);
    setSessionBranchesLoading(isGit);
    let branches: BranchInfo[] = [];
    let branchError: string | null = null;
    if (isGit) {
      try {
        const response = await client.listBranches({ projectId: selectedProject.id });
        branches = response.branches;
      } catch (error) {
        branches =
          projectBranchesProjectId === selectedProject.id ? projectBranches : [];
        branchError = error instanceof Error ? error.message : 'load branches failed';
      }
    }
    const preferred = await resolvedProjectPreferences(client, selectedProject.id);
    if (seq !== sessionBranchesSeq.current) return;
    setSessionBranches(branches);
    setSessionBranchesLoading(false);
    setSessionDialogError(branchError);
    setProjectForm((previous) => ({
      ...previous,
      projectId: selectedProject.id,
      syncWorktree: isGit ? (preferred.syncWorktree ?? true) : true,
      baseBranch: isGit ? defaultBaseBranch(branches, selectedProject.currentBranch) : '',
      newBranch: '',
      worktreeName: '',
      agentId: preferred.agentId ?? agents[0]?.id ?? '',
      agentTouched: false,
      syncWorktreeTouched: false,
    }));
    setSessionDialogMode('project');
  };

  const openNewChatDialog = async (): Promise<void> => {
    if (client === null || agents.length === 0 || projects.length === 0) return;
    setSessionDialogError(null);
    const selectedSession =
      selected === null ? undefined : sessions.find((session) => session.id === selected);
    const regularProjects = projects.filter((project) => !isFileInboxProject(project));
    const target =
      regularProjects.find((project) => project.id === selectedSession?.projectId) ??
      regularProjects.find((project) => project.id === projectId) ??
      regularProjects[0] ??
      projects[0];
    if (target === undefined) return;
    const seq = ++sessionBranchesSeq.current;
    const isGit = target.isGit === true;
    setSessionBranches([]);
    setSessionBranchesProjectId(target.id);
    setSessionBranchesLoading(isGit);
    let branches: BranchInfo[] = [];
    let branchError: string | null = null;
    if (isGit) {
      try {
        const response = await client.listBranches({ projectId: target.id });
        branches = response.branches;
      } catch (error) {
        branches = projectBranchesProjectId === target.id ? projectBranches : [];
        branchError = error instanceof Error ? error.message : 'load branches failed';
      }
    }
    const preferred = await resolvedProjectPreferences(client, target.id);
    if (seq !== sessionBranchesSeq.current) return;
    setSessionBranches(branches);
    setSessionBranchesLoading(false);
    setSessionDialogError(branchError);
    setProjectForm({
      projectId: target.id,
      syncWorktree: isGit ? (preferred.syncWorktree ?? true) : true,
      baseBranch: isGit ? defaultBaseBranch(branches, target.currentBranch) : '',
      newBranch: '',
      worktreeName: '',
      agentId: preferred.agentId ?? agents[0]?.id ?? '',
      agentTouched: false,
      syncWorktreeTouched: false,
    });
    setSessionDialogMode('new-chat');
  };

  const changeSessionProject = async (nextProjectId: string): Promise<void> => {
    if (nextProjectId === projectForm.projectId) return;
    const target = projects.find((project) => project.id === nextProjectId);
    if (target === undefined) return;
    if (!isFileInboxProject(target)) recordProjectSelection?.(target.id);
    const seq = ++sessionBranchesSeq.current;
    const isGit = target.isGit === true;
    setSessionDialogError(null);
    setSessionBranches([]);
    setSessionBranchesProjectId(target.id);
    setSessionBranchesLoading(isGit);
    setProjectForm((previous) => ({
      ...previous,
      projectId: target.id,
      baseBranch: isGit ? target.currentBranch : '',
      newBranch: '',
      worktreeName: '',
      agentId: '',
      syncWorktree: true,
      agentTouched: false,
      syncWorktreeTouched: false,
    }));
    if (client !== null) {
      const preferred = await resolvedProjectPreferences(client, target.id);
      if (seq === sessionBranchesSeq.current) {
        const fallbackAgent = preferred.agentId ?? agents[0]?.id ?? '';
        setProjectForm((previous) => {
          if (previous.projectId !== target.id) return previous;
          return {
            ...previous,
            ...(previous.agentTouched === true ? {} : { agentId: fallbackAgent }),
            ...(isGit &&
            previous.syncWorktreeTouched !== true &&
            preferred.syncWorktree !== undefined
              ? { syncWorktree: preferred.syncWorktree }
              : {}),
          };
        });
      }
    }
    if (!isGit || client === null) {
      setSessionBranchesLoading(false);
      return;
    }
    try {
      const response = await client.listBranches({ projectId: target.id });
      if (seq !== sessionBranchesSeq.current) return;
      setSessionBranches(response.branches);
      setProjectForm((previous) =>
        previous.projectId === target.id
          ? {
              ...previous,
              baseBranch: defaultBaseBranch(response.branches, target.currentBranch),
            }
          : previous,
      );
    } catch (error) {
      if (seq !== sessionBranchesSeq.current) return;
      setSessionDialogError(error instanceof Error ? error.message : 'load branches failed');
    } finally {
      if (seq === sessionBranchesSeq.current) setSessionBranchesLoading(false);
    }
  };

  const changeSessionForm = (next: ProjectSessionFormValues): void => {
    const target = projects.find((project) => project.id === next.projectId);
    if (target === undefined) {
      setProjectForm(next);
      return;
    }
    if (target.isGit !== true || target.available === false) {
      setProjectForm({ ...next, baseBranch: '', newBranch: '', worktreeName: '' });
      return;
    }
    if (!next.syncWorktree) {
      setProjectForm({
        ...next,
        baseBranch: target.currentBranch,
        newBranch: '',
        worktreeName: '',
      });
      return;
    }
    setProjectForm({
      ...next,
      baseBranch: next.baseBranch.length > 0 ? next.baseBranch : target.currentBranch,
    });
  };

  const createSessionFromDialog = async (): Promise<void> => {
    if (client === null) throw localizedError(copy.daemonDisconnected);
    const targetProject = projects.find((project) => project.id === projectForm.projectId);
    if (targetProject === undefined) throw localizedError(copy.selectProject);
    if (targetProject.available === false) {
      throw localizedError(copy.projectPathUnavailable);
    }
    const isGit = targetProject.isGit === true;
    const sync = isGit && projectForm.syncWorktree;
    const newBranch = sync ? projectForm.newBranch.trim() : '';
    const worktreeName = sync ? projectForm.worktreeName.trim() : '';
    const baseBranch = sync ? projectForm.baseBranch : '';
    if (sync && newBranch.length === 0) throw localizedError(copy.newBranchRequired);
    if (sync && baseBranch.length === 0) throw localizedError(copy.selectBaseBranch);
    const dialogAgentId =
      projectForm.agentId.length > 0
        ? projectForm.agentId
        : agentId.length > 0
          ? agentId
          : agents[0]?.id ?? '';
    if (dialogAgentId.length === 0) throw localizedError(copy.selectAgent);
    const response = await client.createProjectSession({
      projectId: targetProject.id,
      baseBranch,
      newBranch,
      worktreeName,
      agentId: dialogAgentId,
      rememberAgent: projectForm.agentTouched === true,
      ...(projectForm.syncWorktreeTouched === true
        ? {
            syncWorktree: projectForm.syncWorktree,
            rememberSyncWorktree: true,
          }
        : {}),
    });
    const session = response.session;
    if (session === undefined) throw localizedError(copy.createSessionFailed);
    // Switch the agent before syncing the model so the model list does not
    // briefly apply the previous Agent's fallback group.
    if (session.agentId.length > 0) setAgentId(session.agentId);
    if (session.desiredModel !== undefined) {
      setModel({
        providerId: session.desiredModel.providerId,
        modelId: session.desiredModel.modelId,
      });
      setModelProviderId(session.desiredModel.providerId);
    }
    if (session.desiredEffort !== EffortLevel.UNSPECIFIED) {
      setEffort(session.desiredEffort);
    }
    if (session.desiredMode.length > 0) setMode(session.desiredMode);
    setSessions((previous) => upsertSession(previous, session));
    setSessionDialogMode(null);
    setSessionDialogError(null);
    setProjectForm((previous) => ({ ...previous, newBranch: '', worktreeName: '' }));
    setProjectId(targetProject.id);
    setSelected(session.id);
    setTab('chat');
    setNav('sessions');
    void loadProjects().catch((error: unknown) =>
      reportError(error instanceof Error ? error : 'load projects failed'),
    );
  };

  useEffect(() => {
    setSessionDialogMode(null);
    setSessionDialogError(null);
    setProjectMenu(null);
    setProjectDeleteTargetId(null);
    sessionBranchesSeq.current += 1;
    setSessionBranchesLoading(false);
  }, [nav, projectId]);

  return {
    sessionDialogMode,
    setSessionDialogMode,
    sessionBranches,
    sessionBranchesProjectId,
    sessionBranchesLoading,
    sessionDialogError,
    projectForm,
    openProjectSessionDialog,
    openNewChatDialog,
    changeSessionProject,
    changeSessionForm,
    createSessionFromDialog,
    cancelBranchRequests: () => {
      sessionBranchesSeq.current += 1;
    },
  };
}
