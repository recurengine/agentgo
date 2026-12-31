import { useState } from 'react';
import { useMessages } from '../../ui/i18n.js';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { PolicyLinks } from '../privacy/PolicyLinks.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { useTheme } from '../../ui/theme.js';

export interface LoginScreenProps {
  busy: boolean;
  error: string | null;
  onScan(): void;
  onCredential(text: string): Promise<void>;
}

export function LoginScreen({
  busy,
  error,
  onScan,
  onCredential,
}: LoginScreenProps): React.ReactElement {
  const m = useMessages();
  const { styles, colors } = useTheme();

  const [credential, setCredential] = useState('');
  const trimmed = credential.trim();
  return (
    <ScrollView style={styles.screenStandalone} testID="login-screen" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingBottom: 32 }}>
      <View style={{ paddingTop: 48, paddingBottom: 26 }}>
        <Text style={styles.brand}>agentgo</Text>
        <Text style={styles.brandSub}>{m.mobile.auth.loginSubtitle}</Text>
      </View>
      <View style={styles.card}>
        <Pressable
          testID="login-scan-start"
          accessibilityRole="button"
          disabled={busy}
          style={styles.button}
          onPress={onScan}
        >
          <Text style={styles.buttonText}>{m.mobile.auth.scanLogin}</Text>
        </Pressable>
        <Text style={[styles.rowSub, { marginTop: 10 }]}>
          {m.mobile.auth.loginScanHint}
        </Text>

        <View style={styles.loginDivider}>
          <View style={styles.loginDividerLine} />
          <Text style={styles.loginDividerText}>{m.mobile.auth.orPaste}</Text>
          <View style={styles.loginDividerLine} />
        </View>

        <Text style={styles.sectionLabel}>{m.mobile.auth.credential}</Text>
        <TextInput
          testID="login-credential"
          accessibilityLabel={m.mobile.auth.credential}
          style={[styles.input, styles.credentialInput]}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          placeholder={m.mobile.auth.pastePlaceholder}
          placeholderTextColor={colors.muted}
          value={credential}
          onChangeText={setCredential}
        />
        <View style={styles.loginActions}>
          <Pressable
            testID="login-credential-paste"
            accessibilityRole="button"
            disabled={busy}
            style={[styles.secondaryButton, styles.loginAction]}
            onPress={() => {
              void Clipboard.getStringAsync().then((text) => {
                if (text.length > 0) setCredential(text);
              });
            }}
          >
            <Text style={styles.secondaryText}>{m.mobile.auth.paste}</Text>
          </Pressable>
          <Pressable
            testID="login-credential-submit"
            accessibilityRole="button"
            disabled={busy || trimmed.length === 0}
            style={[styles.button, styles.loginAction, busy || trimmed.length === 0 ? { opacity: 0.55 } : null]}
            onPress={() => void onCredential(trimmed)}
          >
            <Text style={styles.buttonText}>{busy ? m.mobile.auth.loggingIn : m.common.login}</Text>
          </Pressable>
        </View>
      </View>
      {error !== null && <ErrorNotice error={error} testID="login-error" />}
      <PolicyLinks />
    </ScrollView>
  );
}
