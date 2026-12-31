import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMessages } from './i18n.js';
import { MOBILE_TABS, type MobileTab } from '../navigation.js';
import { NavIcon, type IconName } from './icons.js';
import { useTheme } from './theme.js';

const TAB_ICONS: Record<MobileTab, IconName> = {
  sessions: 'message-square',
  projects: 'folder',
  models: 'cpu',
  stats: 'bar-chart-2',
  settings: 'settings',
};

export interface BottomNavProps {
  active: MobileTab;
  onSelect(tab: MobileTab): void;
  /**
   * 覆盖底部安全区留白。手势下层页面渲染在安全区内，需要传 0（或最小留白
   * 扣除安全区后的值），才能与真实一级页面的导航条像素对齐。
   */
  bottomPadding?: number;
}

/** Icon + label bottom navigation; only rendered on tab root pages. */
export function BottomNav({
  active,
  onSelect,
  bottomPadding,
}: BottomNavProps): React.ReactElement {
  const { styles, colors } = useTheme();
  const tabs = useMessages().mobile.tabs;
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.bottomNav,
        { paddingBottom: bottomPadding ?? Math.max(insets.bottom, 8) },
      ]}
      testID="bottom-nav"
    >
      {MOBILE_TABS.map((tab) => {
        const selected = tab === active;
        return (
          <Pressable
            key={tab}
            testID={`bottom-tab-${tab}`}
            accessibilityRole="tab"
            accessibilityLabel={tabs[tab]}
            accessibilityState={{ selected }}
            style={styles.bottomNavItem}
            onPress={() => onSelect(tab)}
          >
            <NavIcon
              name={TAB_ICONS[tab]}
              size={20}
              color={selected ? colors.text : colors.muted}
            />
            <Text
              style={[
                styles.bottomNavText,
                selected ? styles.bottomNavTextActive : null,
              ]}
            >
              {tabs[tab]}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
