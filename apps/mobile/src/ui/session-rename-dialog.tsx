import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useMessages } from './i18n.js';
import { normalizeSessionTitle } from '@agentgo/core/session';
import type { MobileSession } from '@agentgo/core/mobile';
import { NavIcon } from './icons.js';
import { ErrorNotice } from './error-notice.js';
import { useTheme } from './theme.js';

export interface SessionRenameDialogProps {
  visible: boolean;
  session: MobileSession | null;
  onClose(): void;
  onSubmit(title: string): Promise<void>;
}

/** 修改名称：预填原始名称，空名称禁用保存。 */
export function SessionRenameDialog({
  visible,
  session,
  onClose,
  onSubmit,
}: SessionRenameDialogProps): React.ReactElement | null {
  const m = useMessages();
  const copy = m.mobile.dialogs;
  const { styles, colors } = useTheme();
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setValue(session?.title ?? '');
    setSaving(false);
    setError(null);
  }, [visible, session?.id]);

  if (!visible || session === null) return null;

  const normalized = normalizeSessionTitle(value);
  const canSubmit = normalized.length > 0 && !saving;

  const close = (): void => {
    if (!saving) onClose();
  };

  const submit = async (): Promise<void> => {
    if (!canSubmit) return;
    setError(null);
    setSaving(true);
    try {
      await onSubmit(normalized);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.renameFailed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView
        style={styles.keyboardAvoid}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable testID="session-rename-backdrop" style={styles.pickerBackdrop} onPress={close}>
        <Pressable
          testID="session-rename-dialog"
          style={[styles.pickerSheet, styles.dialogSheet]}
          accessibilityViewIsModal
          onPress={() => undefined}
        >
          <View style={styles.dialogHeadWrap}>
            <View style={styles.dialogGrabber} />
            <View style={styles.dialogHead}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.dialogTitle}>{copy.renameTitle}</Text>
                <Text style={styles.dialogSubtitle}>
                  {copy.renameHint}
                </Text>
              </View>
              <Pressable
                testID="session-rename-close"
                accessibilityRole="button"
                accessibilityLabel={m.common.close}
                hitSlop={6}
                disabled={saving}
                style={[
                  styles.dialogCloseButton,
                  saving ? styles.buttonDisabled : null,
                ]}
                onPress={close}
              >
                <NavIcon name="x" size={16} color={colors.text2} />
              </Pressable>
            </View>
          </View>
          <View style={[styles.dialogBody, styles.dialogBodyContent]}>
            <Text style={styles.dialogFieldLabel}>{copy.renameName}</Text>
            <TextInput
              testID="session-rename-input"
              accessibilityLabel={copy.renameName}
              style={[styles.input, styles.dialogInput, styles.dialogControl]}
              placeholder={m.common.untitledSession.split('{id}').join(session.id.slice(0, 8))}
              placeholderTextColor={colors.muted}
              autoFocus
              selectTextOnFocus
              maxLength={80}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              editable={!saving}
              value={value}
              onChangeText={setValue}
              onSubmitEditing={() => void submit()}
            />
            {error !== null && (
              <ErrorNotice
                error={error}
                testID="session-rename-error"
                variant="compact"
              />
            )}
          </View>
          <View style={styles.dialogFooter}>
            <Pressable
              testID="session-rename-cancel"
              accessibilityRole="button"
              disabled={saving}
              style={[
                styles.secondaryButton,
                styles.dialogActionButton,
                saving ? styles.buttonDisabled : null,
              ]}
              onPress={close}
            >
              <Text style={[styles.secondaryText, styles.dialogSecondaryText]}>{m.common.cancel}</Text>
            </Pressable>
            <Pressable
              testID="session-rename-confirm"
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSubmit }}
              disabled={!canSubmit}
              style={[
                styles.button,
                styles.dialogActionButton,
                canSubmit ? null : styles.dialogPrimaryDisabled,
              ]}
              onPress={() => void submit()}
            >
              <Text
                style={[
                  styles.buttonText,
                  styles.dialogActionText,
                  canSubmit ? null : styles.dialogPrimaryDisabledText,
                ]}
              >
                {saving ? m.common.saving : m.common.save}
              </Text>
            </Pressable>
          </View>
        </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}
