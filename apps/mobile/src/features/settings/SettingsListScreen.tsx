import { Platform, Pressable, Text, View } from 'react-native';
import { useMessages } from '../../ui/i18n.js';
import {
  SETTINGS_ITEMS,
  type SettingsItem,
  type SettingsSection,
} from '../../navigation.js';
import { NavIcon, type IconName } from '../../ui/icons.js';
import { useTheme } from '../../ui/theme.js';

export interface SettingsListScreenProps {
  onSelect(section: SettingsSection): void;
  onOpenAgents(): void;
}

const SETTINGS_ITEM_ICONS: Record<SettingsItem, IconName> = {
  general: 'sliders',
  user: 'user',
  computer: 'monitor',
  agents: 'cpu',
  storage: 'database',
  privacy: 'shield',
  help: 'help-circle',
  about: 'info',
};

export function SettingsListScreen({
  onSelect,
  onOpenAgents,
}: SettingsListScreenProps): React.ReactElement {
  const { styles, colors } = useTheme();
  const { settings, privacy } = useMessages().mobile;
  const open = (item: SettingsItem): void => {
    if (item === 'agents') {
      onOpenAgents();
    } else {
      onSelect(item);
    }
  };

  return (
    <View style={styles.screen} testID="settings-list-screen">
      <View style={styles.settingsWrap}>
        <View style={styles.settingCard}>
          {SETTINGS_ITEMS.map((item, index) => {
            const meta = settings.list[item];
            const description = item === 'privacy' && Platform.OS === 'ios'
              ? privacy.settingsDescription
              : meta.description;
            return (
              <Pressable
                key={item}
                testID={`settings-item-${item}`}
                accessibilityRole="button"
                style={[
                  styles.settingRow,
                  { flexDirection: 'row', alignItems: 'center' },
                  index === SETTINGS_ITEMS.length - 1 ? styles.settingRowLast : null,
                ]}
                onPress={() => open(item)}
              >
                <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 9,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: colors.surface2,
                      borderWidth: 1,
                      borderColor: colors.border,
                    }}
                  >
                    <NavIcon name={SETTINGS_ITEM_ICONS[item]} size={15} color={colors.text2} />
                  </View>
                  <View style={styles.settingMain}>
                    <Text style={styles.settingLabel}>{meta.title}</Text>
                    <Text style={styles.settingDesc}>{description}</Text>
                  </View>
                </View>
                <NavIcon name="chevron-right" size={16} color={colors.muted} />
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}
