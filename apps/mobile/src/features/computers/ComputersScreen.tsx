import { ScrollView, View } from 'react-native';
import type { MobileComputer } from '../../platform/storage.js';
import { useTheme } from '../../ui/theme.js';
import { ComputersActions } from './ComputersActions.js';
import { ComputersPanel } from './ComputersPanel.js';

export interface ComputersScreenProps {
  computers: MobileComputer[];
  busy: boolean;
  error: string | null;
  activeComputerId?: string | undefined;
  onSelect(computer: MobileComputer): void;
  onRefresh(): void;
  onAdd(): void;
}

export function ComputersScreen({
  computers,
  busy,
  error,
  activeComputerId,
  onSelect,
  onRefresh,
  onAdd,
}: ComputersScreenProps): React.ReactElement {
  const { styles } = useTheme();

  return (
    <View style={styles.screen} testID="computers-screen">
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <ComputersActions busy={busy} onAdd={onAdd} onRefresh={onRefresh} />
        <ComputersPanel
          computers={computers}
          error={error}
          activeComputerId={activeComputerId}
          onSelect={onSelect}
          onRefresh={onRefresh}
        />
      </ScrollView>
    </View>
  );
}
