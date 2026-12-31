import { useCallback, useEffect, useRef, useState } from 'react';
import { fillTemplate, selectPlural } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import { Pressable, Text, View } from 'react-native';
import type { MobileProject } from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { useRelay } from '../../platform/use-relay.js';
import { sessionCacheProfileKey } from '../../platform/session-cache.js';
import {
  catalogCacheKeys,
  type CachedProjects,
  type DocumentCache,
} from '../../platform/catalog-cache.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { EmptyState, LoadingState, ProjectMark } from '../../ui/kit.js';
import { PullToRefreshScrollView } from '../../ui/pull-to-refresh.js';
import { useTheme } from '../../ui/theme.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { useAppBarSync } from '../shell/use-app-bar-sync.js';

export interface ProjectListScreenProps {
  relayOptions: Omit<MobileRelayOptions, 'onSessionEventsChanged' | 'onSessionsChanged' | 'onLiveEvent' | 'onConnected' | 'onDisconnected' | 'onReconnectAttempt' | 'onHeartbeatResult'> | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  /** 与会话缓存共享同一 SQLite 库的页面快照缓存。 */
  cache?: DocumentCache | null;
  onSelect(project: MobileProject): void;
  onChooseComputer(): void;
  onSyncingChange?(syncing: boolean): void;
  /** 外部添加项目后递增，触发列表重新加载。 */
  refreshToken?: number;
}

export function ProjectListScreen({
  relayOptions,
  createRelay,
  cache = null,
  onSelect,
  onChooseComputer,
  onSyncingChange,
  refreshToken = 0,
}: ProjectListScreenProps): React.ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.projects;
  const { styles } = useTheme();
  const [projects, setProjects] = useState<MobileProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pageError = usePageLoadError(error);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const relay = useRelay(relayOptions, createRelay);
  const { begin: beginSync } = useAppBarSync(onSyncingChange);
  const profileKey =
    relayOptions === null
      ? null
      : sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
  const networkApplied = useRef(false);
  const requestSeqRef = useRef(0);
  const refreshingRef = useRef(false);
  const profileRef = useRef(profileKey);
  profileRef.current = profileKey;

  useEffect(() => {
    networkApplied.current = false;
  }, [profileKey]);

  const requestProjects = useCallback(async (): Promise<MobileProject[]> => {
    const result = await relay.request<{ projects?: MobileProject[] }>(
      'list_projects',
      {},
    );
    return result.projects ?? [];
  }, [relay.request]);

  const applyProjects = useCallback(
    async (next: MobileProject[]): Promise<void> => {
      networkApplied.current = true;
      setProjects(next);
      setLoading(false);
      setError(null);
      if (cache !== null && profileKey !== null) {
        try {
          await cache.saveDocument(profileKey, catalogCacheKeys.projects, {
            projects: next,
          });
        } catch {
          // 缓存写入是 best effort。
        }
      }
    },
    [cache, profileKey],
  );

  const refreshProjects = async (): Promise<void> => {
    if (refreshingRef.current) return;
    const requestedProfile = profileKey;
    const seq = ++requestSeqRef.current;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      const next = await requestProjects();
      if (profileRef.current !== requestedProfile || seq !== requestSeqRef.current) return;
      await applyProjects(next);
    } catch (caught) {
      if (profileRef.current !== requestedProfile || seq !== requestSeqRef.current) return;
      setError(caught instanceof Error ? caught.message : copy.loadFailed);
      setLoading(false);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (relayOptions === null) {
      setLoading(false);
      return;
    }
    let active = true;
    void (async () => {
      if (cache !== null && profileKey !== null && !networkApplied.current) {
        try {
          const cached = await cache.loadDocument<CachedProjects>(
            profileKey,
            catalogCacheKeys.projects,
          );
          if (active && cached !== null && !networkApplied.current) {
            setProjects(cached.projects);
            setLoading(false);
          }
        } catch {
          // 缓存读取失败按未命中处理，网络仍会刷新。
        }
      }
      if (!active) return;
      if (relay.error !== null) {
        setError(relay.error);
        setLoading(false);
        return;
      }
      if (!relay.ready || refreshingRef.current) return;
      setError(null);
      const seq = ++requestSeqRef.current;
      const endSync = beginSync();
      try {
        const next = await requestProjects();
        if (!active || seq !== requestSeqRef.current) return;
        await applyProjects(next);
      } catch (caught) {
        if (active && seq === requestSeqRef.current) {
          setError(caught instanceof Error ? caught.message : copy.loadFailed);
          setLoading(false);
        }
      } finally {
        endSync();
      }
    })();
    return () => {
      active = false;
    };
  }, [
    applyProjects,
    beginSync,
    cache,
    profileKey,
    relay.error,
    relay.ready,
    relayOptions,
    reloadToken,
    refreshToken,
    requestProjects,
  ]);

  if (relayOptions === null) {
    return (
      <View style={styles.screen} testID="project-list-screen">
        <EmptyState
          title={copy.chooseComputerTitle}
          desc={copy.chooseComputerDesc}
        />
        <Pressable style={styles.button} onPress={onChooseComputer}>
          <Text style={styles.buttonText}>{copy.chooseComputer}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.screen} testID="project-list-screen">
      <PullToRefreshScrollView
        testID="projects-scroll"
        contentContainerStyle={styles.projectListWrap}
        refreshing={refreshing}
        onRefresh={() => void refreshProjects()}
        refreshTestID="projects-refresh"
      >
        {loading && <LoadingState testID="projects-loading" />}
        {!loading && pageError.error !== null && (
          <ErrorNotice
            error={pageError.error}
            testID="projects-error"
            onRetry={() => setReloadToken((value) => value + 1)}
          />
        )}
        {!loading && error === null && projects.length === 0 && (
          <EmptyState title={copy.emptyTitle} desc={copy.emptyDesc} />
        )}
        {projects.map((project) => (
          <Pressable
            key={project.id}
            testID={`project-row-${project.id}`}
            accessibilityRole="button"
            style={styles.listItem}
            onPress={() => onSelect(project)}
          >
            <ProjectMark id={project.id} name={project.name} />
            <View style={styles.liMain}>
              <Text style={styles.liTitle} numberOfLines={1}>
                {project.name}
              </Text>
              <View style={styles.liSub}>
                <Text style={styles.liSubText} numberOfLines={1}>
                  {project.isGit
                    ? fillTemplate(copy.branchSessionSummary, {
                        branch: project.currentBranch || copy.noBranch,
                        count: project.sessionCount,
                      })
                    : fillTemplate(
                        selectPlural(language, project.sessionCount, copy.sessionCount),
                        { n: project.sessionCount },
                      )}
                </Text>
              </View>
            </View>
            <Text style={styles.liCount}>{project.sessionCount}</Text>
          </Pressable>
        ))}
      </PullToRefreshScrollView>
    </View>
  );
}
