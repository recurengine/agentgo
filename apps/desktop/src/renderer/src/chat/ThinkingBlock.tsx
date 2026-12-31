import { memo } from 'react';
import type { ReactNode } from 'react';
import type { ReasoningItem } from '@agentgo/core/transcript';
import type { TranscriptLabels } from './labels.js';
import { useItemExpansion } from './transcript-expansion.js';
import { PreText } from './PreText.js';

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

export const ThinkingBlock = memo(function ThinkingBlock({
  item,
  labels,
}: {
  item: ReasoningItem;
  labels: TranscriptLabels;
}) {
  const { expanded, toggle } = useItemExpansion(item.id);
  const text = item.text ?? item.content.join('\n');
  return (
    <div className="transcript-thinking">
      <div className="transcript-thinking-head-row">
        <span className="transcript-marker">✻</span>
        <button
          type="button"
          className="transcript-thinking-head"
          data-testid={`thinking-${item.id}`}
          aria-expanded={expanded}
          onClick={toggle}
        >
          <span>{labels.thinking}</span>
          <span className="transcript-caret" aria-hidden="true">
            {expanded ? '▾' : '▸'}
          </span>
        </button>
      </div>
      {expanded && (
        <div className="transcript-thinking-body">
          {item.summary.length > 0 && (
            <Section label={labels.summary}>
              <PreText text={item.summary.join('\n')} />
            </Section>
          )}
          {item.content.length > 0 && (
            <Section label={labels.content}>
              <PreText text={item.content.join('\n')} />
            </Section>
          )}
          {item.text !== undefined && item.text.length > 0 && (
            <div className="transcript-section">
              <PreText text={item.text} />
            </div>
          )}
          {text.length === 0 && item.encrypted === undefined && (
            <div className="transcript-section">
              <PreText text={labels.encrypted} />
            </div>
          )}
          {item.signature !== undefined && (
            <Section label={labels.signature} testId="thinking-signature">
              <PreText text={item.signature} />
            </Section>
          )}
          {item.encrypted !== undefined && (
            <Section label={labels.encrypted} testId="thinking-encrypted">
              <PreText text={item.encrypted} />
            </Section>
          )}
          {item.raw !== undefined && (
            <Section label={labels.raw} testId="thinking-raw">
              <PreText text={prettyJson(item.raw)} />
            </Section>
          )}
        </div>
      )}
    </div>
  );
});
