import { useEffect, useState } from 'react';
import { Modal, Pressable, Text } from 'react-native';
import type { MobileSession } from '@agentgo/core/mobile';
import { ErrorNotice } from './error-notice.js';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from './i18n.js';
import { mobileSessionTitle } from './kit.js';
import { useTheme } from './theme.js';

export interface SessionDeleteDialogProps {
  visible: boolean;
  session: MobileSession | null;
  onClose(): void;
  onConfirm(): Promise<void>;
}

/** 删除会话二次确认；失败时保留对话框并显示错误。 */
export function SessionDeleteDialog({
  visible,
  session,
  onClose,
  onConfirm,
}: SessionDeleteDialogProps): React.ReactElement | null {
  const m = useMessages();
  const copy = m.mobile.dialogs;
  const { styles } = useTheme();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setDeleting(false);
    setError(null);
  }, [visible, session?.id]);

  if (!visible || session === null) return null;

  const close = (): void => {
    if (!deleting) onClose();
  };

  const submit = async (): Promise<void> => {
    if (deleting) return;
    setError(null);
    setDeleting(true);
    try {
      await onConfirm();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.deleteFailed);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Pressable
        testID="session-delete-backdrop"
        style={styles.pickerBackdrop}
        onPress={close}
      >
        <Pressable
          testID="session-delete-dialog"
          style={styles.pickerSheet}
          accessibilityViewIsModal
          onPress={() => undefined}
        >
          <Text style={styles.pickerTitle}>{copy.deleteTitle}</Text>
          <Text style={styles.settingDesc}>
            {fillTemplate(copy.deleteConfirm, { title: mobileSessionTitle(session, m) })}
          </Text>
          <Text style={styles.settingDesc}>
            {copy.deleteWarning}
          </Text>
          {error !== null && (
            <ErrorNotice
              error={error}
              testID="session-delete-error"
              variant="compact"
            />
          )}
          <Pressable
            testID="session-delete-confirm"
            accessibilityRole="button"
            disabled={deleting}
            style={styles.dangerButton}
            onPress={() => void submit()}
          >
            <Text style={styles.dangerButtonText}>
              {deleting ? m.common.deleting : m.common.delete}
            </Text>
          </Pressable>
          <Pressable
            testID="session-delete-cancel"
            accessibilityRole="button"
            disabled={deleting}
            style={styles.secondaryButton}
            onPress={close}
          >
            <Text style={styles.secondaryText}>{m.common.cancel}</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
