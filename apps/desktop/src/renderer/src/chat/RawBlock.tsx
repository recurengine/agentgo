import { memo } from 'react';
import type { RawTranscriptItem } from '@agentgo/core/transcript';
import type { TranscriptLabels } from './labels.js';
import { useItemExpansion } from './transcript-expansion.js';
import { PreText } from './PreText.js';

import { prettyJson } from '@agentgo/core/json';
export const RawBlock = memo(function RawBlock({
  item,
  labels,
}: {
  item: RawTranscriptItem;
  labels: TranscriptLabels;
}) {
  const { expanded, toggle } = useItemExpansion(item.id);
  return (
    <div className="transcript-raw">
      <div className="transcript-raw-head-row">
        <span className="transcript-marker">⏺</span>
        <button
          type="button"
          className="transcript-raw-head"
          data-testid={`raw-${item.id ?? 'item'}`}
          aria-expanded={expanded}
          onClick={toggle}
        >
          <span>{labels.raw}</span>
          {item.itemType !== undefined && (
            <span className="transcript-raw-type">{item.itemType}</span>
          )}
          <span className="transcript-caret" aria-hidden="true">
            {expanded ? '▾' : '▸'}
          </span>
        </button>
      </div>
      {expanded && (
        <div className="transcript-section">
          <PreText text={prettyJson(item.item)} />
        </div>
      )}
    </div>
  );
});
