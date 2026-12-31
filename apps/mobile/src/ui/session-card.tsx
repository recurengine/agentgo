import { Pressable, Text, View } from 'react-native';
import type { MobileSession } from '@agentgo/core/mobile';
import { useMessages } from './i18n.js';
import { NavIcon } from './icons.js';
import { AgentMark } from './kit.js';
import { useTheme } from './theme.js';

export interface SessionCardProps {
  agentId: string;
  title: string;
  /** 主列表为项目名，项目详情为 agentId；不传则只显示时间。 */
  metaLabel?: string | undefined;
  /** 主列表为工作区当前分支名；不传或为空时不显示。 */
  branchLabel?: string | undefined;
  /** 携带时用分支名背景色表达 Git 工作区状态。 */
  gitStatus?: MobileSession['gitStatus'] | undefined;
  time: string;
  /** 项目详情传入 <StatusChip />；主列表不传。 */
  trailing?: React.ReactNode;
  /** 非最后一行显示与下一行之间的分隔线。 */
  showDivider?: boolean;
  /** 仅用于读屏，不改变可见内容。 */
  statusAccessibilityLabel?: string | undefined;
  testID?: string;
  onPress(): void;
  onLongPress?: (() => void) | undefined;
}

/** 会话列表行：主列表与项目详情共用，可见内容分别由调用方决定。 */
export function SessionCard({
  agentId,
  title,
  metaLabel,
  branchLabel,
  gitStatus,
  time,
  trailing,
  showDivider = false,
  statusAccessibilityLabel,
  testID,
  onPress,
  onLongPress,
}: SessionCardProps): React.ReactElement {
  const m = useMessages();
  const { styles } = useTheme();
  const branchStatusStyle =
    gitStatus === undefined
      ? null
      : gitStatus.state === 'uncommitted'
        ? styles.sessionCardBranchUncommitted
        : styles.sessionCardBranchUnmerged;
  const accessibilityLabel = [
    title,
    metaLabel,
    branchLabel,
    time,
    statusAccessibilityLabel,
  ]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join('，');
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={onLongPress === undefined ? undefined : m.mobile.sessionCard.longPressHint}
      style={({ pressed }) => [
        styles.sessionCard,
        showDivider ? styles.sessionCardDivider : null,
        pressed ? styles.sessionCardPressed : null,
      ]}
      onPress={onPress}
      onLongPress={onLongPress}
    >
      <AgentMark
        agentId={agentId}
        size="md"
        testID={testID === undefined ? undefined : `agent-mark-${testID}`}
      />
      <View style={styles.sessionCardMain}>
        <Text style={styles.sessionCardTitle} numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.sessionCardSub}>
          {metaLabel !== undefined && (
            <Text style={styles.sessionCardMeta} numberOfLines={1}>
              {metaLabel}
            </Text>
          )}
          {branchLabel !== undefined && branchLabel.length > 0 && (
            <>
              {metaLabel !== undefined && <Text style={styles.sessionCardSep}>·</Text>}
              <Text
                style={[
                  styles.sessionCardMeta,
                  branchStatusStyle === null ? null : styles.sessionCardBranchChip,
                  branchStatusStyle,
                ]}
                numberOfLines={1}
              >
                {branchLabel}
              </Text>
            </>
          )}
          <Text style={styles.sessionCardTime}>{time}</Text>
        </View>
      </View>
      {trailing !== undefined && (
        <View style={styles.sessionCardTrailing}>{trailing}</View>
      )}
    </Pressable>
  );
}

export interface SessionGroupHeaderProps {
  label: string;
  count: number;
  testID?: string;
}

/** 会话列表分组头：只保留分组名和数量，状态由分组本身表达。 */
export function SessionGroupHeader({
  label,
  count,
  testID,
}: SessionGroupHeaderProps): React.ReactElement {
  const { styles } = useTheme();
  return (
    <View
      style={styles.sessionGroupHead}
      testID={testID}
      accessibilityRole="header"
    >
      <Text style={styles.sessionGroupText}>{label}</Text>
      <Text style={styles.sessionGroupCountText}>{count}</Text>
    </View>
  );
}

const SKELETON_ROWS = ['one', 'two', 'three'] as const;

/** 首次加载：静态骨架，与真实卡片保持同一几何。 */
export function SessionListSkeleton(): React.ReactElement {
  const { styles } = useTheme();
  const m = useMessages();
  return (
    <View
      testID="sessions-loading"
      style={styles.sessionSkeletonList}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={m.mobile.sessionCard.loadingSessions}
    >
      <View style={styles.sessionSkeletonGroup} />
      {SKELETON_ROWS.map((row) => (
        <View key={row} style={styles.sessionSkeletonCard}>
          <View style={styles.sessionSkeletonMark} />
          <View style={styles.sessionSkeletonMain}>
            <View style={[styles.sessionSkeletonLine, styles.sessionSkeletonTitle]} />
            <View style={[styles.sessionSkeletonLine, styles.sessionSkeletonSub]} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** 会话空态：图标、标题与说明在列表区域垂直居中。 */
export function SessionEmptyState({
  title,
  desc,
}: {
  title: string;
  desc?: string | undefined;
}): React.ReactElement {
  const { styles, colors } = useTheme();
  return (
    <View style={styles.sessionEmpty}>
      <View style={styles.sessionEmptyIcon} accessible={false}>
        <NavIcon name="message-square" size={22} color={colors.accent} />
      </View>
      <Text style={styles.sessionEmptyTitle}>{title}</Text>
      {desc !== undefined && <Text style={styles.sessionEmptyText}>{desc}</Text>}
    </View>
  );
}
