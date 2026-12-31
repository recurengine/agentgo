import { Pressable, Text, View } from 'react-native';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';

export interface ComputersActionsProps {
  busy: boolean;
  onAdd(): void;
  onRefresh(): void;
}

export function ComputersActions({
  busy,
  onAdd,
  onRefresh,
}: ComputersActionsProps): React.ReactElement {
  const m = useMessages();
  const { styles } = useTheme();

  return (
    <View style={styles.pillRow}>
      <Pressable
        testID="add-computer"
        accessibilityRole="button"
        style={styles.pill}
        onPress={onAdd}
      >
        <Text style={styles.pillText}>{m.mobile.computers.addComputerAction}</Text>
      </Pressable>
      <Pressable
        testID="refresh-computers"
        accessibilityRole="button"
        disabled={busy}
        style={styles.pill}
        onPress={onRefresh}
      >
        <Text style={styles.pillText}>{m.common.refresh}</Text>
      </Pressable>
    </View>
  );
}
