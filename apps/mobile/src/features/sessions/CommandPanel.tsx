import { Pressable, ScrollView, Text, View } from 'react-native';
import { useMessages } from '../../ui/i18n.js';
import { isCommandStatusRetryable } from '@agentgo/core/agent-command';
import type { AgentCommand } from '@agentgo/core/agent-command';
import type { AgentCommandState } from '@agentgo/core/agent-command';
import type { Messages } from '@agentgo/i18n';
import { useTheme } from '../../ui/theme.js';

export interface CommandPanelProps {
  items: readonly AgentCommand[];
  status: AgentCommandState | 'idle' | 'loading';
  code?: string;
  detail?: string;
  agentId: string;
  onSelect(command: AgentCommand): void;
  onRetry(): void;
}

function statusText(
  status: CommandPanelProps['status'],
  code: string | undefined,
  agentId: string,
  m: Messages,
): string {
  const slash = m.chat.slash;
  switch (status) {
    case 'idle':
    case 'loading':
      return slash.loading;
    case 'unsupported':
      return slash.unsupported;
    case 'unavailable':
      switch (code) {
        case 'turn_running':
          return slash.turnRunning;
        case 'session_ended':
          return slash.sessionEnded;
        case 'probe_requires_turn':
          return slash.requiresTurn;
        case 'commands_not_announced':
          return slash.notAnnounced;
        case 'probe_disabled':
          return slash.probeDisabled;
        case 'model_unavailable':
          return slash.modelUnavailable;
        case 'model_retired':
          return slash.modelRetired;
        case 'credential_missing':
          return slash.credentialMissing;
        case 'command_probe_timeout':
          return slash.timeout;
        case 'worker_unavailable':
        case 'worker_not_open':
        case 'worker_closed':
        case 'session_not_open':
        case 'remote_timeout':
          return slash.workerUnavailable;
        case 'agent_no_endpoint_override':
          return slash.endpointOverride;
        default:
          return slash.unavailable;
      }
    case 'error':
      if (code === 'unauthenticated') return slash.unauthenticated;
      if (code === 'timeout' || code === 'command_probe_timeout') return slash.timeout;
      return slash.error;
    case 'ready':
    default:
      return agentId === 'codex'
        ? slash.codexHint
        : slash.empty;
  }
}

export function CommandPanel({
  items,
  status,
  code,
  detail,
  agentId,
  onSelect,
  onRetry,
}: CommandPanelProps): React.ReactElement {
  const m = useMessages();
  const { styles } = useTheme();
  if (items.length === 0) {
    return (
      <View style={styles.commandMenu}>
        <View style={styles.commandStatus}>
          <Text style={styles.commandStatusText}>{statusText(status, code, agentId, m)}</Text>
          {isCommandStatusRetryable(status, code) && (
            <Pressable
              testID="command-retry"
              accessibilityRole="button"
              onPress={onRetry}
              style={styles.commandRetry}
            >
              <Text style={styles.commandRetryText}>{m.common.retry}</Text>
            </Pressable>
          )}
          {status === 'error' && detail !== undefined && (
            <Text style={styles.commandDetail} numberOfLines={2}>
              {detail}
            </Text>
          )}
        </View>
      </View>
    );
  }
  return (
    <View style={styles.commandMenu}>
      <ScrollView
        style={styles.commandScroll}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
      >
        {items.map((command) => (
          <Pressable
            key={command.name}
            testID={`command-item-${command.name}`}
            accessibilityRole="button"
            style={styles.commandItem}
            onPress={() => onSelect(command)}
          >
            <View style={styles.commandNameRow}>
              <Text style={styles.commandName}>/{command.name}</Text>
              {command.argumentHint !== undefined && (
                <Text style={styles.commandHint}>{command.argumentHint}</Text>
              )}
            </View>
            {command.description.length > 0 && (
              <Text style={styles.commandDesc} numberOfLines={1}>
                {command.description}
              </Text>
            )}
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}
