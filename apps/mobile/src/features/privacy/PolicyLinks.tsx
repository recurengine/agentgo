import { useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import { useI18n } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { publicPage } from '../../platform/support.js';

/** Policy and support stay reachable even before a computer is paired. */
export function PolicyLinks(): React.ReactElement | null {
  const { language, messages } = useI18n();
  const { colors } = useTheme();
  const [failed, setFailed] = useState('');
  // These public pages describe the iPhone and iPad app.
  if (Platform.OS !== 'ios') return null;
  const copy = messages.mobile.privacy;
  return (
    <View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
        {(['privacy', 'terms', 'support'] as const).map((page) => (
          <Pressable
            key={page}
            testID={`open-${page}`}
            accessibilityRole="link"
            style={{ justifyContent: 'center', minHeight: 44, paddingHorizontal: 8 }}
            onPress={() => {
              const url = publicPage(page, language);
              setFailed('');
              void Linking.openURL(url).catch(() => setFailed(url));
            }}
          >
            <Text style={{ color: colors.accent, fontSize: 14 }}>{copy[page]}</Text>
          </Pressable>
        ))}
      </View>
      {failed !== '' && (
        <Text selectable style={{ color: colors.text2 }}>{copy.openManually} {failed}</Text>
      )}
    </View>
  );
}
