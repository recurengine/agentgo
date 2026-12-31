import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { PermissionCard as PermissionCardModel } from '@agentgo/core/transcript';
import { clipVisualLines, fillTemplate } from '@agentgo/core/transcript';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';

export function PermissionCard({
  permission,
  onRespond,
}: {
  permission: PermissionCardModel;
  onRespond: (allow: boolean) => Promise<void>;
}) {
  const { styles } = useTheme();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const clipped = clipVisualLines(permission.detail, { maxLines: 8, columns: 40 });
  const lines = expanded ? permission.detail.split('\n') : clipped.lines;
  return (
    <View style={styles.permission} testID="permission-card">
      <Text style={styles.permissionTitle}>{m.chat.permissionTitle}</Text>
      <View>
        {lines.map((line, index) => (
          <Text key={index} style={styles.permissionDetail}>
            {line.length > 0 ? line : ' '}
          </Text>
        ))}
      </View>
      {clipped.hiddenLineCount > 0 && (
        <Pressable
          testID="permission-detail-toggle"
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)}
        >
          <Text style={styles.permissionDetailToggle}>
            {expanded
              ? m.chat.collapse
              : fillTemplate(m.chat.moreLines, { n: clipped.hiddenLineCount })}
          </Text>
        </Pressable>
      )}
      <View style={styles.toolbar}>
        <Pressable
          testID="perm-allow"
          accessibilityRole="button"
          style={styles.button}
          onPress={() => void onRespond(true)}
        >
          <Text style={styles.buttonText}>{m.chat.allow}</Text>
        </Pressable>
        <Pressable
          testID="perm-deny"
          accessibilityRole="button"
          style={styles.secondaryButton}
          onPress={() => void onRespond(false)}
        >
          <Text style={styles.secondaryText}>{m.chat.deny}</Text>
        </Pressable>
      </View>
    </View>
  );
}
