import { memo } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { ProcessGroup, TurnSummary } from '@agentgo/core/transcript';
import {
  fillTemplate,
  processGroupSummary,
  sameItemReferences,
  toolActivityState,
} from '@agentgo/core/transcript';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { TranscriptItemView } from './TranscriptItem.js';
import { groupActivityPreview } from './group-activity-preview.js';
import { useItemExpansion } from './transcript-expansion.js';

function sameGroup(
  prev: {
    group: ProcessGroup;
    turnStatus?: TurnSummary['status'] | undefined;
    onOpenLocalPath?: ((path: string) => void) | undefined;
  },
  next: {
    group: ProcessGroup;
    turnStatus?: TurnSummary['status'] | undefined;
    onOpenLocalPath?: ((path: string) => void) | undefined;
  },
): boolean {
  return (
    prev.turnStatus === next.turnStatus &&
    prev.onOpenLocalPath === next.onOpenLocalPath &&
    prev.group.id === next.group.id &&
    sameItemReferences(prev.group.items, next.group.items)
  );
}

export const ProcessGroupBlock = memo(function ProcessGroupBlock({
  group,
  turnStatus,
  onOpenLocalPath,
}: {
  group: ProcessGroup;
  turnStatus?: TurnSummary['status'] | undefined;
  onOpenLocalPath?: ((path: string) => void) | undefined;
}) {
  const { styles } = useTheme();
  const m = useMessages();
  const { expanded, toggle } = useItemExpansion(group.id);
  const failed = group.failedCount > 0;
  const toolItems = group.items.filter((item) => item.type === 'toolCall');
  const activity = toolActivityState(toolItems, turnStatus, m.chat);
  const running = activity.running || group.runningCount > 0;
  const header = activity.running ? activity.runningTitle : undefined;
  const preview = !expanded && running ? groupActivityPreview(activity) : undefined;
  return (
    <View style={styles.transcriptTool}>
      <View style={styles.transcriptGroupHeadRow}>
        <Pressable
          style={styles.transcriptGroupHead}
          testID={`process-group-${group.id}`}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={toggle}
        >
          <View style={styles.transcriptGroupLeading} testID={`group-leading-${group.id}`}>
            {running && <Text style={styles.transcriptGroupRunning}>✻</Text>}
          </View>
          <Text style={[styles.transcriptToolName, styles.transcriptGroupName]} numberOfLines={1}>
            {header ?? processGroupSummary(group, m.chat)}
          </Text>
          <View style={styles.transcriptToolStats}>
            {failed && (
              <Text style={styles.transcriptStatusError}>
                {fillTemplate(m.chat.groupProcessFailed, { n: group.failedCount })}
              </Text>
            )}
            <Text style={styles.transcriptCaret}>{expanded ? '▾' : '▸'}</Text>
          </View>
        </Pressable>
      </View>
      {preview !== undefined && (
        <View style={styles.transcriptGroupPreview} testID={`process-group-preview-${group.id}`}>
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
        <View style={styles.transcriptGroupItems} testID={`process-group-items-${group.id}`}>
          {group.items.map((item) => (
            <TranscriptItemView
              key={item.id}
              item={item}
              turnStatus={turnStatus}
              onOpenLocalPath={onOpenLocalPath}
            />
          ))}
        </View>
      )}
    </View>
  );
}, sameGroup);
