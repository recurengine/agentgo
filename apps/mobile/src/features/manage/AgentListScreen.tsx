import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../../ui/i18n.js';
import type { MobileAgent } from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { useRelay } from '../../platform/use-relay.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { AgentMark, EmptyState, LoadingState, Tag } from '../../ui/kit.js';
import { useTheme } from '../../ui/theme.js';

export interface AgentListScreenProps {
  relayOptions: Omit<MobileRelayOptions, 'onSessionEventsChanged' | 'onSessionsChanged' | 'onLiveEvent' | 'onConnected' | 'onDisconnected' | 'onReconnectAttempt' | 'onHeartbeatResult'> | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  onSelect(agent: MobileAgent): void;
  onChooseComputer(): void;
}

/** Agent 列表内存快照：手势返回重新挂载时立即展示，避免先闪空列表再出现。 */
const agentSnapshots = new Map<string, MobileAgent[]>();

function agentSnapshotKey(
  relayOptions: AgentListScreenProps['relayOptions'],
): string | null {
  if (relayOptions === null) return null;
  return `${relayOptions.serverUrl}|${relayOptions.computerId}`;
}

export function AgentListScreen({
  relayOptions,
  createRelay,
  onSelect,
  onChooseComputer,
}: AgentListScreenProps): React.ReactElement {
  const m = useMessages();
  const copy = m.mobile.manage;
  const { styles } = useTheme();
  const { ready, error, request } = useRelay(relayOptions, createRelay);
  const snapshotKey = agentSnapshotKey(relayOptions);
  const initialAgents =
    snapshotKey === null ? undefined : agentSnapshots.get(snapshotKey);
  const [agents, setAgents] = useState<MobileAgent[]>(initialAgents ?? []);
  const [loaded, setLoaded] = useState(initialAgents !== undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const pageError = usePageLoadError(loadError ?? error);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    // 已有快照时直接展示，后台刷新不再切回加载态，避免重新挂载时先闪空列表。
    const snapshot =
      snapshotKey === null ? undefined : agentSnapshots.get(snapshotKey);
    if (snapshot !== undefined) {
      setAgents(snapshot);
      setLoaded(true);
    } else {
      setLoaded(false);
    }
    setLoadError(null);
    void (async () => {
      try {
        const result = await request<{ agents?: MobileAgent[] }>('list_agents');
        if (!active) return;
        const next = result.agents ?? [];
        setAgents(next);
        setLoaded(true);
        if (snapshotKey !== null) agentSnapshots.set(snapshotKey, next);
      } catch (caught) {
        if (active) {
          setLoadError(caught instanceof Error ? caught.message : copy.loadFailed);
          setLoaded(true);
        }
        return;
      }
      try {
        const detected = await request<{ agents?: MobileAgent[] }>('detect_agents');
        if (active && detected.agents !== undefined) {
          setAgents(detected.agents);
          if (snapshotKey !== null) {
            agentSnapshots.set(snapshotKey, detected.agents);
          }
        }
      } catch {
        // Detection is best-effort; keep the read-only list from list_agents.
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, request, reloadToken, snapshotKey]);

  if (relayOptions === null) {
    return (
      <View style={styles.screen} testID="agent-list-screen">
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

  const groups = (
    [
      { key: 'installed' as const, label: copy.installed, agents: agents.filter((agent) => agent.installed) },
      { key: 'available' as const, label: copy.available, agents: agents.filter((agent) => !agent.installed) },
    ] as const
  ).filter((group) => group.agents.length > 0);

  return (
    <View style={styles.screen} testID="agent-list-screen">
      <ScrollView contentContainerStyle={styles.settingsWrap}>
        {!loaded && <LoadingState testID="agents-loading" />}
        {loaded && agents.length === 0 && pageError.error === null && !pageError.covered && (
          <EmptyState title={copy.agentEmpty} desc={copy.agentEmptyDesc} />
        )}
        {pageError.error !== null && (
          <ErrorNotice
            error={pageError.error}
            testID="agents-error"
            {...(loadError === null
              ? {}
              : { onRetry: () => setReloadToken((value) => value + 1) })}
          />
        )}
        {groups.map((group, index) => (
          <View
            key={group.key}
            testID={`agent-group-${group.key}`}
            style={index > 0 ? styles.listGroupSpaced : null}
          >
            <View style={styles.groupLabel}>
              <Text style={styles.groupLabelText}>{group.label}</Text>
              <Text style={styles.groupLabelCount}>{group.agents.length}</Text>
            </View>
            {group.agents.map((agent) => (
              <Pressable
                key={agent.id}
                testID={`agent-row-${agent.id}`}
                accessibilityRole="button"
                style={styles.listItem}
                onPress={() => onSelect(agent)}
              >
                <AgentMark agentId={agent.id} size="sm" />
                <View style={styles.liMain}>
                  <Text style={styles.liTitle} numberOfLines={1}>
                    {agent.name}
                  </Text>
                  <View style={styles.liSub}>
                    <Text style={styles.liSubText} numberOfLines={1}>
                      {agent.installed
                        ? agent.version.length > 0
                          ? agent.version
                          : copy.versionUnknown
                        : fillTemplate(copy.latest, { version: agent.latestVersion.length > 0 ? agent.latestVersion : copy.unchecked })}
                    </Text>
                  </View>
                </View>
                <View style={styles.liStatus}>
                  <Tag
                    tone={
                      agent.installed
                        ? agent.updateAvailable
                          ? 'accent'
                          : 'ok'
                        : 'default'
                    }
                  >
                    {agent.installed
                      ? agent.updateAvailable
                        ? copy.upgradable
                        : copy.connected
                      : copy.notInstalled}
                  </Tag>
                </View>
              </Pressable>
            ))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
