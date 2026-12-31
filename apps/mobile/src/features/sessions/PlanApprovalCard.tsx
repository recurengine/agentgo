import { useEffect, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import {
  fillTemplate,
  formatTokenCount,
  planApprovalOptionLabel,
  planApprovalStatusText,
  type PlanApprovalCard as PlanApprovalCardModel,
  type PlanApprovalOptionView,
} from '@agentgo/core/transcript';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { MarkdownView } from './Markdown.js';

export function PlanApprovalCard({
  approval,
  onRespond,
}: {
  approval: PlanApprovalCardModel;
  onRespond: (optionId: string, feedback: string) => Promise<void>;
}) {
  const { styles } = useTheme();
  const chat = useMessages().chat;
  const [feedback, setFeedback] = useState('');
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resolved = approval.status !== 'pending';
  const feedbackOption = approval.options.find((option) => option.kind === 'feedback');
  const showContextUsage =
    approval.contextUsage !== null &&
    approval.options.some((option) => option.showContextUsage === true);
  const resolvedText = planApprovalStatusText(approval, chat);

  useEffect(() => {
    setFeedback('');
    setFeedbackOpen(false);
    setPending(null);
    setError(null);
  }, [approval.approvalId]);

  const choose = async (option: PlanApprovalOptionView): Promise<void> => {
    if (resolved || pending !== null) return;
    if (option.kind === 'feedback' && feedback.trim().length === 0) {
      setError(chat.planFeedbackPlaceholder);
      return;
    }
    setError(null);
    setPending(option.id);
    try {
      await onRespond(option.id, option.kind === 'feedback' ? feedback : '');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : chat.planError);
    } finally {
      setPending(null);
    }
  };

  return (
    <View style={styles.planApproval} testID="plan-approval-card">
      <View style={styles.planApprovalDocument} testID="plan-approval-document">
        <Text style={styles.planApprovalTitle}>{chat.planTitle}</Text>
        <View testID="plan-approval-body">
          <MarkdownView text={approval.plan} testID="plan-approval-markdown" />
        </View>
        {showContextUsage && approval.contextUsage !== null && (
          <Text style={styles.permissionDetail} testID="plan-approval-usage">
            {fillTemplate(chat.planContextUsage, {
              used: formatTokenCount(approval.contextUsage.usedTokens),
              window: formatTokenCount(approval.contextUsage.windowTokens),
            })}
          </Text>
        )}
      </View>
      <View style={styles.planApprovalActions} testID="plan-approval-actions">
        {!resolved && <Text style={styles.planApprovalPrompt}>{chat.planPrompt}</Text>}
        {!resolved && (
          <>
            <View style={styles.planApprovalOptions} testID="plan-approval-options">
              {approval.options.map((option) => (
                <Pressable
                  key={option.id}
                  testID={`plan-option-${option.id}`}
                  accessibilityRole="button"
                  disabled={pending !== null}
                  style={styles.button}
                  onPress={() => {
                    if (option.kind === 'feedback') {
                      setError(null);
                      setFeedbackOpen(true);
                      return;
                    }
                    void choose(option);
                  }}
                >
                  <Text style={styles.buttonText}>{planApprovalOptionLabel(option, chat)}</Text>
                </Pressable>
              ))}
            </View>
          {feedbackOpen && feedbackOption !== undefined && (
            <View style={styles.planApprovalFeedback}>
              <TextInput
                testID="plan-feedback-input"
                style={styles.planApprovalInput}
                value={feedback}
                placeholder={chat.planFeedbackPlaceholder}
                placeholderTextColor={styles.planApprovalPlaceholder.color}
                editable={pending === null}
                multiline
                onChangeText={setFeedback}
              />
              <Pressable
                testID="plan-feedback-submit"
                accessibilityRole="button"
                disabled={pending !== null}
                style={styles.button}
                onPress={() => void choose(feedbackOption)}
              >
                <Text style={styles.buttonText}>
                  {pending === feedbackOption.id
                    ? chat.planProcessing
                    : chat.planSubmitFeedback}
                </Text>
              </Pressable>
            </View>
          )}
          </>
        )}
        {resolved && resolvedText !== null && (
          <Text style={styles.permissionDetail} testID="plan-approval-status">
            {resolvedText}
          </Text>
        )}
        {resolved && approval.feedback !== undefined && approval.feedback.length > 0 && (
          <Text style={styles.planApprovalFeedbackText} testID="plan-feedback-text">
            {approval.feedback}
          </Text>
        )}
        {error !== null && (
          <Text style={styles.planApprovalError} testID="plan-approval-error">
            {error}
          </Text>
        )}
      </View>
    </View>
  );
}
