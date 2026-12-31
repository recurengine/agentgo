import { Text, View } from 'react-native';
import { useTheme } from './theme.js';

export interface ToastProps {
  message: string;
  testID?: string;
}

/** Transient, non-blocking feedback for an action result. */
export function Toast({ message, testID = 'toast' }: ToastProps): React.ReactElement {
  const { styles } = useTheme();
  return (
    <View pointerEvents="none" style={styles.toastHost}>
      <View
        testID={testID}
        style={styles.toast}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <Text style={styles.toastText}>{message}</Text>
      </View>
    </View>
  );
}
