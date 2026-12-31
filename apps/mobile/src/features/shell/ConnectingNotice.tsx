import { Text, View } from 'react-native';
import { useMessages } from '../../ui/i18n.js';
import { Spinner } from '../../ui/spinner.js';
import { useTheme } from '../../ui/theme.js';

/**
 * Calm, non-error banner shown while an established relay connection is being
 * re-established. Errors are owned by ErrorNotice once retries keep failing.
 */
export function ConnectingNotice({
  testID = 'app-connecting',
}: {
  testID?: string;
}): React.ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  return (
    <View
      testID={testID}
      style={[styles.connectingNotice, styles.connectingNoticeBanner]}
    >
      <Spinner size={14} color={colors.accent} accessibilityLabel={m.errors.connecting} />
      <Text style={styles.connectingNoticeText}>{m.errors.connecting}</Text>
    </View>
  );
}
