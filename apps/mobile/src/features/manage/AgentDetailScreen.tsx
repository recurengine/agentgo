import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import type { MobileAgent } from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { describeError, errorLabels } from '../../platform/errors.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { AgentMark, EmptyState, LoadingState, SettingsCard, Tag } from '../../ui/kit.js';
import { agentLoginStatusLabel } from '../../ui/labels.js';
import { useTheme } from '../../ui/theme.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { useRelay, type RelayOptions } from '../../platform/use-relay.js';

function AgentDetailRow({
  label,
  last = false,
  children,
}: {
  label: string;
  last?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const { styles } = useTheme();
  return (
    <View style={[styles.detailRow, last ? styles.detailRowLast : null]}>
      <Text style={styles.detailLabel}>{label}</Text>
      <View style={styles.detailControl}>{children}</View>
    </View>
  );
}

export function AgentDetailScreen({
  relayOptions,
  createRelay,
  onChooseComputer,
  agentId,
}: {
  relayOptions: RelayOptions | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  onChooseComputer(): void;
  agentId: string;
}): React.ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.manage;
  const { styles } = useTheme();

  const { ready, error, request } = useRelay(relayOptions, createRelay);
  const [agents, setAgents] = useState<MobileAgent[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const pageError = usePageLoadError(loadError ?? error);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    setLoaded(false);
    setLoadError(null);
    void (async () => {
      try {
        const result = await request<{ agents?: MobileAgent[] }>('list_agents');
        if (!active) return;
        setAgents(result.agents ?? []);
        setLoaded(true);
      } catch (caught) {
        if (active) {
          setLoadError(caught instanceof Error ? caught.message : copy.loadFailed);
          setLoaded(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [ready, request, reloadToken]);

  if (relayOptions === null) {
    return (
      <View style={styles.screen} testID="agent-detail-screen">
        <Text style={styles.muted}>{copy.chooseComputerFirst}</Text>
        <Pressable style={styles.button} onPress={onChooseComputer}>
          <Text style={styles.buttonText}>{copy.chooseComputer}</Text>
        </Pressable>
      </View>
    );
  }

  const selected = agents.find((agent) => agent.id === agentId);
  const shownError = loadError ?? error;
  const shownInfo =
    shownError === null ? null : describeError(shownError, {}, errorLabels(m, language));

  return (
    <View style={styles.screen} testID="agent-detail-screen">
      <ScrollView contentContainerStyle={styles.settingsWrap}>
        {selected === undefined ? (
          !loaded ? (
            <LoadingState testID="agent-detail-loading" />
          ) : (
            <EmptyState
              title={shownInfo === null ? copy.agentMissing : copy.loadFailed}
              desc={shownInfo?.title ?? copy.agentGone}
            />
          )
        ) : (
          <View testID={`agent-${selected.id}`}>
            <View style={styles.settingsGroupHead}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <AgentMark agentId={selected.id} />
                <Text style={styles.settingsGroupTitle}>{selected.name}</Text>
              </View>
              <Text style={styles.settingsGroupDesc}>
                {selected.inboundProtocol} · {selected.switchMode}
                {selected.installed ? '' : ` · ${copy.notInstalled}`}
              </Text>
            </View>
            <View style={styles.settingsBlock}>
              <SettingsCard>
                <AgentDetailRow label={copy.connectionStatus}>
                  <Tag tone={selected.installed ? 'ok' : 'warn'}>
                    {selected.installed ? copy.connected : copy.notInstalled}
                  </Tag>
                </AgentDetailRow>
                <AgentDetailRow label={copy.currentVersion}>
                  <Text style={styles.detailValue}>{selected.version || '—'}</Text>
                </AgentDetailRow>
                <AgentDetailRow label={copy.latestVersion}>
                  <Text style={styles.detailValue}>
                    {selected.latestVersion || copy.unchecked}
                  </Text>
                </AgentDetailRow>
                <AgentDetailRow label={copy.executable}>
                  <Text style={styles.codeInline}>{selected.executablePath || 'unknown'}</Text>
                </AgentDetailRow>
                <AgentDetailRow label={copy.loginStatus}>
                  <Tag>{agentLoginStatusLabel(selected.loginStatus, m)}</Tag>
                </AgentDetailRow>
                <AgentDetailRow label={copy.relatedSessions}>
                  <Text style={styles.detailValue}>{selected.sessionCount}</Text>
                </AgentDetailRow>
                <AgentDetailRow label={copy.defaultAgent} last>
                  <Tag tone={selected.isDefault ? 'accent' : 'default'}>
                    {selected.isDefault ? copy.enabled : copy.disabled}
                  </Tag>
                </AgentDetailRow>
              </SettingsCard>
            </View>
          </View>
        )}
        {pageError.error !== null && loaded && (
          <ErrorNotice
            error={pageError.error}
            testID="agent-detail-error"
            {...(loadError === null
              ? {}
              : { onRetry: () => setReloadToken((value) => value + 1) })}
          />
        )}
      </ScrollView>
    </View>
  );
}
