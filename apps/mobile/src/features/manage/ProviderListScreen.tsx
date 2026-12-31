import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatUsageSummary } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import type {
  MobileOfficialSubscription,
  MobileProvider,
  MobileProviderUsage,
} from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { useRelay } from '../../platform/use-relay.js';
import { sessionCacheProfileKey } from '../../platform/session-cache.js';
import {
  catalogCacheKeys,
  type CachedProviders,
  type DocumentCache,
} from '../../platform/catalog-cache.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import {
  AgentMark,
  EmptyState,
  LoadingState,
  ProviderMark,
  Tag,
} from '../../ui/kit.js';
import { agentLoginStatusLabel } from '../../ui/labels.js';
import { PullToRefreshScrollView } from '../../ui/pull-to-refresh.js';
import { useTheme } from '../../ui/theme.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { useAppBarSync } from '../shell/use-app-bar-sync.js';

export interface ProviderListScreenProps {
  relayOptions: Omit<MobileRelayOptions, 'onSessionEventsChanged' | 'onSessionsChanged' | 'onLiveEvent' | 'onConnected' | 'onDisconnected' | 'onReconnectAttempt' | 'onHeartbeatResult'> | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  /** 与会话缓存共享同一 SQLite 库的页面快照缓存。 */
  cache?: DocumentCache | null;
  onSelect(provider: MobileProvider): void;
  onChooseComputer(): void;
  onSyncingChange?(syncing: boolean): void;
}

interface ProvidersReply {
  providers?: MobileProvider[];
  officialSubscriptions?: MobileOfficialSubscription[];
}

interface UsagesReply {
  entries?: MobileProviderUsage[];
}

function usagesByKind(entries: readonly MobileProviderUsage[]): {
  providers: Record<string, MobileProviderUsage>;
  official: Record<string, MobileProviderUsage>;
} {
  const providers: Record<string, MobileProviderUsage> = {};
  const official: Record<string, MobileProviderUsage> = {};
  for (const entry of entries) {
    if (entry.ref.id.length === 0) continue;
    if (entry.ref.kind === 'official_subscription') {
      official[entry.ref.id] = entry;
    } else {
      providers[entry.ref.id] = entry;
    }
  }
  return { providers, official };
}

export function ProviderListScreen({
  relayOptions,
  createRelay,
  cache = null,
  onSelect,
  onChooseComputer,
  onSyncingChange,
}: ProviderListScreenProps): React.ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.manage;
  const { styles } = useTheme();
  const [providers, setProviders] = useState<MobileProvider[]>([]);
  const [officialSubscriptions, setOfficialSubscriptions] = useState<
    MobileOfficialSubscription[]
  >([]);
  const [usages, setUsages] = useState<Record<string, MobileProviderUsage>>({});
  const [officialUsages, setOfficialUsages] = useState<
    Record<string, MobileProviderUsage>
  >({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pageError = usePageLoadError(error);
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
    setUsages({});
    setOfficialUsages({});
  }, [profileKey]);

  useEffect(() => {
    if (relayOptions === null) {
      setLoading(false);
      return;
    }
    let active = true;
    void (async () => {
      if (cache !== null && profileKey !== null && !networkApplied.current) {
        try {
          const cached = await cache.loadDocument<CachedProviders>(
            profileKey,
            catalogCacheKeys.providers,
          );
          if (active && cached !== null && !networkApplied.current) {
            setProviders(cached.providers);
            setOfficialSubscriptions(cached.officialSubscriptions);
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
      // 余量是列表的辅助数据：失败不产生页面错误，也不阻塞供应商列表。
      const usageRequest = relay
        .request<UsagesReply>('list_usages', {})
        .catch(() => null);
      try {
        const result = await relay.request<ProvidersReply>('list_providers', {});
        if (!active || seq !== requestSeqRef.current) return;
        const nextProviders = result.providers ?? [];
        const nextOfficial = result.officialSubscriptions ?? [];
        networkApplied.current = true;
        setProviders(nextProviders);
        setOfficialSubscriptions(nextOfficial);
        setLoading(false);
        setError(null);
        if (cache !== null && profileKey !== null) {
          try {
            await cache.saveDocument(profileKey, catalogCacheKeys.providers, {
              providers: nextProviders,
              officialSubscriptions: nextOfficial,
            });
          } catch {
            // 缓存写入是 best effort。
          }
        }
        const usageResult = await usageRequest;
        if (active && seq === requestSeqRef.current && usageResult !== null) {
          const split = usagesByKind(usageResult.entries ?? []);
          setUsages(split.providers);
          setOfficialUsages(split.official);
        }
      } catch (caught) {
        if (active && seq === requestSeqRef.current) {
          setError(caught instanceof Error ? caught.message : copy.loadProvidersFailed);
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
    beginSync,
    cache,
    profileKey,
    relay.error,
    relay.ready,
    relay.request,
    relayOptions,
    reloadToken,
  ]);

  const refreshProviders = async (): Promise<void> => {
    if (refreshingRef.current) return;
    const requestedProfile = profileKey;
    const seq = ++requestSeqRef.current;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      const [providersSettled, usagesSettled] = await Promise.allSettled([
        relay.request<ProvidersReply>('list_providers', {}),
        relay.request<UsagesReply>('list_usages', { refresh: true }),
      ]);
      if (profileRef.current !== requestedProfile || seq !== requestSeqRef.current) return;
      if (providersSettled.status !== 'fulfilled') {
        throw providersSettled.reason;
      }
      const nextProviders = providersSettled.value.providers ?? [];
      const nextOfficial = providersSettled.value.officialSubscriptions ?? [];
      networkApplied.current = true;
      setProviders(nextProviders);
      setOfficialSubscriptions(nextOfficial);
      setLoading(false);
      setError(null);
      if (usagesSettled.status === 'fulfilled') {
        const split = usagesByKind(usagesSettled.value.entries ?? []);
        setUsages(split.providers);
        setOfficialUsages(split.official);
      }
      if (cache !== null && profileKey !== null) {
        try {
          await cache.saveDocument(profileKey, catalogCacheKeys.providers, {
            providers: nextProviders,
            officialSubscriptions: nextOfficial,
          });
        } catch {
          // 缓存写入是 best effort。
        }
      }
    } catch (caught) {
      if (profileRef.current !== requestedProfile || seq !== requestSeqRef.current) return;
      setError(caught instanceof Error ? caught.message : copy.loadProvidersFailed);
      setLoading(false);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  };

  if (relayOptions === null) {
    return (
      <View style={styles.screen} testID="provider-list-screen">
        <EmptyState
          title={copy.chooseComputerTitle}
          desc={copy.chooseComputerProvidersDesc}
        />
        <Pressable style={styles.button} onPress={onChooseComputer}>
          <Text style={styles.buttonText}>{copy.chooseComputer}</Text>
        </Pressable>
      </View>
    );
  }

  const bothEmpty =
    providers.length === 0 && officialSubscriptions.length === 0;

  return (
    <View style={styles.screen} testID="provider-list-screen">
      <PullToRefreshScrollView
        testID="providers-scroll"
        contentContainerStyle={styles.settingsWrap}
        refreshing={refreshing}
        onRefresh={() => void refreshProviders()}
        refreshTestID="providers-refresh"
      >
        {loading && <LoadingState testID="providers-loading" />}
        {!loading && pageError.error !== null && (
          <ErrorNotice
            error={pageError.error}
            testID="providers-error"
            onRetry={() => setReloadToken((value) => value + 1)}
          />
        )}
        {!loading && error === null && bothEmpty && (
          <EmptyState title={copy.providersEmpty} desc={copy.providersEmptyDesc} />
        )}
        {!loading && !bothEmpty && (
          <>
            {officialSubscriptions.length > 0 && (
              <View testID="provider-group-official">
                <View style={styles.groupLabel}>
                  <Text style={styles.groupLabelText}>{copy.officialGroup}</Text>
                </View>
                {officialSubscriptions.map((item) => {
                  const usage = officialUsages[item.agentId];
                  const usageSummary = formatUsageSummary(usage, language, copy.usage);
                  const summary =
                    usageSummary === null
                      ? null
                      : usage?.stale === true
                        ? `${usageSummary} · ${copy.usage.last}`
                        : usageSummary;
                  return (
                    <View
                      key={item.agentId}
                      testID={`official-subscription-${item.agentId}`}
                      style={styles.listItem}
                    >
                      <AgentMark agentId={item.agentId} size="lg" />
                      <View style={styles.liMain}>
                        <Text style={styles.liTitle} numberOfLines={1}>
                          {item.agentName}
                        </Text>
                        <View style={styles.liSub}>
                          <Text
                            style={styles.liSubText}
                            numberOfLines={1}
                            testID={
                              summary === null
                                ? undefined
                                : `official-usage-summary-${item.agentId}`
                            }
                          >
                            {summary ??
                              (item.planName.length > 0
                                ? item.planName
                                : agentLoginStatusLabel(item.loginStatus, m))}
                          </Text>
                        </View>
                      </View>
                      {item.loginStatus === 'unauthenticated' && (
                        <View style={styles.liStatus}>
                          <Tag>{copy.unauthenticated}</Tag>
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
            <View
              testID="provider-group-added"
              style={officialSubscriptions.length > 0 ? styles.listGroupSpaced : null}
            >
              <View style={styles.groupLabel}>
                <Text style={styles.groupLabelText}>{copy.addedGroup}</Text>
              </View>
              {providers.map((provider) => {
                const usageSummary = formatUsageSummary(
                  usages[provider.providerId],
                  language,
                  copy.usage,
                );
                return (
                  <Pressable
                    key={provider.providerId}
                    testID={`provider-row-${provider.providerId}`}
                    accessibilityRole="button"
                    style={styles.listItem}
                    onPress={() => onSelect(provider)}
                  >
                    <ProviderMark
                      providerId={provider.providerId}
                      presetId={provider.presetId}
                      name={provider.name}
                      size="lg"
                    />
                    <View style={styles.liMain}>
                      <Text style={styles.liTitle} numberOfLines={1}>
                        {provider.name}
                      </Text>
                      {usageSummary !== null && (
                        <View style={styles.liSub}>
                          <Text
                            style={styles.liSubText}
                            numberOfLines={1}
                            testID={`provider-usage-summary-${provider.providerId}`}
                          >
                            {usageSummary}
                          </Text>
                        </View>
                      )}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}
      </PullToRefreshScrollView>
    </View>
  );
}
