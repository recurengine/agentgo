import { useEffect } from 'react';
import { Pressable, Text, View } from 'react-native';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { SettingRow, SettingsCard } from '../../ui/kit.js';
import { useAppUpdate } from './update-context.js';

export function UpdateSettingsSection(): React.ReactElement {
  const { state, supported, checkNow, startUpdate } = useAppUpdate();
  const m = useMessages();
  const u = m.updates;
  const { colors } = useTheme();
  useEffect(() => {
    if (supported) void checkNow();
  }, [supported, checkNow]);
  const checking = state.status === 'checking';
  const busy = state.status === 'downloading' || state.status === 'verifying' || state.status === 'installing';
  const latest = state.latest?.version ?? '—';
  const statusText = checking
    ? u.checking
    : state.status === 'downloading'
      ? fillTemplate(u.downloading, { percent: String(Math.round((state.progress ?? 0) * 100)) })
      : state.status === 'verifying'
        ? u.verifying
        : state.status === 'installing'
          ? u.installing
          : state.status === 'error'
            ? state.error === 'install_permission'
              ? u.installPermission
              : fillTemplate(u.checkFailed, { message: state.error ?? '' })
            : state.status === 'available'
              ? fillTemplate(u.updateAvailable, { version: latest })
              : state.status === 'up-to-date'
                ? u.upToDate
                : null;
  const canUpgrade = supported && state.latest !== null && (state.status === 'available' || state.status === 'error') && !busy;

  return (
    <View testID="update-settings-section">
      <Text style={{ fontSize: 12, color: colors.muted, marginTop: 18, marginBottom: 8 }}>{u.title}</Text>
      <SettingsCard>
        <SettingRow label={u.currentVersion} desc={`agentgo ${state.currentVersion}`} testID="update-current-version">
          <Text style={{ fontSize: 12, color: colors.muted }}>{state.currentVersion}</Text>
        </SettingRow>
        <SettingRow label={u.latestVersion} {...(statusText === null ? {} : { desc: statusText })} last testID="update-latest-version">
          <Text style={{ fontSize: 12, color: colors.muted }}>{latest}</Text>
        </SettingRow>
      </SettingsCard>
      {!supported ? (
        <Text style={{ fontSize: 12, color: colors.muted, marginTop: 8 }}>{u.unavailable}</Text>
      ) : (
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
          <Pressable
            testID="update-check-button"
            accessibilityRole="button"
            accessibilityState={{ disabled: checking || busy }}
            disabled={checking || busy}
            onPress={() => void checkNow()}
            style={{
              flex: 1,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: colors.border,
              paddingVertical: 10,
              alignItems: 'center',
            }}
          >
            <Text style={{ fontSize: 13, color: colors.text2 }}>{u.checkNow}</Text>
          </Pressable>
          {canUpgrade && (
            <Pressable
              testID="update-upgrade-button"
              accessibilityRole="button"
              onPress={() => void startUpdate()}
              style={{
                flex: 1,
                borderRadius: 10,
                paddingVertical: 10,
                alignItems: 'center',
                backgroundColor: colors.accent,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: '700', color: colors.accentFg }}>{u.upgrade}</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
