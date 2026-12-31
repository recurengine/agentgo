import { useEffect, useMemo, useRef, useState, type Dispatch, type MouseEvent, type SetStateAction } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { isFileInboxProject } from '@agentgo/core/projects';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { localizedError } from '../lib/errors.js';
import type { BranchInfo, WorktreeInfo } from '@agentgo/proto/daemon';
import type { Project, Session } from '@agentgo/client/daemon';
import type {
  ProjectDeleteOptions,
  ProjectMenuState,
  ProjectTab,
} from '../projects/types.js';
import type { NavKey } from '../shell/nav.js';
import { reconcileSessions } from '../lib/session-list.js';
import { listAllSessions } from '../lib/list-all-sessions.js';

export interface UseProjectsOptions {
  client: DaemonClient | null;
  nav: NavKey;
  sessions: Session[];
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setSelected: Dispatch<SetStateAction<string | null>>;
  reportError: (error: unknown) => void;
  pushToast: (message: string) => void;
}

export interface ProjectDeleteCleanup {
  closeSessionDialog: () => void;
  cancelBranchRequests: () => void;
}

export interface ProjectsController {
  projects: Project[];
  projectId: string | null;
  setProjectId: Dispatch<SetStateAction<string | null>>;
  projectBranches: BranchInfo[];
  projectBranchesProjectId: string | null;
  projectWorktrees: WorktreeInfo[];
  projectSessions: Session[];
  setProjectSessions: Dispatch<SetStateAction<Session[]>>;
  projectTab: ProjectTab;
  setProjectTab: Dispatch<SetStateAction<ProjectTab>>;
  projectMenu: ProjectMenuState | null;
  setProjectMenu: Dispatch<SetStateAction<ProjectMenuState | null>>;
  projectDeleteTargetId: string | null;
  setProjectDeleteTargetId: Dispatch<SetStateAction<string | null>>;
  loadProjects: () => Promise<void>;
  recordProjectSelection: (projectId: string) => void;
  loadProjectDetail: (id: string) => Promise<void>;
  addProject: () => Promise<void>;
  openProjectMenu: (
    projectId: string,
    event: MouseEvent<HTMLButtonElement>,
  ) => void;
  deleteProject: (
    options: ProjectDeleteOptions,
    cleanup: ProjectDeleteCleanup,
  ) => Promise<void>;
}

function defaultProjectId(projects: Project[]): string | null {
  return projects.find((project) => !isFileInboxProject(project))?.id ?? projects[0]?.id ?? null;
}

/**
 * Owns the project list/detail panes, project action menu and deletion flow.
 * The session-dialog cleanup is supplied at the call site because the dialog
 * hook depends on this hook's loaders.
 */
export function useProjects({
  client,
  nav,
  sessions,
  setSessions,
  setSelected,
  reportError,
  pushToast,
}: UseProjectsOptions): ProjectsController {
  const copy = useMessages().desktop.errors;
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectBranches, setProjectBranches] = useState<BranchInfo[]>([]);
  const [projectBranchesProjectId, setProjectBranchesProjectId] = useState<string | null>(null);
  const [projectWorktrees, setProjectWorktrees] = useState<WorktreeInfo[]>([]);
  const [projectSessions, setProjectSessions] = useState<Session[]>([]);
  const [projectTab, setProjectTab] = useState<ProjectTab>('sessions');
  // 手机分享可能首次创建项目。只有项目归属或当前项目的会话集合变化时
  // 才重新读取列表和详情，避免每次状态更新都查询 Git 信息。
  const projectSessionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { projectId } of sessions) {
      if (projectId) counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
    }
    return JSON.stringify([...counts].sort());
  }, [sessions]);
  const visibleSessionIds = useMemo(() => {
    if (nav !== 'projects' || projectId === null) return '';
    return sessions
      .filter((session) => session.projectId === projectId)
      .map((session) => session.id)
      .sort()
      .join(',');
  }, [nav, projectId, sessions]);

  // 同步已有会话的 Git 状态，保持项目页与侧边栏的圆点一致。
  useEffect(() => {
    if (sessions.length === 0) return;
    setProjectSessions((previous) => {
      if (previous.length === 0) return previous;
      const byId = new Map(sessions.map((session) => [session.id, session]));
      const next = previous.map((session) => byId.get(session.id) ?? session);
      return reconcileSessions(previous, next);
    });
  }, [sessions]);
  const projectListSeq = useRef(0);
  const projectDetailSeq = useRef(0);
  const [projectMenu, setProjectMenu] = useState<ProjectMenuState | null>(null);
  const [projectDeleteTargetId, setProjectDeleteTargetId] = useState<string | null>(null);

  const loadProjects = async (): Promise<void> => {
    if (client === null) return;
    const seq = ++projectListSeq.current;
    const response = await client.listProjects({});
    if (seq !== projectListSeq.current) return;
    setProjects(response.projects);
    setProjectId((current) =>
      current !== null && response.projects.some((project) => project.id === current)
        ? current
        : defaultProjectId(response.projects),
    );
  };

  const applySelectionTime = (id: string, selectedAt: bigint): void => {
    setProjects((previous) =>
      previous.map((project) =>
        project.id === id
          ? {
              ...project,
              lastSelectedAt: (project.lastSelectedAt ?? 0n) >= selectedAt
                ? project.lastSelectedAt
                : selectedAt,
            }
          : project,
      ),
    );
  };

  const recordProjectSelection = (id: string): void => {
    let latest = BigInt(Date.now());
    for (const project of projects) {
      if (project.lastSelectedAt !== undefined) {
        latest = latest > project.lastSelectedAt ? latest : project.lastSelectedAt + 1n;
      }
    }
    applySelectionTime(id, latest);
    if (client === null) return;
    void client
      .recordProjectSelection({ projectId: id })
      .then((reply) => applySelectionTime(id, reply.lastSelectedAt))
      .catch(() => undefined);
  };

  const loadProjectDetail = async (id: string): Promise<void> => {
    if (client === null) return;
    const seq = ++projectDetailSeq.current;
    try {
      const [project, sessions] = await Promise.all([
        client.getProject({ projectId: id }),
        client.listProjectSessions({ projectId: id }),
      ]);
      if (seq !== projectDetailSeq.current) return;
      const isGit =
        project.project?.available !== false && project.project?.isGit === true;
      let branches: BranchInfo[] = [];
      let worktrees: WorktreeInfo[] = [];
      if (isGit) {
        const [branchReply, worktreeReply] = await Promise.all([
          client.listBranches({ projectId: id }),
          client.listWorktrees({ projectId: id }),
        ]);
        if (seq !== projectDetailSeq.current) return;
        branches = branchReply.branches;
        worktrees = worktreeReply.worktrees;
      }
      setProjectBranches(branches);
      setProjectBranchesProjectId(id);
      setProjectWorktrees(worktrees);
      setProjectSessions(sessions.sessions);
    } catch (error) {
      if (seq !== projectDetailSeq.current) return;
      throw error;
    }
  };

  const addProject = async (): Promise<void> => {
    if (client === null) return;
    try {
      const selectedPath = await window.agentgo.pickDirectory();
      if (selectedPath === null || selectedPath.length === 0) return;
      const response = await client.addProject({ path: selectedPath });
      if (response.project !== undefined) {
        await loadProjects();
        setProjectId(response.project.id);
        await loadProjectDetail(response.project.id);
      }
    } catch (error) {
      reportError(error instanceof Error ? error : 'add project failed');
    }
  };

  const openProjectMenu = (
    targetProjectId: string,
    event: MouseEvent<HTMLButtonElement>,
  ): void => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setProjectMenu((current) =>
      current?.projectId === targetProjectId
        ? null
        : {
            projectId: targetProjectId,
            top: Math.min(rect.bottom + 4, Math.max(8, window.innerHeight - 52)),
            left: Math.min(rect.left, Math.max(8, window.innerWidth - 168)),
          },
    );
  };

  const deleteProject = async (
    options: ProjectDeleteOptions,
    cleanup: ProjectDeleteCleanup,
  ): Promise<void> => {
    if (client === null || projectDeleteTargetId === null) throw localizedError(copy.daemonDisconnected);
    const targetId = projectDeleteTargetId;
    const target = projects.find((project) => project.id === targetId);
    if (target === undefined) throw localizedError(copy.projectMissing);
    const response = await client.deleteProject({
      projectId: targetId,
      deleteDirectory: options.deleteDirectory,
      deleteResources: options.deleteResources,
    });
    const projectSessionIds = new Set(
      sessions.filter((session) => session.projectId === targetId).map((session) => session.id),
    );
    setProjectDeleteTargetId(null);
    setProjectMenu(null);
    cleanup.closeSessionDialog();
    projectDetailSeq.current += 1;
    cleanup.cancelBranchRequests();
    setProjects((previous) => previous.filter((project) => project.id !== targetId));
    if (options.deleteResources) {
      setSessions((previous) =>
        previous.filter((session) => !projectSessionIds.has(session.id)),
      );
      setSelected((current) =>
        current !== null && projectSessionIds.has(current) ? null : current,
      );
    } else {
      setSessions((previous) =>
        previous.map((session) =>
          session.projectId === targetId ? { ...session, projectId: '' } : session,
        ),
      );
    }
    setProjectBranches([]);
    setProjectBranchesProjectId(null);
    setProjectWorktrees([]);
    setProjectSessions([]);
    if (projectId === targetId) {
      setProjectId(defaultProjectId(projects.filter((project) => project.id !== targetId)));
    }
    try {
      await loadProjects();
      const listed = await listAllSessions(client);
      setSessions((previous) => reconcileSessions(previous, listed));
      setSelected((current) =>
        current !== null && listed.some((session) => session.id === current)
          ? current
          : null,
      );
    } catch (error) {
      reportError(error instanceof Error ? error : 'load projects failed');
    }
    pushToast(
      fillTemplate(
        response.warnings.length > 0
          ? copy.projectRemovedWarnings
          : copy.projectRemoved,
        { name: target.name, count: response.warnings.length },
      ),
    );
  };

  useEffect(() => {
    if (client === null) return;
    if (nav === 'projects' || nav === 'sessions') {
      void loadProjects().catch((error: unknown) =>
        reportError(error instanceof Error ? error : 'load projects failed'),
      );
    }
  }, [nav, client, projectSessionCounts]);

  useEffect(() => {
    if (client === null || nav !== 'projects' || projectId === null) return;
    void loadProjectDetail(projectId).catch((error: unknown) =>
      reportError(error instanceof Error ? error : 'load project failed'),
    );
  }, [client, nav, projectId, visibleSessionIds]);

  useEffect(() => {
    if (projectMenu === null) return;
    const closeOnPointer = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest('[data-testid="project-action-menu"]') === null &&
        target?.closest('[data-testid^="project-more-actions-"]') === null
      ) {
        setProjectMenu(null);
      }
    };
    const closeOnKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setProjectMenu(null);
    };
    const closeOnViewport = (): void => setProjectMenu(null);
    window.addEventListener('pointerdown', closeOnPointer);
    window.addEventListener('keydown', closeOnKey);
    window.addEventListener('scroll', closeOnViewport, true);
    window.addEventListener('resize', closeOnViewport);
    return () => {
      window.removeEventListener('pointerdown', closeOnPointer);
      window.removeEventListener('keydown', closeOnKey);
      window.removeEventListener('scroll', closeOnViewport, true);
      window.removeEventListener('resize', closeOnViewport);
    };
  }, [projectMenu]);

  useEffect(() => {
    if (
      projectDeleteTargetId !== null &&
      !projects.some((project) => project.id === projectDeleteTargetId)
    ) {
      setProjectDeleteTargetId(null);
    }
  }, [projects, projectDeleteTargetId]);

  useEffect(() => {
    const project = projectId === null ? undefined : projects.find((item) => item.id === projectId);
    if (project !== undefined && project.isGit !== true && projectTab === 'refs') {
      setProjectTab('sessions');
    }
  }, [projectId, projects, projectTab]);

  return {
    projects,
    projectId,
    setProjectId,
    projectBranches,
    projectBranchesProjectId,
    projectWorktrees,
    projectSessions,
    setProjectSessions,
    projectTab,
    setProjectTab,
    projectMenu,
    setProjectMenu,
    projectDeleteTargetId,
    setProjectDeleteTargetId,
    loadProjects,
    recordProjectSelection,
    loadProjectDetail,
    addProject,
    openProjectMenu,
    deleteProject,
  };
}
