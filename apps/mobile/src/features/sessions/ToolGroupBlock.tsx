import { memo } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { ToolCallGroup, TurnSummary } from '@agentgo/core/transcript';
import {
  sameItemReferences,
  toolActivityState,
  toolGroupSummary,
} from '@agentgo/core/transcript';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { ToolBlock } from './TranscriptItem.js';
import { groupActivityPreview } from './group-activity-preview.js';
import { useItemExpansion } from './transcript-expansion.js';

function sameGroup(
  prev: { group: ToolCallGroup; turnStatus?: TurnSummary['status'] | undefined },
  next: { group: ToolCallGroup; turnStatus?: TurnSummary['status'] | undefined },
): boolean {
  return (
    prev.turnStatus === next.turnStatus &&
    prev.group.id === next.group.id &&
    prev.group.type === next.group.type &&
    prev.group.server === next.group.server &&
    sameItemReferences(prev.group.items, next.group.items)
  );
}

export const ToolGroupBlock = memo(function ToolGroupBlock({
  group,
  turnStatus,
}: {
  group: ToolCallGroup;
  turnStatus?: TurnSummary['status'] | undefined;
}) {
  const { styles } = useTheme();
  const m = useMessages();
  const { expanded, toggle } = useItemExpansion(group.id);
  const activity = toolActivityState(group.items, turnStatus, m.chat);
  const header = activity.running ? activity.runningTitle : undefined;
  const preview = !expanded && activity.running ? groupActivityPreview(activity) : undefined;
  return (
    <View style={styles.transcriptTool}>
      <View style={styles.transcriptGroupHeadRow}>
        <Pressable
          style={styles.transcriptGroupHead}
          testID={`tool-group-${group.id}`}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={toggle}
        >
          <View style={styles.transcriptGroupLeading} testID={`group-leading-${group.id}`}>
            {activity.running && <Text style={styles.transcriptGroupRunning}>✻</Text>}
          </View>
          <Text style={[styles.transcriptToolName, styles.transcriptGroupName]} numberOfLines={1}>
            {header ?? toolGroupSummary(group, m.chat)}
          </Text>
          <View style={styles.transcriptToolStats}>
            <Text style={styles.transcriptCaret}>{expanded ? '▾' : '▸'}</Text>
          </View>
        </Pressable>
      </View>
      {preview !== undefined && (
        <View style={styles.transcriptGroupPreview} testID={`tool-group-preview-${group.id}`}>
          <Text style={styles.transcriptGroupPreviewPrefix}>{preview.prefix}</Text>
          <Text
            style={
              preview.isError
                ? [styles.transcriptGroupPreviewText, styles.transcriptStatusError]
                : styles.transcriptGroupPreviewText
            }
            numberOfLines={1}
          >
            {preview.text}
          </Text>
        </View>
      )}
      {expanded && (
        <View style={styles.transcriptGroupItems} testID={`tool-group-items-${group.id}`}>
          {group.items.map((item) => (
            <ToolBlock key={item.id} item={item} turnStatus={turnStatus} />
          ))}
        </View>
      )}
    </View>
  );
}, sameGroup);
