import { useEffect, useState } from 'react';
import {
  fillTemplate,
  formatTokenCount,
  planApprovalOptionLabel,
  planApprovalStatusText,
  type PlanApprovalCard,
  type PlanApprovalOptionView,
} from '@agentgo/core/transcript';
import { MarkdownView } from './Markdown.js';
import type { TranscriptLabels } from './labels.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { displayError, localizedErrorInfo, type ErrorInfo } from '../lib/errors.js';

export function PlanApprovalCardView({
  approval,
  labels,
  onRespond,
}: {
  approval: PlanApprovalCard;
  labels: TranscriptLabels;
  onRespond: (optionId: string, feedback: string) => Promise<void>;
}) {
  const [feedback, setFeedback] = useState('');
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | ErrorInfo | null>(null);
  const resolved = approval.status !== 'pending';
  const feedbackOption = approval.options.find((option) => option.kind === 'feedback');
  const showContextUsage =
    approval.contextUsage !== null &&
    approval.options.some((option) => option.showContextUsage === true);
  const resolvedText = planApprovalStatusText(approval, labels);

  useEffect(() => {
    setFeedback('');
    setFeedbackOpen(false);
    setPending(null);
    setError(null);
  }, [approval.approvalId]);

  const choose = async (option: PlanApprovalOptionView): Promise<void> => {
    if (resolved || pending !== null) return;
    if (option.kind === 'feedback' && feedback.trim().length === 0) {
      setError(localizedErrorInfo(labels.planFeedbackPlaceholder));
      return;
    }
    setError(null);
    setPending(option.id);
    try {
      await onRespond(option.id, option.kind === 'feedback' ? feedback : '');
    } catch (caught) {
      setError(displayError(caught, labels.planError));
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="plan-approval" data-testid="plan-approval-card">
      <section className="plan-approval-document" data-testid="plan-approval-document">
        <strong className="plan-approval-title">{labels.planTitle}</strong>
        <div className="plan-approval-body" data-testid="plan-approval-body">
          <MarkdownView text={approval.plan} testId="plan-approval-markdown" />
        </div>
        {showContextUsage && approval.contextUsage !== null && (
          <div className="plan-approval-usage" data-testid="plan-approval-usage">
            {fillTemplate(labels.planContextUsage, {
              used: formatTokenCount(approval.contextUsage.usedTokens),
              window: formatTokenCount(approval.contextUsage.windowTokens),
            })}
          </div>
        )}
      </section>
      <section className="plan-approval-actions" data-testid="plan-approval-actions">
        {!resolved && (
          <>
            <div className="plan-approval-prompt">{labels.planPrompt}</div>
            <div className="plan-approval-options" data-testid="plan-approval-options">
              {approval.options.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={
                    option.kind === 'feedback' && feedbackOpen ? 'is-active' : undefined
                  }
                  data-testid={`plan-option-${option.id}`}
                  disabled={pending !== null}
                  onClick={() => {
                    if (option.kind === 'feedback') {
                      setError(null);
                      setFeedbackOpen(true);
                      return;
                    }
                    void choose(option);
                  }}
                >
                  {planApprovalOptionLabel(option, labels)}
                </button>
              ))}
            </div>
            {feedbackOpen && feedbackOption !== undefined && (
              <div className="plan-approval-feedback">
                <textarea
                  data-testid="plan-feedback-input"
                  value={feedback}
                  placeholder={labels.planFeedbackPlaceholder}
                  disabled={pending !== null}
                  onChange={(event) => setFeedback(event.target.value)}
                />
                <button
                  type="button"
                  data-testid="plan-feedback-submit"
                  disabled={pending !== null}
                  onClick={() => void choose(feedbackOption)}
                >
                  {pending === feedbackOption.id
                    ? labels.planProcessing
                    : labels.planSubmitFeedback}
                </button>
              </div>
            )}
          </>
        )}
        {resolved && resolvedText !== null && (
          <div className="plan-approval-status" data-testid="plan-approval-status">
            {resolvedText}
          </div>
        )}
        {resolved && approval.feedback !== undefined && approval.feedback.length > 0 && (
          <div className="plan-approval-feedback-text" data-testid="plan-feedback-text">
            {approval.feedback}
          </div>
        )}
        {error !== null && (
          <ErrorNotice
            error={error}
            testID="plan-approval-error"
            variant="compact"
            className="feature-error"
          />
        )}
      </section>
    </div>
  );
}
