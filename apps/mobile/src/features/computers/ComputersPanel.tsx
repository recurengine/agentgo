import { Pressable, Text, View } from 'react-native';
import { useMessages } from '../../ui/i18n.js';
import type { MobileComputer } from '../../platform/storage.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { Tag } from '../../ui/kit.js';
import { useTheme } from '../../ui/theme.js';

export interface ComputersPanelProps {
  computers: MobileComputer[];
  error: string | null;
  activeComputerId?: string | undefined;
  onSelect(computer: MobileComputer): void;
  onRefresh(): void;
}

export function ComputersPanel({
  computers,
  error,
  activeComputerId,
  onSelect,
  onRefresh,
}: ComputersPanelProps): React.ReactElement {
  const m = useMessages();
  const { styles } = useTheme();
  const pageError = usePageLoadError(error);

  return (
    <View>
      {pageError.error !== null && (
        <ErrorNotice
          error={pageError.error}
          testID="computers-error"
          onRetry={onRefresh}
        />
      )}
      {computers.length === 0 && (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>{m.mobile.computers.emptyPaired}</Text>
          <Text style={styles.emptyText}>
            {m.mobile.computers.emptyPairedDesc}
          </Text>
        </View>
      )}
      {computers.map((computer) => {
        const current = computer.id === activeComputerId;
        return (
          <Pressable
            key={computer.id}
            testID={`computer-${computer.id}`}
            accessibilityRole="button"
            accessibilityState={{ selected: current }}
            style={styles.row}
            onPress={() => {
              if (!current) onSelect(computer);
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View
                style={[
                  styles.dot,
                  computer.online ? styles.dotRunning : styles.dotEnded,
                ]}
              />
              <Text style={styles.rowTitle}>{computer.name}</Text>
              <View style={{ flex: 1 }} />
              <Text style={styles.rowSub}>{computer.online ? m.mobile.status.online : m.mobile.status.offline}</Text>
              {current && (
                <Tag testID={`computer-current-${computer.id}`} tone="accent">
                  {m.mobile.computers.current}
                </Tag>
              )}
              <Text style={styles.textButtonLabel}>›</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}
