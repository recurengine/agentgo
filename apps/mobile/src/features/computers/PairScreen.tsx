import { useState } from 'react';
import { useMessages } from '../../ui/i18n.js';
import { Pressable, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { ErrorNotice } from '../../ui/error-notice.js';
import { useTheme } from '../../ui/theme.js';

export interface PairScreenProps {
  busy: boolean;
  error: string | null;
  onScan(): void;
  onSubmit(payload: string): Promise<void>;
  onCancel(): void;
}

export function PairScreen({
  busy,
  error,
  onScan,
  onSubmit,
  onCancel,
}: PairScreenProps): React.ReactElement {
  const m = useMessages();
  const { styles, colors } = useTheme();

  const [payload, setPayload] = useState('');
  const trimmed = payload.trim();
  return (
    <View style={styles.screenStandalone} testID="pair-screen">
      <View style={styles.header}>
        <Pressable
          testID="pair-cancel"
          accessibilityRole="button"
          style={styles.textButton}
          onPress={onCancel}
        >
          <Text style={styles.textButtonLabel}>{m.common.back}</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
      </View>
      <View style={styles.card}>
        <Text style={styles.rowTitle}>{m.mobile.computers.addComputer}</Text>
        <Text style={styles.rowSub}>
          {m.mobile.auth.pairHint}
        </Text>
        <Pressable
          testID="pair-scan-start"
          accessibilityRole="button"
          disabled={busy}
          style={styles.button}
          onPress={onScan}
        >
          <Text style={styles.buttonText}>{m.mobile.auth.scanLoginQr}</Text>
        </Pressable>
        <Text style={styles.sectionLabel}>{m.mobile.auth.credential}</Text>
        <TextInput
          testID="pair-payload-input"
          accessibilityLabel={m.mobile.auth.credential}
          style={[styles.input, styles.credentialInput]}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          placeholder={m.mobile.auth.pastePlaceholder}
          placeholderTextColor={colors.muted}
          value={payload}
          onChangeText={setPayload}
        />
        <View style={styles.loginActions}>
          <Pressable
            testID="pair-payload-paste"
            accessibilityRole="button"
            disabled={busy}
            style={[styles.secondaryButton, styles.loginAction]}
            onPress={() => {
              void Clipboard.getStringAsync().then((text) => {
                if (text.length > 0) setPayload(text);
              });
            }}
          >
            <Text style={styles.secondaryText}>{m.mobile.auth.paste}</Text>
          </Pressable>
          <Pressable
            testID="pair-submit"
            accessibilityRole="button"
            disabled={busy || trimmed.length === 0}
            style={[
              styles.button,
              styles.loginAction,
              busy || trimmed.length === 0 ? { opacity: 0.55 } : null,
            ]}
            onPress={() => void onSubmit(trimmed)}
          >
            <Text style={styles.buttonText}>{busy ? m.mobile.auth.adding : m.common.add}</Text>
          </Pressable>
        </View>
      </View>
      {error !== null && <ErrorNotice error={error} testID="pair-error" />}
    </View>
  );
}
