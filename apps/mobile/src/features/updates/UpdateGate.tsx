import { Modal, Platform, Pressable, Text, View } from 'react-native';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { isUpdateRequired, useAppUpdate } from './update-context.js';

export function UpdateGate(): React.ReactElement | null {
  const { state, canQuit, startUpdate, quit } = useAppUpdate();
  const m = useMessages();
  const u = m.updates;
  const { colors } = useTheme();
  if (!isUpdateRequired(state) || state.latest === null) return null;

  const busy = state.status === 'downloading' || state.status === 'verifying' || state.status === 'installing';
  const percent = Math.round((state.progress ?? 0) * 100);
  const primaryLabel =
    state.status === 'downloading'
      ? fillTemplate(u.downloading, { percent: String(percent) })
      : state.status === 'verifying'
        ? u.verifying
        : state.status === 'installing'
          ? u.installing
          : state.status === 'error'
            ? u.retry
            : Platform.OS === 'ios'
              ? u.goToAppStore
              : u.upgrade;
  const error =
    state.error === null
      ? null
      : state.error === 'install_permission'
        ? u.installPermission
        : fillTemplate(u.updateFailed, { message: state.error });

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => {}}>
      <View
        testID="update-required-modal"
        style={{
          flex: 1,
          backgroundColor: colors.bg,
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
        }}
      >
        <View
          style={{
            width: '100%',
            maxWidth: 420,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface,
            padding: 22,
            gap: 14,
          }}
        >
          <Text style={{ fontSize: 18, fontWeight: '700', color: colors.text }}>{u.requiredTitle}</Text>
          <Text style={{ fontSize: 13, lineHeight: 20, color: colors.text2 }}>
            {fillTemplate(u.requiredDesc, {
              current: state.currentVersion,
              latest: state.latest.version,
            })}
          </Text>
          {busy && state.status === 'downloading' && (
            <Text style={{ fontSize: 12, color: colors.muted }}>{primaryLabel}</Text>
          )}
          {error !== null && (
            <Text testID="update-required-error" style={{ fontSize: 12, color: colors.danger }}>
              {error}
            </Text>
          )}
          <Pressable
            testID="update-required-action"
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void startUpdate()}
            style={{
              borderRadius: 10,
              paddingVertical: 12,
              alignItems: 'center',
              backgroundColor: busy ? colors.surface2 : colors.accent,
            }}
          >
            <Text style={{ fontSize: 14, fontWeight: '700', color: busy ? colors.muted : colors.accentFg }}>
              {primaryLabel}
            </Text>
          </Pressable>
          {canQuit && (
            <Pressable
              testID="update-required-quit"
              accessibilityRole="button"
              onPress={quit}
              style={{ alignItems: 'center', paddingVertical: 8 }}
            >
              <Text style={{ fontSize: 13, color: colors.text2 }}>{u.quit}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </Modal>
  );
}
