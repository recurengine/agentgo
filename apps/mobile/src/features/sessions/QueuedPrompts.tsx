import { Pressable, Text, View } from 'react-native';
import type { SessionQueuedPrompt } from '@agentgo/core/session-draft';
import { useTheme } from '../../ui/theme.js';
import { AttachmentGrid } from './AttachmentViews.js';

export interface QueuedPromptsLabels {
  pending: string;
  remove: string;
  retry: string;
  viewImage: string;
  close: string;
  loadFailed: string;
}

export function QueuedPrompts({
  prompts,
  error,
  loadAttachment,
  labels,
  onRemove,
  onRetry,
}: {
  prompts: readonly SessionQueuedPrompt[];
  error: string | null;
  loadAttachment(attachmentId: string, mimeType: string): Promise<string | undefined>;
  labels: QueuedPromptsLabels;
  onRemove(id: string): void;
  onRetry(): void;
}): React.ReactElement | null {
  const { colors } = useTheme();
  if (prompts.length === 0) return null;
  return (
    <View testID="queued-prompts" style={{ gap: 6, marginBottom: 8 }}>
      {prompts.map((prompt, index) => (
        <View
          key={prompt.id}
          testID={`queued-prompt-${prompt.id}`}
          style={{
            gap: 4,
            padding: 8,
            borderRadius: 10,
            backgroundColor: colors.surface2,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text
              testID={`queued-prompt-label-${prompt.id}`}
              style={{ flex: 1, color: colors.text2, fontSize: 11 }}
            >
              {labels.pending}
            </Text>
            <Pressable
              testID={`queued-prompt-remove-${prompt.id}`}
              accessibilityRole="button"
              accessibilityLabel={labels.remove}
              onPress={() => onRemove(prompt.id)}
            >
              <Text style={{ color: colors.text2, fontSize: 16 }}>×</Text>
            </Pressable>
          </View>
          {prompt.text.length > 0 && (
            <Text
              testID={`queued-prompt-text-${prompt.id}`}
              style={{ color: colors.text, fontSize: 14 }}
            >
              {prompt.text}
            </Text>
          )}
          {prompt.attachments.length > 0 && (
            <AttachmentGrid
              attachments={prompt.attachments}
              previewUrls={{}}
              loadAttachment={loadAttachment}
              labels={{
                viewImage: labels.viewImage,
                close: labels.close,
                loadFailed: labels.loadFailed,
              }}
            />
          )}
          {index === 0 && error !== null && (
            <View style={{ gap: 4 }}>
              <Text
                testID="queued-prompt-error"
                style={{ color: colors.danger ?? colors.text2, fontSize: 12 }}
              >
                {error}
              </Text>
              <Pressable
                testID="queued-prompt-retry"
                accessibilityRole="button"
                onPress={onRetry}
              >
                <Text style={{ color: colors.accent, fontSize: 12 }}>{labels.retry}</Text>
              </Pressable>
            </View>
          )}
        </View>
      ))}
    </View>
  );
}
