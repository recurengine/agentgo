import { useEffect, useState } from 'react';
import { fillTemplate, selectPlural, type Messages } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import { Modal, Pressable, Text, View } from 'react-native';
import type { MobileStorageSettings } from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { SettingsCard } from '../../ui/kit.js';
import { useTheme } from '../../ui/theme.js';
import { useRelay, type RelayOptions } from '../../platform/use-relay.js';

const RETENTION_VALUES = [1, 3, 6, 12, 0] as const;

type RetentionField = 'usageRetentionMonths' | 'sessionRetentionMonths';

export interface StorageSettingsProps {
  relayOptions: RelayOptions | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  computerName?: string;
}

function retentionLabel(
  months: number | undefined,
  m: Messages,
  language: 'zh-CN' | 'en',
): string {
  if (months === undefined) return m.common.loading;
  if (months === 0) return m.common.retention.forever;
  return fillTemplate(selectPlural(language, months, m.common.retention.month), {
    n: months,
  });
}

/**
 * Retention settings for the active computer. Reads and writes go through the
 * mobile relay to that computer's Daemon; nothing is cached locally.
 */
export function StorageSettings({
  relayOptions,
  createRelay,
  computerName,
}: StorageSettingsProps): React.ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.settings.storage;
  const { styles } = useTheme();
  const { ready, error: relayError, request } = useRelay(relayOptions, createRelay);
  const [settings, setSettings] = useState<MobileStorageSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<RetentionField | null>(null);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setError(null);
    void request<{ settings: MobileStorageSettings }>('get_storage_settings')
      .then((reply) => {
        if (!cancelled) setSettings(reply.settings);
      })
      .catch(() => {
        if (cancelled) return;
        setSettings(null);
        setError(copy.readFailed);
      });
    return () => {
      cancelled = true;
    };
  }, [ready]);

  const choose = async (field: RetentionField, value: number): Promise<void> => {
    setPicker(null);
    if (busy) return;
    const previous = settings;
    setBusy(true);
    setError(null);
    try {
      const reply = await request<{ settings: MobileStorageSettings }>(
        'update_storage_settings',
        field === 'usageRetentionMonths'
          ? { usageRetentionMonths: value }
          : { sessionRetentionMonths: value },
      );
      setSettings(reply.settings);
    } catch {
      setSettings(previous);
      setError(copy.saveFailed);
    } finally {
      setBusy(false);
    }
  };

  if (relayOptions === null) {
    return (
      <View style={styles.settingsBlock} testID="storage-no-computer">
        <Text style={styles.settingsSectionLabel}>{copy.retention}</Text>
        <SettingsCard>
          <View style={styles.settingRow}>
            <View style={styles.settingMain}>
              <Text style={styles.settingLabel}>{copy.usage}</Text>
              <Text style={styles.settingDesc}>{copy.chooseComputerFirst}</Text>
            </View>
          </View>
          <View style={[styles.settingRow, styles.settingRowLast]}>
            <View style={styles.settingMain}>
              <Text style={styles.settingLabel}>{copy.sessions}</Text>
              <Text style={styles.settingDesc}>{copy.chooseComputerFirst}</Text>
            </View>
          </View>
        </SettingsCard>
      </View>
    );
  }

  const disabled = !ready || busy || settings === null;
  const message = error ?? relayError;
  const pickerField: RetentionField = picker ?? 'usageRetentionMonths';
  const pickerTestPrefix =
    pickerField === 'usageRetentionMonths' ? 'usage-retention' : 'session-retention';
  const currentValue =
    pickerField === 'usageRetentionMonths'
      ? settings?.usageRetentionMonths
      : settings?.sessionRetentionMonths;

  return (
    <View style={styles.settingsBlock} testID="storage-settings">
      <Text style={styles.settingsSectionLabel}>{copy.retention}</Text>
      <SettingsCard>
        <Pressable
          testID="usage-retention-row"
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          disabled={disabled}
          style={styles.settingRow}
          onPress={() => setPicker('usageRetentionMonths')}
        >
          <View style={styles.settingMain}>
            <Text style={styles.settingLabel}>{copy.usage}</Text>
            <Text style={styles.settingDesc}>
              {computerName === undefined
              ? copy.currentComputer
              : fillTemplate(copy.currentComputerName, { name: computerName })}
              {copy.usageDescSuffix}
            </Text>
          </View>
          <View style={styles.settingControl}>
            <Text testID="usage-retention-value" style={styles.settingLabel}>
              {retentionLabel(settings?.usageRetentionMonths, m, language)}
            </Text>
          </View>
        </Pressable>
        <Pressable
          testID="session-retention-row"
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          disabled={disabled}
          style={[styles.settingRow, styles.settingRowLast]}
          onPress={() => setPicker('sessionRetentionMonths')}
        >
          <View style={styles.settingMain}>
            <Text style={styles.settingLabel}>{copy.sessions}</Text>
            <Text style={styles.settingDesc}>
              {copy.sessionsDesc}
            </Text>
          </View>
          <View style={styles.settingControl}>
            <Text testID="session-retention-value" style={styles.settingLabel}>
              {retentionLabel(settings?.sessionRetentionMonths, m, language)}
            </Text>
          </View>
        </Pressable>
      </SettingsCard>
      {message !== null && (
        <ErrorNotice error={message} testID="storage-retention-error" />
      )}
      <Modal
        visible={picker !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPicker(null)}
      >
        <Pressable
          testID="storage-retention-backdrop"
          style={styles.pickerBackdrop}
          onPress={() => setPicker(null)}
        >
          <Pressable style={styles.pickerSheet} onPress={() => undefined}>
            <Text style={styles.pickerTitle}>
              {pickerField === 'usageRetentionMonths'
                ? copy.pickerUsage
                : copy.pickerSessions}
            </Text>
            {RETENTION_VALUES.map((months) => (
              <Pressable
                key={months}
                testID={`${pickerTestPrefix}-option-${months}`}
                accessibilityRole="button"
                accessibilityState={{ selected: currentValue === months }}
                disabled={busy}
                style={[
                  styles.pickerOption,
                  currentValue === months ? styles.pickerOptionActive : null,
                ]}
                onPress={() => void choose(pickerField, months)}
              >
                <Text style={styles.pickerOptionText}>{retentionLabel(months, m, language)}</Text>
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}
