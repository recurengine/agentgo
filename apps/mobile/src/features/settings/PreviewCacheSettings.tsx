import { useState } from 'react';
import { useMessages } from '../../ui/i18n.js';
import { Modal, Pressable, Text, View } from 'react-native';
import {
  PREVIEW_CACHE_LIMIT_OPTIONS,
} from '@agentgo/core/mobile';
import { formatCacheBytes } from '../../platform/preview-cache.js';
import { SettingsCard } from '../../ui/kit.js';
import { useTheme } from '../../ui/theme.js';

export interface PreviewCacheSettingsProps {
  maxBytes: number;
  onChange(maxBytes: number): void;
}

/** 移动端本地预览缓存上限设置；不依赖中继或活动电脑。 */
export function PreviewCacheSettings({
  maxBytes,
  onChange,
}: PreviewCacheSettingsProps): React.ReactElement {
  const copy = useMessages().mobile.settings.previewCache;
  const { styles } = useTheme();
  const [picker, setPicker] = useState(false);

  return (
    <View style={styles.settingsBlock} testID="preview-cache-settings">
      <Text style={styles.settingsSectionLabel}>{copy.title}</Text>
      <SettingsCard>
        <Pressable
          testID="preview-cache-row"
          accessibilityRole="button"
          style={[styles.settingRow, styles.settingRowLast]}
          onPress={() => setPicker(true)}
        >
          <View style={styles.settingMain}>
            <Text style={styles.settingLabel}>{copy.limit}</Text>
            <Text style={styles.settingDesc}>
              {copy.desc}
            </Text>
          </View>
          <View style={styles.settingControl}>
            <Text testID="preview-cache-value" style={styles.settingLabel}>
              {formatCacheBytes(maxBytes)}
            </Text>
          </View>
        </Pressable>
      </SettingsCard>
      <Modal
        visible={picker}
        transparent
        animationType="fade"
        onRequestClose={() => setPicker(false)}
      >
        <Pressable
          testID="preview-cache-backdrop"
          style={styles.pickerBackdrop}
          onPress={() => setPicker(false)}
        >
          <Pressable testID="preview-cache-picker" style={styles.pickerSheet} onPress={() => undefined}>
            <Text style={styles.pickerTitle}>{copy.pickerTitle}</Text>
            {PREVIEW_CACHE_LIMIT_OPTIONS.map((option) => (
              <Pressable
                key={option}
                testID={`preview-cache-option-${option}`}
                accessibilityRole="button"
                accessibilityState={{ selected: maxBytes === option }}
                style={[
                  styles.pickerOption,
                  maxBytes === option ? styles.pickerOptionActive : null,
                ]}
                onPress={() => {
                  setPicker(false);
                  onChange(option);
                }}
              >
                <Text style={styles.pickerOptionText}>{formatCacheBytes(option)}</Text>
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}
