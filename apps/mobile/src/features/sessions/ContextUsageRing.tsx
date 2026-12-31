import { useState } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import {
  contextUsageLevel,
  contextUsagePercent,
  fillTemplate,
  formatTokenCount,
  type ContextWindowUsage,
} from '@agentgo/core/transcript';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';

const RADIUS = 9;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function ContextUsageRing({
  usage,
  modelLabel,
}: {
  usage: ContextWindowUsage | null;
  modelLabel: string;
}) {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  if (usage === null) return null;
  const percent = contextUsagePercent(usage);
  const level = contextUsageLevel(percent);
  const arc = (CIRCUMFERENCE * percent) / 100;
  const overflow = usage.usedTokens > usage.windowTokens;
  const arcColor =
    level === 'danger' ? colors.danger : level === 'warning' ? colors.warn : colors.accent;

  return (
    <>
      <Pressable
        testID="context-usage-ring"
        accessibilityRole="button"
        accessibilityLabel={`${m.chat.contextUsage}: ${percent}%`}
        hitSlop={6}
        style={styles.sessionContextUsageButton}
        onPress={() => setOpen(true)}
      >
        <Svg width={20} height={20} viewBox="0 0 24 24">
          <Circle
            cx={12}
            cy={12}
            r={RADIUS}
            fill="none"
            stroke={colors.border}
            strokeWidth={2.5}
          />
          <Circle
            cx={12}
            cy={12}
            r={RADIUS}
            fill="none"
            stroke={arcColor}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeDasharray={`${arc} ${CIRCUMFERENCE - arc}`}
            rotation={-90}
            origin="12, 12"
          />
        </Svg>
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <Pressable
          testID="context-usage-backdrop"
          style={styles.sessionContextUsageBackdrop}
          onPress={() => setOpen(false)}
        >
          <View
            testID="context-usage-details"
            style={styles.sessionContextUsagePanel}
            onStartShouldSetResponder={() => true}
          >
            <Text style={styles.sessionContextUsageTitle}>
              {m.chat.contextUsage} · {percent}%
            </Text>
            <Text style={styles.sessionContextUsageText}>
              {fillTemplate(m.chat.contextUsageUsed, {
                used: formatTokenCount(usage.usedTokens),
                window: formatTokenCount(usage.windowTokens),
              })}
            </Text>
            <Text style={styles.sessionContextUsageText}>
              {fillTemplate(m.chat.contextUsageRemaining, {
                remaining: formatTokenCount(
                  Math.max(0, usage.windowTokens - usage.usedTokens),
                ),
              })}
            </Text>
            <Text style={styles.sessionContextUsageText}>
              {m.chat.contextUsageModel}: {modelLabel}
            </Text>
            {(percent >= 85 || overflow) && (
              <Text style={styles.sessionContextUsageHint}>
                {overflow
                  ? m.chat.contextUsageOverflow
                  : m.chat.contextUsageCompactHint}
              </Text>
            )}
            <Pressable
              accessibilityRole="button"
              style={styles.sessionContextUsageClose}
              onPress={() => setOpen(false)}
            >
              <Text style={styles.sessionContextUsageCloseText}>
                {m.chat.attachments.close}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}
