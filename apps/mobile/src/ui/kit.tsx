import { Pressable, Text, View } from 'react-native';
import type { MobileSessionStatus } from '@agentgo/core/mobile';
import {
  agentBrand,
  agentMarkColor,
  agentMarkLabel,
  projectInitials,
  providerBrand,
} from '@agentgo/core/presentation';
import { BrandGlyph } from './brand-glyph.js';
import { useMessages } from './i18n.js';
import { sessionStatusLabel } from './labels.js';
import { Spinner } from './spinner.js';
import { useTheme } from './theme.js';

import { sessionTitle as coreSessionTitle } from '@agentgo/core/presentation';
import type { Messages } from '@agentgo/i18n';

export { agentMarkLabel, projectInitials } from '@agentgo/core/presentation';
export function mobileSessionTitle(
  session: { id: string; title: string },
  m: Messages,
): string {
  return coreSessionTitle(session, { untitled: m.common.untitledSession });
}
export {
  SESSION_STATUS_GROUP_ORDER,
  compareSessionsByLastUserMessage as compareMobileSessionsByLastUserMessage,
  groupSessionsByStatus,
  sessionStatusGroup,
  sortSessionsByLastUserMessage as sortMobileSessionsByLastUserMessage,
} from '@agentgo/core/presentation';
export type { SessionStatusGroup } from '@agentgo/core/presentation';

const MARK_SIZES = { sm: 18, md: 28, lg: 34 } as const;
const AGENT_MARK_BORDER_DARKEN = 0.12;

function darkenHex(hex: string, amount: number): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
  const shade = (start: number): string => {
    const channel = Number.parseInt(hex.slice(start, start + 2), 16);
    return Math.round(channel * (1 - amount))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${shade(1)}${shade(3)}${shade(5)}`.toUpperCase();
}

export function AgentMark({
  agentId,
  size = 'md',
  testID,
}: {
  agentId: string;
  size?: 'sm' | 'md' | 'lg';
  testID?: string | undefined;
}): React.ReactElement {
  const { styles, colors } = useTheme();
  const brand = agentBrand(agentId);
  const solidColor = agentMarkColor(agentId);
  const labelColor = solidColor ?? colors.text2;
  const glyphColor = solidColor === null ? colors.text2 : '#ffffff';
  const tileStyle =
    solidColor === null
      ? { backgroundColor: `${labelColor}22`, borderColor: `${labelColor}3D` }
      : {
          backgroundColor: solidColor,
          borderColor: darkenHex(solidColor, AGENT_MARK_BORDER_DARKEN),
        };
  return (
    <View
      testID={testID}
      style={[
        styles.agentMark,
        size === 'sm' ? styles.agentMarkSm : null,
        size === 'lg' ? styles.agentMarkLg : null,
        tileStyle,
      ]}
    >
      {brand === null ? (
        <Text
          style={[
            styles.agentMarkText,
            size === 'lg' ? styles.agentMarkTextLg : null,
            { color: labelColor },
          ]}
        >
          {agentMarkLabel(agentId)}
        </Text>
      ) : (
        <BrandGlyph
          icon={brand}
          size={Math.round(MARK_SIZES[size] * 0.62)}
          color={glyphColor}
        />
      )}
    </View>
  );
}

export function ProviderMark({
  providerId,
  name,
  presetId,
  size = 'md',
}: {
  providerId: string;
  name: string;
  presetId?: string;
  size?: 'sm' | 'md' | 'lg';
}): React.ReactElement {
  const { styles, colors } = useTheme();
  const brand = providerBrand({ presetId, providerId });
  const color = brand?.color ?? colors.text;
  return (
    <View
      style={[
        styles.agentMark,
        size === 'sm' ? styles.agentMarkSm : null,
        size === 'lg' ? styles.agentMarkLg : null,
        { backgroundColor: `${color}22`, borderColor: `${color}3D` },
      ]}
    >
      {brand === null ? (
        <Text
          style={[
            styles.agentMarkText,
            size === 'lg' ? styles.agentMarkTextLg : null,
            { color },
          ]}
        >
          {projectInitials(name)}
        </Text>
      ) : (
        <BrandGlyph
          icon={brand}
          size={Math.round(MARK_SIZES[size] * 0.62)}
          color={color}
        />
      )}
    </View>
  );
}

export function ProjectMark({
  name,
  size = 'md',
}: {
  id: string;
  name: string;
  size?: 'sm' | 'md';
}): React.ReactElement {
  const { styles, colors } = useTheme();
  const color = colors.text2;
  return (
    <View
      style={[
        styles.projectMark,
        size === 'sm' ? styles.projectMarkSm : null,
        { backgroundColor: `${color}22`, borderColor: `${color}38` },
      ]}
    >
      <Text style={[styles.projectMarkText, size === 'sm' ? styles.projectMarkTextSm : null, { color }]}>
        {projectInitials(name)}
      </Text>
    </View>
  );
}

export function Tag({
  children,
  tone = 'default',
  testID,
}: {
  children: React.ReactNode;
  tone?: 'default' | 'accent' | 'ok' | 'warn';
  testID?: string;
}): React.ReactElement {
  const { styles } = useTheme();
  return (
    <View
      testID={testID}
      style={[
        styles.tag,
        tone === 'accent' ? styles.tagAccent : null,
        tone === 'ok' ? styles.tagOk : null,
        tone === 'warn' ? styles.tagWarn : null,
      ]}
    >
      <Text
        style={[
          styles.tagText,
          tone === 'accent' ? styles.tagAccentText : null,
          tone === 'ok' ? styles.tagOkText : null,
          tone === 'warn' ? styles.tagWarnText : null,
        ]}
      >
        {children}
      </Text>
    </View>
  );
}

export function StatusChip({ status }: { status: MobileSessionStatus | string }): React.ReactElement {
  const { styles } = useTheme();
  const m = useMessages();
  const normalized = String(status);
  const tone =
    normalized === 'running'
      ? styles.statusChipOkText
      : normalized === 'pending'
        ? styles.statusChipPendingText
        : normalized === 'completed'
          ? styles.statusChipCompletedText
          : styles.statusChipEndedText;
  return (
    <View style={styles.statusChipCompact}>
      <View
        style={[
          styles.dot,
          normalized === 'running'
            ? styles.dotRunning
            : normalized === 'pending'
              ? styles.dotPending
              : normalized === 'completed'
                ? styles.dotCompleted
                : styles.dotEnded,
        ]}
      />
      <Text style={[styles.statusChipCompactText, tone]}>
        {sessionStatusLabel(normalized as MobileSessionStatus, m)}
      </Text>
    </View>
  );
}

export interface SegmentItem {
  key: string;
  label: string;
  count?: number;
  testID?: string;
}export function SegmentedTabs({
  items,
  active,
  onChange,
}: {
  items: SegmentItem[];
  active: string;
  onChange(key: string): void;
}): React.ReactElement {
  const { styles } = useTheme();
  return (
    <View style={styles.segmented}>
      {items.map((item) => {
        const selected = active === item.key;
        return (
          <Pressable
            key={item.key}
            testID={item.testID}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            style={[styles.segmentTab, selected ? styles.segmentTabActive : null]}
            onPress={() => onChange(item.key)}
          >
            <Text style={[styles.segmentText, selected ? styles.segmentTextActive : null]}>
              {item.label}
            </Text>
            {item.count !== undefined && (
              <Text
                style={[
                  styles.segmentCount,
                  selected ? styles.segmentCountActive : null,
                ]}
              >
                {item.count}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

export function SettingsCard({ children }: { children: React.ReactNode }): React.ReactElement {
  const { styles } = useTheme();
  return <View style={styles.settingCard}>{children}</View>;
}

export function SettingRow({
  label,
  desc,
  children,
  last,
  testID,
}: {
  label: string;
  desc?: string;
  children: React.ReactNode;
  last?: boolean;
  testID?: string;
}): React.ReactElement {
  const { styles } = useTheme();
  return (
    <View
      testID={testID}
      style={[styles.settingRow, last === true ? styles.settingRowLast : null]}
    >
      <View style={styles.settingMain}>
        <Text style={styles.settingLabel}>{label}</Text>
        {desc !== undefined && <Text style={styles.settingDesc}>{desc}</Text>}
      </View>
      <View style={styles.settingControl}>{children}</View>
    </View>
  );
}

export function Switch({
  value,
  onPress,
  testID,
}: {
  value: boolean;
  onPress(): void;
  testID?: string;
}): React.ReactElement {
  const { styles } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      style={[styles.switchTrack, value ? styles.switchTrackOn : null]}
      onPress={onPress}
    >
      <View style={[styles.switchThumb, value ? styles.switchThumbOn : null]} />
    </Pressable>
  );
}

export function EmptyState({
  title,
  desc,
}: {
  title: string;
  desc?: string;
}): React.ReactElement {
  const { styles } = useTheme();
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}>
        <Text style={styles.emptyIconText}>◇</Text>
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {desc !== undefined && <Text style={styles.emptyText}>{desc}</Text>}
    </View>
  );
}

export function LoadingState({
  label,
  testID,
}: {
  label?: string;
  testID?: string;
}): React.ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  return (
    <View style={styles.loadingState} testID={testID}>
      <View style={styles.emptyIcon}>
        <Spinner size={18} color={colors.accent} />
      </View>
      <Text style={styles.emptyTitle}>{label ?? m.common.loading}</Text>
    </View>
  );
}

