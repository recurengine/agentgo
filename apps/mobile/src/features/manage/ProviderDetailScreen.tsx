import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { fillTemplate } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import type {
  MobileAgent,
  MobileModelAvailability,
  MobileProvider,
  MobileProviderUsage,
} from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { describeError, errorLabels } from '../../platform/errors.js';
import { sessionCacheProfileKey } from '../../platform/session-cache.js';
import {
  catalogCacheKeys,
  type CachedProviderModels,
  type CachedProviderSummary,
  type DocumentCache,
} from '../../platform/catalog-cache.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import {
  EmptyState,
  LoadingState,
  ProviderMark,
  SettingsCard,
  Tag,
} from '../../ui/kit.js';
import { useTheme } from '../../ui/theme.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { ProviderUsageSection } from './ProviderUsageSection.js';
import { useRelay, type RelayOptions } from '../../platform/use-relay.js';
import { useAppBarSync } from '../shell/use-app-bar-sync.js';

export interface ProviderDetailScreenProps {
  relayOptions: RelayOptions | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  providerId: string;
  /** 与会话缓存共享同一 SQLite 库的页面快照缓存。 */
  cache?: DocumentCache | null;
  onChooseComputer(): void;
  onSyncingChange?(syncing: boolean): void;
}

function preferredAgent(agents: MobileAgent[]): MobileAgent | undefined {
  return (
    agents.find((agent) => agent.installed && agent.isDefault) ??
    agents.find((agent) => agent.installed) ??
    agents[0]
  );
}

export function ProviderDetailScreen({
  relayOptions,
  createRelay,
  providerId,
  cache = null,
  onChooseComputer,
  onSyncingChange,
}: ProviderDetailScreenProps): React.ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.manage;
  const { styles, colors } = useTheme();

  const { ready, error, request } = useRelay(relayOptions, createRelay);
  const { begin: beginSync } = useAppBarSync(onSyncingChange);
  const [provider, setProvider] = useState<MobileProvider | null>(null);
  const [models, setModels] = useState<MobileModelAvailability[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const pageError = usePageLoadError(loadError ?? error);
  const [usage, setUsage] = useState<MobileProviderUsage | undefined>(undefined);
  const [usageLoading, setUsageLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);
  const usageSequence = useRef(0);
  const profileKey =
    relayOptions === null
      ? null
      : sessionCacheProfileKey(relayOptions.serverUrl, relayOptions.computerId);
  const summaryApplied = useRef(false);
  const modelsApplied = useRef(false);

  useEffect(() => {
    setProvider(null);
    setModels([]);
    setLoaded(false);
    setLoadError(null);
    summaryApplied.current = false;
    modelsApplied.current = false;
    setUsage(undefined);
    setUsageLoading(true);
    usageSequence.current += 1;
  }, [profileKey, providerId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (cache !== null && profileKey !== null) {
        const [summary, cachedModels] = await Promise.all([
          cache
            .loadDocument<CachedProviderSummary>(
              profileKey,
              catalogCacheKeys.providerSummary(providerId),
            )
            .catch(() => null),
          cache
            .loadDocument<CachedProviderModels>(
              profileKey,
              catalogCacheKeys.providerModels(providerId),
            )
            .catch(() => null),
        ]);
        if (!active) return;
        if (summary !== null && !summaryApplied.current) {
          setProvider(summary.provider);
          setLoaded(true);
        }
        if (cachedModels !== null && !modelsApplied.current) {
          setModels(cachedModels.models);
          setLoaded(true);
        }
      }
      if (!active || !ready) return;

      const endSync = beginSync();
      try {
        const [providerResult, agentResult] = await Promise.allSettled([
          request<{ providers?: MobileProvider[] }>('list_providers'),
          request<{ agents?: MobileAgent[] }>('list_agents'),
        ]);
        if (!active) return;
        if (providerResult.status !== 'fulfilled') {
          setLoadError(
            providerResult.reason instanceof Error
              ? providerResult.reason.message
              : copy.loadProvidersFailed,
          );
          setLoaded(true);
          return;
        }
        const found =
          (providerResult.value.providers ?? []).find(
            (item) => item.providerId === providerId,
          ) ?? null;
        summaryApplied.current = true;
        setProvider(found);
        if (cache !== null && profileKey !== null && found !== null) {
          try {
            await cache.saveDocument(
              profileKey,
              catalogCacheKeys.providerSummary(providerId),
              { provider: found },
            );
          } catch {
            // 缓存写入是 best effort。
          }
        }
        if (agentResult.status !== 'fulfilled') {
          setLoadError(
            agentResult.reason instanceof Error
              ? agentResult.reason.message
              : copy.loadAgentFailed,
          );
          setLoaded(true);
          return;
        }
        const agent = preferredAgent(agentResult.value.agents ?? []);
        if (agent === undefined) {
          setLoaded(true);
          return;
        }
        try {
          const modelResult = await request<{ models?: MobileModelAvailability[] }>(
            'list_models',
            { agentId: agent.id },
          );
          if (!active) return;
          const nextModels = (modelResult.models ?? []).filter(
            (availability) => availability.model?.providerId === providerId,
          );
          modelsApplied.current = true;
          setModels(nextModels);
          if (cache !== null && profileKey !== null) {
            try {
              await cache.saveDocument(
                profileKey,
                catalogCacheKeys.providerModels(providerId),
                { models: nextModels },
              );
            } catch {
              // 缓存写入是 best effort。
            }
          }
        } catch (caught) {
          if (active) {
            setLoadError(caught instanceof Error ? caught.message : copy.loadModelsFailed);
          }
        } finally {
          if (active) setLoaded(true);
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
    providerId,
    ready,
    reloadToken,
    request,
  ]);

  // 余量是详情的辅助数据：独立请求，不阻塞供应商、Agent 与模型加载。
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const seq = usageSequence.current + 1;
    usageSequence.current = seq;
    setUsageLoading(true);
    const endSync = beginSync();
    void (async () => {
      try {
        const result = await request<{ usage?: MobileProviderUsage }>(
          'get_provider_usage',
          { providerId },
        );
        if (active && seq === usageSequence.current) {
          setUsage(result.usage);
        }
      } catch {
        // 余量失败不影响详情，保留已有结果。
      } finally {
        endSync();
        if (active && seq === usageSequence.current) setUsageLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [beginSync, profileKey, providerId, ready, reloadToken, request]);

  const refreshUsage = async (): Promise<void> => {
    const seq = usageSequence.current + 1;
    usageSequence.current = seq;
    setUsageLoading(true);
    const endSync = beginSync();
    try {
      const result = await request<{ usage?: MobileProviderUsage }>(
        'get_provider_usage',
        { providerId, refresh: true },
      );
      if (seq === usageSequence.current) setUsage(result.usage);
    } catch {
      // 手动刷新失败保留旧值，由 stale/旧结果继续展示。
    } finally {
      endSync();
      if (seq === usageSequence.current) setUsageLoading(false);
    }
  };

  if (relayOptions === null) {
    return (
      <View style={styles.screen} testID="provider-detail-screen">
        <EmptyState
          title={copy.chooseComputerTitle}
          desc={copy.chooseComputerDetailDesc}
        />
        <Pressable style={styles.button} onPress={onChooseComputer}>
          <Text style={styles.buttonText}>{copy.chooseComputer}</Text>
        </Pressable>
      </View>
    );
  }

  const shownError = loadError ?? error;
  const shownInfo =
    shownError === null ? null : describeError(shownError, {}, errorLabels(m, language));
  if (!loaded && provider === null) {
    return (
      <View style={styles.screen} testID="provider-detail-screen">
        <LoadingState testID="provider-detail-loading" />
      </View>
    );
  }

  if (provider === null) {
    return (
      <View style={styles.screen} testID="provider-detail-screen">
        <EmptyState
          title={shownInfo === null ? copy.providerMissing : copy.loadFailed}
          desc={shownInfo?.title ?? copy.providerGone}
        />
      </View>
    );
  }

  return (
    <View style={styles.screen} testID="provider-detail-screen">
      <ScrollView contentContainerStyle={styles.settingsWrap}>
        <View style={styles.providerSummary} testID={`provider-detail-${provider.providerId}`}>
          <ProviderMark
            providerId={provider.providerId}
            presetId={provider.presetId}
            name={provider.name}
            size="md"
          />
          <Text style={styles.providerSummaryText}>
            {fillTemplate(copy.modelEndpointSummary, {
                          models: provider.models.length,
                          endpoints: provider.endpoints.length,
                        })}
          </Text>
          <Tag tone="ok">{copy.connected}</Tag>
        </View>

        {usage?.state !== 'unsupported' && (
          <View style={styles.settingsBlock} testID="provider-usage-block">
            <View style={styles.settingsSectionRow}>
              <Text style={[styles.settingsSectionLabel, styles.settingsSectionRowLabel]}>
                {copy.usage.sectionTitle}
              </Text>
              <Pressable
                accessibilityRole="button"
                testID="provider-usage-refresh"
                style={styles.settingsSectionAction}
                onPress={() => void refreshUsage()}
              >
                <Text style={styles.settingsSectionActionText}>{m.common.refresh}</Text>
              </Pressable>
            </View>
            <ProviderUsageSection usage={usage} loading={usageLoading} />
          </View>
        )}

        <View style={styles.settingsBlock}>
          <Text style={styles.settingsSectionLabel}>{copy.endpoints}</Text>
          <SettingsCard>
            {provider.endpoints.map((endpoint) => (
              <View key={endpoint.protocol} style={styles.settingRow}>
                <View style={styles.settingMain}>
                  <Text style={styles.settingLabel}>{endpoint.protocol}</Text>
                  <Text style={styles.settingDesc}>{endpoint.baseUrl}</Text>
                </View>
              </View>
            ))}
            {provider.endpoints.length === 0 && (
              <View style={styles.settingRow}>
                <Text style={styles.muted}>{copy.noEndpoints}</Text>
              </View>
            )}
          </SettingsCard>
        </View>

        <View style={styles.settingsBlock}>
          <Text style={styles.settingsSectionLabel}>{copy.models}</Text>
          <SettingsCard>
            {provider.models.map((modelId) => (
              <View key={modelId} style={styles.settingRow}>
                <Text style={styles.settingLabel}>{modelId}</Text>
              </View>
            ))}
            {provider.models.length === 0 && (
              <View style={styles.settingRow}>
                <Text style={styles.muted}>{copy.noModels}</Text>
              </View>
            )}
          </SettingsCard>
        </View>

        <View style={styles.settingsBlock}>
          <Text style={styles.settingsSectionLabel}>{copy.availability}</Text>
          <SettingsCard>
            {models.map((availability) => (
              <View
                key={`${availability.model.providerId}/${availability.model.modelId}`}
                style={styles.settingRow}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
                  <View
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 8,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: colors.surface2,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <Text style={{ color: colors.muted, fontSize: 12 }}>◈</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.settingLabel}>{availability.model.modelId}</Text>
                    <Text style={styles.settingDesc}>
                      {availability.route} · {availability.state}
                    </Text>
                  </View>
                </View>
              </View>
            ))}
            {models.length === 0 && shownError === null && (
              <View style={styles.settingRow}>
                <Text style={styles.muted}>{copy.noAvailability}</Text>
              </View>
            )}
          </SettingsCard>
        </View>
        {pageError.error !== null && (
          <ErrorNotice
            error={pageError.error}
            testID="provider-detail-error"
            {...(loadError === null
              ? {}
              : { onRetry: () => setReloadToken((value) => value + 1) })}
          />
        )}
      </ScrollView>
    </View>
  );
}
