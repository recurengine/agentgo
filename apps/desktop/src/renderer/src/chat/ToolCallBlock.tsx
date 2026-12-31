import { useMemo, type ReactNode, memo } from 'react';
import type { ToolCallItem, TurnSummary } from '@agentgo/core/transcript';
import {
  displayPath,
  itemStatusLabel,
  fillTemplate,
  summaryText,
  toolActivityTitle,
  toolCallPreviewView,
  toolCallView,
} from '@agentgo/core/transcript';
import type { TranscriptLabels } from './labels.js';
import { PreText } from './PreText.js';
import { useItemExpansion, useItemFlag } from './transcript-expansion.js';

import { prettyJson } from '@agentgo/core/json';
function Section({
  label,
  testId,
  children,
}: {
  label: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div className="transcript-section" data-testid={testId}>
      <span className="transcript-section-label">{label}</span>
      {children}
    </div>
  );
}

export const ToolCallBlock = memo(function ToolCallBlock({
  item,
  labels,
  turnStatus,
}: {
  item: ToolCallItem;
  labels: TranscriptLabels;
  turnStatus?: TurnSummary['status'] | undefined;
}) {
  const { expanded, toggle } = useItemExpansion(item.id);
  const oversizedDiff = useItemFlag(item.id, 'diff');
  const preview = useMemo(
    () => toolCallPreviewView(item, turnStatus, { columns: 80 }),
    [item, turnStatus],
  );
  const full = useMemo(
    () => (expanded ? toolCallView(item, turnStatus, { columns: 80 }) : null),
    [expanded, item, turnStatus],
  );
  const summary = summaryText(preview.summary, labels);
  const label = itemStatusLabel(preview.status, labels);
  const isError = preview.status === 'failed' || preview.isError;
  const running = preview.status === 'inProgress';
  const hasPreview = summary !== undefined || preview.previewLines.length > 0;
  const showMore = !expanded && preview.hasDetails;
  const moreLabel =
    preview.previewLines.length > 0 && preview.hiddenLineCount > 0
      ? fillTemplate(labels.moreLines, { n: preview.hiddenLineCount })
      : labels.expand;
  const outputText =
    full === null
      ? undefined
      : full.fullText ?? (item.result === undefined ? undefined : prettyJson(item.result));
  const activityTitle = toolActivityTitle(preview, labels);
  const details = full !== null ? (
        <div className="transcript-tool-details">
          {full.diffFiles.length > 0 && (
            <Section label={labels.diff} testId={`tool-diff-${item.id}`}>
              {full.diffOversized === true && !oversizedDiff.value ? (
                <div className="transcript-diff-notice" data-testid={`tool-diff-gate-${item.id}`}>
                  <span>{fillTemplate(labels.diffHidden, { n: full.diffHiddenLineCount ?? 0 })}</span>
                  <button
                    type="button"
                    className="transcript-more"
                    data-testid={`diff-show-all-${item.id}`}
                    onClick={() => oversizedDiff.setValue(true)}
                  >
                    {labels.diffShowAll}
                  </button>
                </div>
              ) : (
                <div className="transcript-diff">
                  {full.diffFiles.map((file, fileIndex) => (
                    <div key={fileIndex} className="transcript-diff-file">
                      {file.path !== undefined && (
                        <div className="transcript-diff-path">
                          <span>{displayPath(file.path)}</span>
                          <span className="transcript-diff-counts">
                            <span className="transcript-stat-add">+{file.additions}</span>
                            <span className="transcript-stat-del">−{file.removals}</span>
                          </span>
                        </div>
                      )}
                      {file.lines.map((line, lineIndex) => (
                        <div
                          key={lineIndex}
                          className={`transcript-diff-line transcript-diff-${line.kind}`}
                        >
                          {line.text}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </Section>
          )}
          {full.subagent !== undefined && (
            <>
              {full.subagent.prompt !== undefined && (
                <Section label={labels.subagentPrompt} testId={`tool-subagent-prompt-${item.id}`}>
                  <PreText text={full.subagent.prompt} />
                </Section>
              )}
              {full.subagent.messages.length > 0 && (
                <Section
                  label={labels.subagentActivity}
                  testId={`tool-subagent-activity-${item.id}`}
                >
                  <div className="transcript-subagent-activity">
                    {full.subagent.messages.map((message) => (
                      <PreText
                        key={message.id}
                        text={message.text}
                        className={
                          message.type === 'thinking'
                            ? 'transcript-pre transcript-subagent-thinking'
                            : 'transcript-pre transcript-subagent-text'
                        }
                      />
                    ))}
                  </div>
                </Section>
              )}
              {full.subagent.resultText !== undefined && (
                <Section label={labels.subagentResult} testId={`tool-subagent-result-${item.id}`}>
                  <PreText text={full.subagent.resultText} />
                </Section>
              )}
            </>
          )}
          {full.subagent === undefined && outputText !== undefined && outputText.length > 0 && (
            <Section label={labels.output} testId="tool-output">
              <PreText text={outputText} />
            </Section>
          )}
          {full.inputText.length > 0 && (
            <Section label={labels.input} testId="tool-input">
              <PreText text={full.inputText} />
            </Section>
          )}
          {full.exitCode !== undefined && (
            <Section label={labels.exitCode} testId="tool-exit-code">
              <span
                className={
                  full.exitCode === 0 ? 'tag tag-ok' : 'tag tag-danger'
                }
              >
                {full.exitCode}
              </span>
            </Section>
          )}
          {full.rawText !== undefined && (
            <Section label={labels.raw} testId="tool-raw">
              <PreText text={full.rawText} />
            </Section>
          )}
        </div>
  ) : null;

  if (running) {
    return (
      <div className="transcript-tool transcript-tool-activity">
        <button
          type="button"
          className="transcript-activity-head"
          data-testid={`tool-${item.id}`}
          aria-expanded={expanded}
          onClick={toggle}
        >
          <span className="transcript-activity-title">{activityTitle}</span>
        </button>
        {preview.command !== undefined && (
          <div
            className="transcript-activity-command"
            data-testid={`tool-command-${item.id}`}
            title={preview.command}
          >
            <span className="transcript-activity-command-prefix">{'└ $ '}</span>
            <span className="transcript-activity-command-text">{preview.command}</span>
          </div>
        )}
        {details}
      </div>
    );
  }

  return (
    <div className={isError ? 'transcript-tool is-error' : 'transcript-tool'}>
      <div className="transcript-tool-head-row">
        <span className="transcript-marker">⏺</span>
        <button
          type="button"
          className="transcript-tool-head"
          data-testid={`tool-${item.id}`}
          aria-expanded={expanded}
          onClick={toggle}
        >
          <span className="transcript-tool-name">{preview.name}</span>
          {preview.detail !== undefined && (
            <span className="transcript-tool-detail">({preview.detail})</span>
          )}
          <span className="transcript-tool-stats">
            {preview.additions !== undefined && (
              <span className="transcript-stat-add">+{preview.additions}</span>
            )}
            {preview.removals !== undefined && (
              <span className="transcript-stat-del">−{preview.removals}</span>
            )}
            {label !== undefined && (
              <span className={isError ? 'transcript-status is-error' : 'transcript-status'}>
                {label}
              </span>
            )}
            <span className="transcript-caret" aria-hidden="true">
              {expanded ? '▾' : '▸'}
            </span>
          </span>
        </button>
      </div>

      {!expanded && (
        <div className="transcript-tool-result" data-testid={`tool-preview-${item.id}`}>
          <span className="transcript-branch">⎿</span>
          <div className={isError ? 'transcript-tool-result-body is-error' : 'transcript-tool-result-body'}>
            {summary !== undefined && <div className="transcript-tool-summary">{summary}</div>}
            {preview.previewLines.map((line, index) => (
              <div
                key={index}
                className={`transcript-preview-line transcript-diff-${line.kind}`}
              >
                {line.text}
              </div>
            ))}
            {!hasPreview && (
              <div className="transcript-tool-summary">
                {label ?? labels.completed}
              </div>
            )}
            {showMore && (
              <button
                type="button"
                className="transcript-more"
                data-testid={`tool-more-${item.id}`}
                onClick={toggle}
              >
                {moreLabel}
              </button>
            )}
          </div>
        </div>
      )}

      {details}
    </div>
  );
});
