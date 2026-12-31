import { Modal, Pressable, Text } from 'react-native';
import type { MobileSession } from '@agentgo/core/mobile';
import { useMessages } from './i18n.js';
import { mobileSessionTitle } from './kit.js';
import { useTheme } from './theme.js';

export interface SessionActionsDialogProps {
  visible: boolean;
  session: MobileSession | null;
  onClose(): void;
  onRename(): void;
  onDelete(): void;
}

/** 会话操作菜单：长按会话卡片后打开。 */
export function SessionActionsDialog({
  visible,
  session,
  onClose,
  onRename,
  onDelete,
}: SessionActionsDialogProps): React.ReactElement | null {
  const m = useMessages();
  const copy = m.mobile.dialogs;
  const { styles, colors } = useTheme();
  if (!visible || session === null) return null;

  const busy = session.status === 'running' || session.status === 'pending';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        testID="session-actions-backdrop"
        style={styles.pickerBackdrop}
        onPress={onClose}
      >
        <Pressable
          testID="session-actions-dialog"
          style={styles.pickerSheet}
          accessibilityViewIsModal
          onPress={() => undefined}
        >
          <Text style={styles.pickerTitle}>{copy.sessionActionsTitle}</Text>
          <Text style={styles.settingDesc} numberOfLines={1}>
            {mobileSessionTitle(session, m)}
          </Text>
          <Pressable
            testID="session-action-rename"
            accessibilityRole="button"
            style={styles.pickerOption}
            onPress={onRename}
          >
            <Text style={styles.pickerOptionText}>{copy.rename}</Text>
          </Pressable>
          <Pressable
            testID="session-action-delete"
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            style={styles.pickerOption}
            onPress={() => {
              if (!busy) onDelete();
            }}
          >
            <Text
              style={[
                styles.pickerOptionText,
                { color: busy ? colors.muted : colors.danger },
              ]}
            >
              {copy.delete}
            </Text>
          </Pressable>
          {busy && (
            <Text testID="session-action-delete-hint" style={styles.settingDesc}>
              {copy.busyHint}
            </Text>
          )}
          <Pressable
            testID="session-action-cancel"
            accessibilityRole="button"
            style={styles.pickerOption}
            onPress={onClose}
          >
            <Text style={styles.pickerOptionText}>{m.common.cancel}</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
