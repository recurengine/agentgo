import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { PullToRefreshFlashList } from '../../ui/pull-to-refresh-flash-list.js';
import {
  mergeSessionGitInfo,
  type MobileAgent,
  type MobileBranch,
  type MobileProject,
  type MobileProjectSessionPreferences,
  type MobileSession,
} from '@agentgo/core/mobile';
import type { SessionStatusGroup } from '@agentgo/core/presentation';
import { isFileInboxProject, sortProjectsForNewSession } from '@agentgo/core/projects';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { useRelay } from '../../platform/use-relay.js';
import { virtualizationEnabled } from '../../platform/virtualization.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { useMessages, useRelativeTimeLabels } from '../../ui/i18n.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { PullToRefreshScrollView } from '../../ui/pull-to-refresh.js';
import {
  sessionCacheProfileKey,
  type SessionCache,
} from '../../platform/session-cache.js';
import { listAllSessions, reconcileWorkspaceGit, syncCatalog } from '../../platform/session-sync.js';
import {
  groupSessionsByStatus,
  mobileSessionTitle,
} from '../../ui/kit.js';
import { relativeTime } from '@agentgo/core/presentation';
import { gitStatusLabel, sessionStatusGroupLabel } from '../../ui/labels.js';
import {
  SessionCard,
  SessionEmptyState,
  SessionGroupHeader,
  SessionListSkeleton,
} from '../../ui/session-card.js';
import { SessionActionsDialog } from '../../ui/session-actions-dialog.js';
import { SessionDeleteDialog } from '../../ui/session-delete-dialog.js';
import { SessionRenameDialog } from '../../ui/session-rename-dialog.js';
import { useTheme } from '../../ui/theme.js';
import { useAppBarSync } from '../shell/use-app-bar-sync.js';
import {
  ProjectSessionDialog,
  type ProjectSessionFormValues,
} from '../projects/ProjectSessionDialog.js';

type SessionsListRow =
  | { kind: 'group'; group: SessionStatusGroup; count: number; first: boolean }
  | {
      kind: 'session';
      session: MobileSession;
      projectName: string | undefined;
      showDivider: boolean;
    };

export interface NewSessionAction {
  disabled: boolean;
  open(): void;
}

interface AuxiliarySnapshot {
  projects: MobileProject[];
  agents: MobileAgent[];
}

/**
 * 会话列表的项目/Agent 辅助数据内存快照。手势返回会在下层重新挂载列表，
 * 没有快照时项目名要等另一路 list_projects 网络请求返回才出现，造成闪动。
 * 快照按 server + computer 隔离，只存最近一次成功加载的结果。
 */
const auxiliarySnapshots = new Map<string, AuxiliarySnapshot>();

function rememberAuxiliary(
  profileKey: string | null,
  auxiliary: AuxiliarySnapshot,
): void {
  if (profileKey === null) return;
  auxiliarySnapshots.set(profileKey, auxiliary);
}

export interface SessionsScreenProps {
  relayOptions:
    | Omit<
        MobileRelayOptions,
        | 'onSessionEventsChanged'
        | 'onSessionsChanged'
        | 'onLiveEvent'
        | 'onConnected'
        | 'onDisconnected'
        | 'onReconnectAttempt'
        | 'onHeartbeatResult'
      >
    | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  sessionCache?: SessionCache | null;
  onSelect(session: MobileSession, projectName?: string): void;
  /** 把页内新建会话入口注册给 App 外壳的共享 AppBar。 */
  onNewSessionActionChange?(action: NewSessionAction | null): void;
  /** 页面发起网络刷新时向 App 外壳的共享 AppBar 上报进行中状态。 */
  onSyncingChange?(syncing: boolean): void;
}

export function SessionsScreen({
  relayOptions,
  createRelay,
  sessionCache = null,
  onSelect,
  onNewSessionActionChange,
  onSyncingChange,
}: SessionsScreenProps): React.ReactElement {
  const { styles } = useTheme();
  const m = useMessages();
  const relativeLabels = useRelativeTimeLabels();
  const { begin: beginSync } = useAppBarSync(onSyncingChange);
  const profileKey =
    relayOptions === null
      ? null
      : sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
  const initialAuxiliary =
    profileKey === null ? undefined : auxiliarySnapshots.get(profileKey);

  const [sessions, setSessions] = useState<MobileSession[]>([]);
  const [projects, setProjects] = useState<MobileProject[]>(
    initialAuxiliary?.projects ?? [],
  );
  const [projectsLoadedFor, setProjectsLoadedFor] = useState<string | null>(null);
  const [agents, setAgents] = useState<MobileAgent[]>(
    initialAuxiliary?.agents ?? [],
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [branches, setBranches] = useState<MobileBranch[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [actionTarget, setActionTarget] = useState<MobileSession | null>(null);
  const [renameTarget, setRenameTarget] = useState<MobileSession | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MobileSession | null>(null);
  const branchesSeq = useRef(0);
  const relay = useRelay(relayOptions, createRelay);
  const pageError = usePageLoadError(error);
  const syncRunning = useRef(false);
  const syncDirty = useRef(false);
  const syncWaitersRef = useRef<Array<() => void>>([]);
  const listGenerationRef = useRef(0);
  const refreshingRef = useRef(false);
  const profileRef = useRef(profileKey);
  profileRef.current = profileKey;
  const syncSessionsRef = useRef<() => Promise<void>>(async () => {});
  const openNewSessionRef = useRef<() => void>(() => undefined);


  const resolveSyncWaiters = useCallback((): void => {
    if (syncRunning.current) return;
    const waiters = syncWaitersRef.current;
    syncWaitersRef.current = [];
    for (const resolve of waiters) resolve();
  }, []);
  const waitForSyncIdle = useCallback((): Promise<void> => {
    if (!syncRunning.current) return Promise.resolve();
    return new Promise<void>((resolve) => {
      syncWaitersRef.current.push(resolve);
    });
  }, []);

  const syncSessions = useCallback(async (): Promise<void> => {
    if (relayOptions === null || !relay.ready) return;
    const generation = listGenerationRef.current;
    if (sessionCache === null || profileKey === null) {
      try {
        const listed = await listAllSessions(relay);
        if (generation !== listGenerationRef.current) return;
        setSessions(listed);
        setLoading(false);
        setError(null);
      } catch (caught) {
        if (generation !== listGenerationRef.current) return;
        setError(caught instanceof Error ? caught.message : m.mobile.sessions.loadFailed);
        setLoading(false);
      }
      return;
    }
    if (syncRunning.current) {
      syncDirty.current = true;
      return;
    }
    syncRunning.current = true;
    try {
      const merged = await syncCatalog(relay, sessionCache, profileKey);
      const reconciled = await reconcileWorkspaceGit(
        relay,
        sessionCache,
        profileKey,
        merged,
      );
      if (generation !== listGenerationRef.current) return;
      setSessions(reconciled);
      setLoading(false);
      setError(null);
    } catch (caught) {
      if (generation !== listGenerationRef.current) return;
      setError(caught instanceof Error ? caught.message : m.mobile.sessions.loadFailed);
      setLoading(false);
    } finally {
      syncRunning.current = false;
      if (syncDirty.current) {
        syncDirty.current = false;
        void syncSessionsRef.current();
      }
      resolveSyncWaiters();
    }
  }, [
    m.mobile.sessions.loadFailed,
    profileKey,
    relay,
    relayOptions,
    resolveSyncWaiters,
    sessionCache,
  ]);
  syncSessionsRef.current = syncSessions;

  const requestAuxiliary = useCallback(async (): Promise<{
    projects: MobileProject[];
    agents: MobileAgent[];
  }> => {
    const [projectResult, agentResult] = await Promise.all([
      relay.request<{ projects?: MobileProject[] }>('list_projects', {}),
      relay
        .request<{ agents?: MobileAgent[] }>('list_agents', {})
        .catch((): { agents?: MobileAgent[] } => ({ agents: [] })),
    ]);
    return {
      projects: projectResult.projects ?? [],
      agents: agentResult.agents ?? [],
    };
  }, [relay.request]);

  const refreshSessions = async (): Promise<void> => {
    if (refreshingRef.current) return;
    const requestedProfile = profileKey;
    refreshingRef.current = true;
    setRefreshing(true);
    // Invalidate any in-flight incremental result so it cannot overwrite the
    // authoritative full snapshot taken below, and wait for it to settle.
    listGenerationRef.current += 1;
    try {
      if (relayOptions === null || !relay.ready) {
        relay.retry();
        if (relay.error !== null) setError(relay.error);
        return;
      }
      await waitForSyncIdle();
      if (profileRef.current !== requestedProfile) return;
      await syncSessionsRef.current();
      await waitForSyncIdle();
      if (profileRef.current !== requestedProfile) return;
      const cache = sessionCache;
      if (cache !== null && requestedProfile !== null && relay.ready) {
        try {
          const listed = await listAllSessions(relay);
          if (profileRef.current !== requestedProfile) return;
          setSessions(listed);
          setError(null);
          await cache.replaceSessionSnapshots(requestedProfile, listed);
        } catch (caught) {
          if (profileRef.current === requestedProfile) {
            setError(
              caught instanceof Error ? caught.message : m.mobile.sessions.loadFailed,
            );
          }
        }
      }
      try {
        const auxiliary = await requestAuxiliary();
        if (profileRef.current !== requestedProfile) return;
        setProjects(auxiliary.projects);
        setAgents(auxiliary.agents);
        rememberAuxiliary(requestedProfile, auxiliary);
      } catch {
        // 项目/Agent 列表是会话列表的辅助信息，刷新失败不覆盖缓存内容。
      }
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
      if (syncDirty.current) {
        syncDirty.current = false;
        if (relay.ready) void syncSessionsRef.current();
      }
    }
  };

  useEffect(() => {
    if (relayOptions === null) {
      setError(m.mobile.sessions.missingComputer);
      setLoading(false);
      return;
    }
    let active = true;
    let unregisterEventHandlers: (() => void) | undefined;
    void (async () => {
      let cached: MobileSession[] = [];
      if (sessionCache !== null && profileKey !== null) {
        try {
          cached = await sessionCache.loadSessions(profileKey);
        } catch {
          cached = [];
        }
      }
      if (!active) return;
      setSessions(cached);
      setLoading(cached.length === 0);
      if (relay.error !== null) {
        setError(relay.error);
        setLoading(false);
        return;
      }
      if (!relay.ready) return;
      unregisterEventHandlers = relay.registerEventHandlers({
        onSessionsChanged: () => {
          if (refreshingRef.current) {
            syncDirty.current = true;
            return;
          }
          void syncSessionsRef.current();
        },
      });
      const endSync = beginSync();
      try {
        await syncSessionsRef.current();
        if (!active) return;
        try {
          const auxiliary = await requestAuxiliary();
          if (!active) return;
          setProjects(auxiliary.projects);
          setAgents(auxiliary.agents);
          rememberAuxiliary(profileKey, auxiliary);
          setProjectsLoadedFor(profileKey);
        } catch {
          // 项目/Agent 列表是会话列表的辅助信息，不覆盖缓存内容。
        }
      } finally {
        endSync();
      }
    })();
    return () => {
      active = false;
      unregisterEventHandlers?.();
    };
  }, [
    beginSync,
    profileKey,
    relay.error,
    relay.ready,
    relay.request,
    relay.registerEventHandlers,
    relayOptions,
    requestAuxiliary,
    sessionCache,
  ]);

  useEffect(
    () => () => {
      branchesSeq.current += 1;
    },
    [],
  );

  const loadBranches = async (projectId: string, isGit: boolean): Promise<void> => {
    const seq = ++branchesSeq.current;
    setBranches([]);
    setBranchesLoading(isGit);
    setDialogError(null);
    if (!isGit) return;
    try {
      const result = await relay.request<{ branches?: MobileBranch[] }>('list_branches', {
        projectId,
      });
      if (seq !== branchesSeq.current) return;
      setBranches(result.branches ?? []);
    } catch (caught) {
      if (seq !== branchesSeq.current) return;
      setDialogError(caught instanceof Error ? caught.message : m.mobile.sessions.loadBranchesFailed);
    } finally {
      if (seq === branchesSeq.current) setBranchesLoading(false);
    }
  };

  const openNewSession = (): void => {
    const target = projects.find((project) => !isFileInboxProject(project)) ?? projects[0];
    if (target === undefined) return;
    setSelectedProjectId(target.id);
    setDialogOpen(true);
    void loadBranches(target.id, target.isGit);
  };
  openNewSessionRef.current = openNewSession;

  useEffect(() => {
    onNewSessionActionChange?.({
      disabled: projects.length === 0,
      open: () => openNewSessionRef.current(),
    });
  }, [onNewSessionActionChange, projects.length]);
  useEffect(
    () => () => onNewSessionActionChange?.(null),
    [onNewSessionActionChange],
  );

  const applySelectionTime = (projectId: string, selectedAt: number): void => {
    setProjects((previous) =>
      previous.map((project) =>
        project.id === projectId
          ? {
              ...project,
              lastSelectedAt: Math.max(project.lastSelectedAt ?? 0, selectedAt),
            }
          : project,
      ),
    );
  };

  const changeProject = (projectId: string): void => {
    const target = projects.find((project) => project.id === projectId);
    if (target === undefined || target.id === selectedProjectId) return;
    setSelectedProjectId(target.id);
    void loadBranches(target.id, target.isGit);
    if (isFileInboxProject(target)) return;
    let latest = Date.now();
    for (const project of projects) {
      if (project.lastSelectedAt !== undefined) {
        latest = Math.max(latest, project.lastSelectedAt + 1);
      }
    }
    applySelectionTime(target.id, latest);
    void relay
      .request<{ lastSelectedAt: number }>('record_project_selection', {
        projectId: target.id,
      })
      .then((result) => applySelectionTime(target.id, result.lastSelectedAt))
      .catch(() => undefined);
  };

  const closeDialog = (): void => {
    branchesSeq.current += 1;
    setBranchesLoading(false);
    setDialogError(null);
    setDialogOpen(false);
  };

  const createSession = async (values: ProjectSessionFormValues): Promise<void> => {
    const target = projects.find((project) => project.id === selectedProjectId);
    if (target === undefined) throw new Error(m.mobile.sessions.selectProject);
    const result = await relay.request<{ session: MobileSession }>('create_project_session', {
      projectId: target.id,
      baseBranch: values.baseBranch,
      newBranch: values.newBranch,
      worktreeName: values.worktreeName,
      agentId: values.agentId,
      rememberAgent: values.rememberAgent,
      syncWorktree: values.syncWorktree,
      rememberSyncWorktree: values.rememberSyncWorktree,
    });
    branchesSeq.current += 1;
    setBranchesLoading(false);
    setDialogOpen(false);
    setSessions((previous) => [
      ...previous.filter((session) => session.id !== result.session.id),
      result.session,
    ]);
    onSelect(result.session, target.name);
  };

  const groups = useMemo(
    () =>
      groupSessionsByStatus(sessions).filter((entry) => entry.sessions.length > 0),
    [sessions],
  );
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  // 首次处理文件会在另一台设备上创建项目。仅在收到陌生的项目 ID 时补拉，
  // 避免每次会话状态广播都刷新整个项目列表。
  const missingProjects = useMemo(() => {
    const missing = new Set<string>();
    for (const { projectId } of sessions) {
      if (projectId && !projectNames.has(projectId)) missing.add(projectId);
    }
    return [...missing].sort().join(',');
  }, [sessions, projectNames]);
  useEffect(() => {
    if (!missingProjects || !relay.ready || !profileKey || projectsLoadedFor !== profileKey) return;
    let active = true;
    void relay.request<{ projects?: MobileProject[] }>('list_projects', {})
      .then(({ projects: next }) => {
        if (!active || !next) return;
        setProjects(next);
        rememberAuxiliary(profileKey, { projects: next, agents });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [missingProjects, projectsLoadedFor, profileKey, relay.ready, relay.request, agents]);
  const rows = useMemo(() => {
    const result: SessionsListRow[] = [];
    groups.forEach(({ group, sessions: groupSessions }, groupIndex) => {
      result.push({
        kind: 'group',
        group,
        count: groupSessions.length,
        first: groupIndex === 0,
      });
      groupSessions.forEach((session, index) => {
        result.push({
          kind: 'session',
          session,
          projectName:
            session.projectId === undefined
              ? undefined
              : projectNames.get(session.projectId),
          showDivider: index < groupSessions.length - 1,
        });
      });
    });
    return result;
  }, [groups, projectNames]);
  const isEmpty = !loading && error === null && sessions.length === 0;
  const dialogProject =
    projects.find((project) => project.id === selectedProjectId) ?? null;

  const openRename = (): void => {
    if (actionTarget === null) return;
    setRenameTarget(actionTarget);
    setActionTarget(null);
  };

  const openDelete = (): void => {
    if (actionTarget === null) return;
    setDeleteTarget(actionTarget);
    setActionTarget(null);
  };

  const submitRename = async (title: string): Promise<void> => {
    if (renameTarget === null) return;
    const result = (await relay.request('set_session_title', {
      sessionId: renameTarget.id,
      title,
    })) as { session?: MobileSession };
    const updated = result.session;
    if (updated === undefined) throw new Error(m.mobile.sessions.noSessionReturned);
    setSessions((previous) =>
      previous.map((session) =>
        session.id === updated.id ? mergeSessionGitInfo(session, updated) : session,
      ),
    );
    setRenameTarget(null);
  };

  const submitDelete = async (): Promise<void> => {
    if (deleteTarget === null) return;
    await relay.request('delete_session', { sessionId: deleteTarget.id });
    setSessions((previous) =>
      previous.filter((session) => session.id !== deleteTarget.id),
    );
    setDeleteTarget(null);
  };

  const listHeader = (
    <>
      {loading && <SessionListSkeleton />}
      {pageError.error !== null && (
        <ErrorNotice
          error={pageError.error}
          testID="sessions-error"
          onRetry={() => {
            const endSync = beginSync();
            void syncSessions().finally(endSync);
          }}
          {...(relayOptions === null ? {} : { serverUrl: relayOptions.serverUrl })}
        />
      )}
    </>
  );
  const emptyContent = (
    <SessionEmptyState
      title={m.mobile.sessions.emptyTitle}
      desc={m.mobile.sessions.emptyDesc}
    />
  );
  const renderRow = ({ item }: { item: SessionsListRow }): React.ReactElement => {
    if (item.kind === 'group') {
      return (
        <View style={item.first ? undefined : styles.sessionGroupSpaced}>
          <SessionGroupHeader
            label={sessionStatusGroupLabel(item.group, m)}
            count={item.count}
            testID={`session-group-${item.group}`}
          />
        </View>
      );
    }
    return (
      <View style={item.showDivider ? styles.sessionRowGap : undefined}>
        <SessionCard
          testID={`session-row-${item.session.id}`}
          agentId={item.session.agentId}
          title={mobileSessionTitle(item.session, m)}
          metaLabel={item.projectName}
          branchLabel={item.session.gitBranch}
          gitStatus={item.session.gitStatus}
          time={relativeTime(item.session.lastUserMessageAt, relativeLabels)}
          statusAccessibilityLabel={gitStatusLabel(item.session.gitStatus, m)}
          showDivider={item.showDivider}
          onPress={() => onSelect(item.session, item.projectName)}
          onLongPress={() => setActionTarget(item.session)}
        />
      </View>
    );
  };

  return (
    <View style={styles.screen} testID="sessions-screen">
      {virtualizationEnabled() ? (
        <PullToRefreshFlashList
          data={rows}
          renderItem={renderRow}
          keyExtractor={(row) =>
            row.kind === 'group' ? `group-${row.group}` : `session-${row.session.id}`
          }
          getItemType={(row) => row.kind}
          contentContainerStyle={[
            styles.sessionsWrap,
            isEmpty ? styles.sessionsEmptyWrap : null,
          ]}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={isEmpty ? emptyContent : undefined}
          refreshing={refreshing}
          onRefresh={() => void refreshSessions()}
          refreshTestID="sessions-refresh"
          showsVerticalScrollIndicator={false}
          testID="sessions-list"
        />
      ) : (
        <PullToRefreshScrollView
          testID="sessions-scroll"
          contentContainerStyle={[
            styles.sessionsWrap,
            isEmpty ? styles.sessionsEmptyWrap : null,
          ]}
          refreshing={refreshing}
          onRefresh={() => void refreshSessions()}
          refreshTestID="sessions-refresh"
          showsVerticalScrollIndicator={false}
        >
          {listHeader}
          {isEmpty && emptyContent}
          {groups.map(({ group, sessions: groupSessions }, groupIndex) => (
            <View
              key={group}
              style={groupIndex > 0 ? styles.sessionGroupSpaced : null}
            >
              <SessionGroupHeader
                label={sessionStatusGroupLabel(group, m)}
                count={groupSessions.length}
                testID={`session-group-${group}`}
              />
              <View style={styles.sessionCardList}>
                {groupSessions.map((session, index) => {
                  const projectName =
                    session.projectId === undefined
                      ? undefined
                      : projectNames.get(session.projectId);
                  return (
                    <SessionCard
                      key={session.id}
                      testID={`session-row-${session.id}`}
                      agentId={session.agentId}
                      title={mobileSessionTitle(session, m)}
                      metaLabel={projectName}
                      branchLabel={session.gitBranch}
                      gitStatus={session.gitStatus}
                      time={relativeTime(session.lastUserMessageAt, relativeLabels)}
                      statusAccessibilityLabel={gitStatusLabel(session.gitStatus, m)}
                      showDivider={index < groupSessions.length - 1}
                      onPress={() => onSelect(session, projectName)}
                      onLongPress={() => setActionTarget(session)}
                    />
                  );
                })}
              </View>
            </View>
          ))}
        </PullToRefreshScrollView>
      )}
      {dialogProject !== null && (
        <ProjectSessionDialog
          visible={dialogOpen}
          project={dialogProject}
          projects={sortProjectsForNewSession(projects)}
          branches={branches}
          branchesLoading={branchesLoading}
          agents={agents}
          loadPreferences={(projectId) =>
            relay.request<{ preferences: MobileProjectSessionPreferences }>(
              'get_project_session_preferences',
              { projectId },
            ).then((result) => result.preferences)
          }
          loadError={dialogError}
          onProjectChange={changeProject}
          onClose={closeDialog}
          onSubmit={createSession}
        />
      )}
      <SessionActionsDialog
        visible={actionTarget !== null}
        session={actionTarget}
        onClose={() => setActionTarget(null)}
        onRename={openRename}
        onDelete={openDelete}
      />
      <SessionRenameDialog
        visible={renameTarget !== null}
        session={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSubmit={submitRename}
      />
      <SessionDeleteDialog
        visible={deleteTarget !== null}
        session={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={submitDelete}
      />
    </View>
  );
}
