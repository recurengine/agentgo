import { Fragment, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import {
  mergeSessionGitInfo,
  type MobileAgent,
  type MobileBranch,
  type MobileProject,
  type MobileModelAvailability,
  type MobileProjectSessionPreferences,
  type MobileSession,
  type MobileWorktree,
} from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { useRelay } from '../../platform/use-relay.js';
import { virtualizationEnabled } from '../../platform/virtualization.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { useLanguage, useMessages, useRelativeTimeLabels } from '../../ui/i18n.js';
import { sessionCacheProfileKey } from '../../platform/session-cache.js';
import {
  catalogCacheKeys,
  type CachedProjectRefs,
  type CachedProjectSessions,
  type CachedProjectSummary,
  type DocumentCache,
} from '../../platform/catalog-cache.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import {
  EmptyState,
  LoadingState,
  SegmentedTabs,
  SettingRow,
  SettingsCard,
  Tag,
  groupSessionsByStatus,
  mobileSessionTitle,
  type SessionStatusGroup,
} from '../../ui/kit.js';
import { relativeTime } from '@agentgo/core/presentation';
import { isFileInboxProject } from '@agentgo/core/projects';
import { fillTemplate, selectPlural } from '@agentgo/i18n';
import { gitStatusLabel, sessionStatusGroupLabel } from '../../ui/labels.js';
import {
  SessionCard,
  SessionEmptyState,
  SessionGroupHeader,
} from '../../ui/session-card.js';
import { SessionActionsDialog } from '../../ui/session-actions-dialog.js';
import { SessionDeleteDialog } from '../../ui/session-delete-dialog.js';
import { SessionRenameDialog } from '../../ui/session-rename-dialog.js';
import { useTheme } from '../../ui/theme.js';
import { useAppBarSync } from '../shell/use-app-bar-sync.js';
import { ProjectSessionSettingsPanel } from './ProjectSessionSettingsSheet.js';
import {
  ProjectSessionDialog,
  type ProjectSessionFormValues,
} from './ProjectSessionDialog.js';

type RelayOptions = Omit<MobileRelayOptions, 'onSessionEventsChanged' | 'onSessionsChanged' | 'onLiveEvent' | 'onConnected' | 'onDisconnected' | 'onReconnectAttempt' | 'onHeartbeatResult'>;

export interface ProjectSessionAction {
  disabled: boolean;
  canImport: boolean;
  open(): void;
}

export interface ProjectDetailScreenProps {
  relayOptions: RelayOptions | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  projectId: string;
  /** 与会话缓存共享同一 SQLite 库的页面快照缓存。 */
  cache?: DocumentCache | null;
  onOpenSession(session: MobileSession, projectName?: string): void;
  onChooseComputer(): void;
  onSyncingChange?(syncing: boolean): void;
  /** 把页内发起会话入口注册给 App 外壳的共享 AppBar。 */
  onNewSessionActionChange?(action: ProjectSessionAction | null): void;
}

type ProjectTab = 'sessions' | 'refs' | 'settings';

type ProjectSessionRow =
  | { kind: 'group'; group: SessionStatusGroup; count: number; first: boolean }
  | { kind: 'session'; session: MobileSession; showDivider: boolean };

export function ProjectDetailScreen({
  relayOptions,
  createRelay,
  projectId,
  cache = null,
  onOpenSession,
  onChooseComputer,
  onSyncingChange,
  onNewSessionActionChange,
}: ProjectDetailScreenProps): React.ReactElement {
  const { styles } = useTheme();
  const m = useMessages();
  const language = useLanguage();
  const relativeLabels = useRelativeTimeLabels();
  const copy = m.mobile.projects;
  const countLabel = (
    forms: { one: string; other: string },
    count: number,
  ): string => fillTemplate(selectPlural(language, count, forms), { n: count });

  const [project, setProject] = useState<MobileProject | null>(null);
  const [branches, setBranches] = useState<MobileBranch[]>([]);
  const [worktrees, setWorktrees] = useState<MobileWorktree[]>([]);
  const [sessions, setSessions] = useState<MobileSession[]>([]);
  const [agents, setAgents] = useState<MobileAgent[]>([]);
  const [tab, setTab] = useState<ProjectTab>('sessions');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [projectLoading, setProjectLoading] = useState(true);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState<string | null>(null);
  const projectPageError = usePageLoadError(projectError);
  const pageError = usePageLoadError(detailError ?? projectError);
  const [actionTarget, setActionTarget] = useState<MobileSession | null>(null);
  const [renameTarget, setRenameTarget] = useState<MobileSession | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MobileSession | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const relay = useRelay(relayOptions, createRelay);
  const { begin: beginSync } = useAppBarSync(onSyncingChange);
  const profileKey =
    relayOptions === null
      ? null
      : sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
  const summaryApplied = useRef(false);
  const refsApplied = useRef(false);
  const sessionsApplied = useRef(false);
  const openNewSessionRef = useRef<() => void>(() => undefined);
  openNewSessionRef.current = () => setDialogOpen(true);
  const canCreateSession = project !== null;
  const canImport = project !== null && !isFileInboxProject(project);

  useEffect(() => {
    onNewSessionActionChange?.({
      disabled: !canCreateSession,
      canImport,
      open: () => openNewSessionRef.current(),
    });
  }, [canCreateSession, canImport, onNewSessionActionChange]);
  useEffect(
    () => () => onNewSessionActionChange?.(null),
    [onNewSessionActionChange],
  );

  useEffect(() => {
    setProject(null);
    setBranches([]);
    setWorktrees([]);
    setSessions([]);
    setProjectError(null);
    setDetailError(null);
    setProjectLoading(true);
    setDetailLoading(true);
    summaryApplied.current = false;
    refsApplied.current = false;
    sessionsApplied.current = false;
  }, [profileKey, projectId]);

  useEffect(() => {
    if (relayOptions === null) {
      setProjectLoading(false);
      return;
    }
    let active = true;
    void (async () => {
      if (cache !== null && profileKey !== null) {
        const [summary, refs, sessions] = await Promise.all([
          cache
            .loadDocument<CachedProjectSummary>(
              profileKey,
              catalogCacheKeys.projectSummary(projectId),
            )
            .catch(() => null),
          cache
            .loadDocument<CachedProjectRefs>(
              profileKey,
              catalogCacheKeys.projectRefs(projectId),
            )
            .catch(() => null),
          cache
            .loadDocument<CachedProjectSessions>(
              profileKey,
              catalogCacheKeys.projectSessions(projectId),
            )
            .catch(() => null),
        ]);
        if (!active) return;
        if (summary !== null && !summaryApplied.current) {
          setProject(summary.project);
          setProjectLoading(false);
        }
        if (refs !== null && !refsApplied.current) {
          setBranches(refs.branches);
          setWorktrees(refs.worktrees);
        }
        if (sessions !== null && !sessionsApplied.current) {
          setSessions(sessions.sessions);
        }
        const refsReady = refs !== null || refsApplied.current;
        const sessionsReady = sessions !== null || sessionsApplied.current;
        if (refsReady && sessionsReady) setDetailLoading(false);
      }
      if (!active) return;
      if (relay.error !== null) {
        setProjectError(relay.error);
        setDetailError(relay.error);
        setProjectLoading(false);
        setDetailLoading(false);
        return;
      }
      if (!relay.ready) return;
      setProjectError(null);
      setDetailError(null);

      const endSummary = beginSync();
      void (async () => {
        try {
          const [projectResult, agentResult] = await Promise.all([
            relay.request<{ project?: MobileProject }>('get_project', { projectId }),
            relay.request<{ agents?: MobileAgent[] }>('list_agents', {}),
          ]);
          if (!active) return;
          if (projectResult.project === undefined) throw new Error(copy.projectMissing);
          summaryApplied.current = true;
          setProject(projectResult.project);
          setAgents(agentResult.agents ?? []);
          setProjectError(null);
          setProjectLoading(false);
          if (cache !== null && profileKey !== null) {
            try {
              await cache.saveDocument(
                profileKey,
                catalogCacheKeys.projectSummary(projectId),
                { project: projectResult.project },
              );
            } catch {
              // 缓存写入是 best effort。
            }
          }
        } catch (caught) {
          if (active) {
            setProjectError(caught instanceof Error ? caught.message : copy.loadFailed);
            setProjectLoading(false);
          }
        } finally {
          endSummary();
        }
      })();

      const endDetail = beginSync();
      void (async () => {
        try {
          const [branchResult, worktreeResult, sessionResult] = await Promise.all([
            relay.request<{ branches?: MobileBranch[] }>('list_branches', { projectId }),
            relay.request<{ worktrees?: MobileWorktree[] }>('list_worktrees', {
              projectId,
            }),
            relay.request<{ sessions?: MobileSession[] }>('list_project_sessions', {
              projectId,
            }),
          ]);
          if (!active) return;
          const branches = branchResult.branches ?? [];
          const worktrees = worktreeResult.worktrees ?? [];
          const projectSessions = sessionResult.sessions ?? [];
          refsApplied.current = true;
          sessionsApplied.current = true;
          setBranches(branches);
          setWorktrees(worktrees);
          setSessions(projectSessions);
          setDetailError(null);
          setDetailLoading(false);
          if (cache !== null && profileKey !== null) {
            try {
              await Promise.all([
                cache.saveDocument(
                  profileKey,
                  catalogCacheKeys.projectRefs(projectId),
                  { branches, worktrees },
                ),
                cache.saveDocument(
                  profileKey,
                  catalogCacheKeys.projectSessions(projectId),
                  { sessions: projectSessions },
                ),
              ]);
            } catch {
              // 缓存写入是 best effort。
            }
          }
        } catch (caught) {
          if (active) {
            setDetailError(
              caught instanceof Error ? caught.message : copy.loadDetailFailed,
            );
            setDetailLoading(false);
          }
        } finally {
          endDetail();
        }
      })();
    })();
    return () => {
      active = false;
    };
  }, [
    beginSync,
    cache,
    profileKey,
    projectId,
    relay.error,
    relay.ready,
    relay.request,
    relayOptions,
    reloadToken,
  ]);

  useEffect(() => {
    if (project !== null && !project.isGit && tab === 'refs') setTab('sessions');
  }, [project, tab]);

  if (relayOptions === null) {
    return (
      <View style={styles.screen} testID="projects-screen">
        <Text style={styles.muted}>{copy.chooseComputerFirst}</Text>
        <Pressable
          testID="projects-choose-computer"
          style={styles.button}
          onPress={onChooseComputer}
        >
          <Text style={styles.buttonText}>{copy.chooseComputer}</Text>
        </Pressable>
      </View>
    );
  }

  const createSession = async (values: ProjectSessionFormValues): Promise<void> => {
    if (project === null) throw new Error(copy.projectMissing);
    const projectName = project.name;
    const result = await relay.request<{ session: MobileSession }>('create_project_session', {
      projectId: project.id,
      baseBranch: values.baseBranch,
      newBranch: values.newBranch,
      worktreeName: values.worktreeName,
      agentId: values.agentId,
      rememberAgent: values.rememberAgent,
      syncWorktree: values.syncWorktree,
      rememberSyncWorktree: values.rememberSyncWorktree,
    });
    setDialogOpen(false);
    onOpenSession(result.session, projectName);
  };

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

  const retryLoad = (): void => setReloadToken((value) => value + 1);

  if (project === null) {
    return (
      <View style={styles.screen} testID="projects-screen">
        {projectLoading ? (
          <LoadingState testID="project-detail-loading" />
        ) : projectPageError.error !== null ? (
          <ErrorNotice
            error={projectPageError.error}
            testID="projects-error"
            onRetry={retryLoad}
          />
        ) : projectError !== null ? (
          <Text style={styles.muted}>{copy.waitingReconnect}</Text>
        ) : (
          <EmptyState title={copy.goneTitle} desc={copy.goneDesc} />
        )}
      </View>
    );
  }

  const sessionGroups = groupSessionsByStatus(sessions).filter(
    (entry) => entry.sessions.length > 0,
  );
  const sessionRows: ProjectSessionRow[] = [];
  sessionGroups.forEach(({ group, sessions: groupSessions }, groupIndex) => {
    sessionRows.push({
      kind: 'group',
      group,
      count: groupSessions.length,
      first: groupIndex === 0,
    });
    groupSessions.forEach((session, index) => {
      sessionRows.push({
        kind: 'session',
        session,
        showDivider: index < groupSessions.length - 1,
      });
    });
  });

  const renderProjectSession = (
    session: MobileSession,
    showDivider: boolean,
  ): React.ReactElement => (
    <SessionCard
      testID={`project-session-${session.id}`}
      agentId={session.agentId}
      title={mobileSessionTitle(session, m)}
      branchLabel={session.gitBranch}
      gitStatus={session.gitStatus}
      time={relativeTime(session.lastUserMessageAt, relativeLabels)}
      statusAccessibilityLabel={gitStatusLabel(session.gitStatus, m)}
      showDivider={showDivider}
      onPress={() => onOpenSession(session, project?.name)}
      onLongPress={() => setActionTarget(session)}
    />
  );
  const renderGroupHeader = (
    group: SessionStatusGroup,
    count: number,
    first: boolean,
  ): React.ReactElement => (
    <View style={first ? undefined : styles.sessionGroupSpaced}>
      <SessionGroupHeader
        label={sessionStatusGroupLabel(group, m)}
        count={count}
        testID={`session-group-${group}`}
      />
    </View>
  );

  return (
    <View style={styles.screen} testID="projects-screen">
      <View style={styles.hero} testID="project-header">
        <View style={styles.heroTop}>
          <View style={styles.heroMain}>
            <Text style={styles.heroPath} numberOfLines={1} ellipsizeMode="middle">
              {project.path}
            </Text>
          </View>
        </View>
        <View style={styles.heroMeta}>
          {project.isGit ? (
            <Text style={styles.heroMetaText}>{project.currentBranch || copy.noBranch}</Text>
          ) : (
            <Text style={styles.heroMetaText}>
              {countLabel(copy.sessionCount, project.sessionCount)}
            </Text>
          )}
        </View>
      </View>
      <SegmentedTabs
        active={tab}
        onChange={(key) => setTab(key as ProjectTab)}
        items={[
          {
            key: 'sessions',
            label: copy.sessionsTab,
            ...(detailLoading ? {} : { count: sessions.length }),
            testID: 'project-tab-sessions',
          },
          ...(project.isGit
            ? [
                {
                  key: 'refs',
                  label: copy.refsTab,
                  ...(detailLoading
                    ? {}
                    : { count: branches.length + worktrees.length }),
                  testID: 'project-tab-refs',
                },
              ]
            : []),
          {
            key: 'settings',
            label: copy.config.open,
            testID: 'project-tab-settings',
          },
        ]}
      />
      {tab === 'sessions' && !detailLoading && virtualizationEnabled() ? (
        <FlashList
          data={sessionRows}
          keyExtractor={(row) =>
            row.kind === 'group' ? `group-${row.group}` : `session-${row.session.id}`
          }
          getItemType={(row) => row.kind}
          renderItem={({ item }) =>
            item.kind === 'group' ? (
              renderGroupHeader(item.group, item.count, item.first)
            ) : (
              <View style={item.showDivider ? styles.sessionRowGap : undefined}>
                {renderProjectSession(item.session, item.showDivider)}
              </View>
            )
          }
          contentContainerStyle={{ paddingBottom: 28 }}
          ListEmptyComponent={
            detailError === null && sessions.length === 0 ? (
              <SessionEmptyState
                title={copy.noSessions}
                desc={copy.createSessionHint}
              />
            ) : undefined
          }
          ListFooterComponent={
            pageError.error !== null ? (
              <ErrorNotice
                error={pageError.error}
                testID="projects-error"
                onRetry={retryLoad}
              />
            ) : undefined
          }
          testID="project-sessions-list"
        />
      ) : (
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={detailLoading ? styles.loadingScroll : { paddingBottom: 28 }}
      >
        {detailLoading ? (
          <LoadingState testID="project-detail-loading" />
        ) : (
          <View style={styles.projectDetailWrap}>
            {tab === 'sessions' && (
              <View>
                {sessionGroups.map(({ group, sessions: groupSessions }, groupIndex) => (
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
                      {groupSessions.map((session, index) => (
                        <Fragment key={session.id}>
                          {renderProjectSession(session, index < groupSessions.length - 1)}
                        </Fragment>
                      ))}
                    </View>
                  </View>
                ))}
                {detailError === null && sessions.length === 0 && (
                  <SessionEmptyState
                    title={copy.noSessions}
                    desc={copy.createSessionHint}
                  />
                )}
              </View>
            )}
            {tab === 'settings' && (
              <ProjectSessionSettingsPanel
                project={project}
                agents={agents}
                loadPreferences={(projectId) =>
                  relay.request<{ preferences: MobileProjectSessionPreferences }>(
                    'get_project_session_preferences',
                    { projectId, skipResolved: true },
                  ).then((result) => result.preferences)
                }
                loadModels={async (agentId) =>
                  ((await relay.request<{ models?: MobileModelAvailability[] }>('list_models', {
                    agentId,
                  })).models ?? [])
                }
                saveDefault={(projectId, field, value) => {
                  const selection =
                    value === null || value === undefined
                      ? {}
                      : field === 'agent'
                        ? { agentId: value }
                        : field === 'mode'
                          ? { mode: value }
                          : field === 'provider'
                            ? { providerId: value }
                            : field === 'effort'
                              ? { effort: value }
                              : field === 'syncWorktree'
                                ? { syncWorktree: value }
                                : { model: value };
                  return relay
                    .request('set_project_session_default', { projectId, field, value: selection })
                    .then(() => undefined);
                }}
              />
            )}
            {project.isGit && tab === 'refs' && (
              <View style={{ gap: 14 }}>
                <View>
                  <View style={styles.sectionHead}>
                    <View style={styles.sectionTitleRow}>
                      <Text style={styles.sectionTitle}>{copy.branches}</Text>
                      <Text style={styles.sectionCount}>{branches.length}</Text>
                    </View>
                  </View>
                  <SettingsCard>
                    {branches.map((branch, index) => (
                      <SettingRow
                        key={branch.name}
                        label={branch.name}
                        last={index === branches.length - 1}
                      >
                        {branch.current ? <Tag tone="accent">{copy.current}</Tag> : null}
                      </SettingRow>
                    ))}
                    {detailError === null && branches.length === 0 && (
                      <SettingRow label={copy.noBranches} last>
                        <></>
                      </SettingRow>
                    )}
                  </SettingsCard>
                </View>
                <View>
                  <View style={styles.sectionHead}>
                    <View style={styles.sectionTitleRow}>
                      <Text style={styles.sectionTitle}>{copy.worktrees}</Text>
                      <Text style={styles.sectionCount}>{worktrees.length}</Text>
                    </View>
                  </View>
                  <SettingsCard>
                    {worktrees.map((worktree, index) => (
                      <SettingRow
                        key={worktree.path}
                        label={worktree.branch}
                        desc={worktree.path}
                        last={index === worktrees.length - 1}
                      >
                        {worktree.current ? <Tag tone="accent">{copy.current}</Tag> : null}
                      </SettingRow>
                    ))}
                    {detailError === null && worktrees.length === 0 && (
                      <SettingRow label={copy.noWorktrees} last>
                        <></>
                      </SettingRow>
                    )}
                  </SettingsCard>
                </View>
              </View>
            )}
          </View>
        )}
        {pageError.error !== null && (
          <ErrorNotice
            error={pageError.error}
            testID="projects-error"
            onRetry={retryLoad}
          />
        )}
      </ScrollView>
      )}
      <ProjectSessionDialog
        visible={dialogOpen}
        project={project}
        branches={branches}
        agents={agents}
        loadPreferences={(projectId) =>
          relay.request<{ preferences: MobileProjectSessionPreferences }>(
            'get_project_session_preferences',
            { projectId },
          ).then((result) => result.preferences)
        }
        onClose={() => setDialogOpen(false)}
        onSubmit={createSession}
      />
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
