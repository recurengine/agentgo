import { memo } from 'react';
import type { ToolCallGroup, TurnSummary } from '@agentgo/core/transcript';
import {
  sameItemReferences,
  toolActivityState,
  toolGroupSummary,
} from '@agentgo/core/transcript';
import { ToolCallBlock } from './ToolCallBlock.js';
import type { TranscriptLabels } from './labels.js';
import { groupActivityPreview } from './group-activity-preview.js';
import { useItemExpansion } from './transcript-expansion.js';

function sameGroupItems(
  prev: { group: ToolCallGroup; labels: TranscriptLabels; turnStatus?: TurnSummary['status'] | undefined },
  next: { group: ToolCallGroup; labels: TranscriptLabels; turnStatus?: TurnSummary['status'] | undefined },
): boolean {
  return (
    prev.labels === next.labels &&
    prev.turnStatus === next.turnStatus &&
    prev.group.id === next.group.id &&
    prev.group.type === next.group.type &&
    prev.group.server === next.group.server &&
    sameItemReferences(prev.group.items, next.group.items)
  );
}

export const ToolGroupBlock = memo(function ToolGroupBlock({
  group,
  labels,
  turnStatus,
}: {
  group: ToolCallGroup;
  labels: TranscriptLabels;
  turnStatus?: TurnSummary['status'] | undefined;
}) {
  const { expanded, toggle } = useItemExpansion(group.id);
  const activity = toolActivityState(group.items, turnStatus, labels);
  const header = activity.running ? activity.runningTitle : undefined;
  const preview = !expanded && activity.running ? groupActivityPreview(activity) : undefined;
  return (
    <div className="transcript-group">
      <div className="transcript-group-head-row">
        <button
          type="button"
          className="transcript-tool-head transcript-group-head"
          data-testid={`tool-group-${group.id}`}
          aria-expanded={expanded}
          onClick={toggle}
        >
          <span className="transcript-group-leading" aria-hidden="true">
            {activity.running && <span className="transcript-group-running">✻</span>}
          </span>
          <span className="transcript-tool-name">
            {header ?? toolGroupSummary(group, labels)}
          </span>
          <span className="transcript-tool-stats">
            <span className="transcript-caret" aria-hidden="true">
              {expanded ? '▾' : '▸'}
            </span>
          </span>
        </button>
      </div>
      {preview !== undefined && (
        <div
          className={
            preview.isError
              ? 'transcript-group-preview is-error'
              : 'transcript-group-preview'
          }
          data-testid={`tool-group-preview-${group.id}`}
        >
          <span className="transcript-group-preview-prefix">{preview.prefix}</span>
          <span className="transcript-group-preview-text">{preview.text}</span>
        </div>
      )}
      {expanded && (
        <div className="transcript-group-items" data-testid={`tool-group-items-${group.id}`}>
          {group.items.map((item) => (
            <ToolCallBlock key={item.id} item={item} labels={labels} turnStatus={turnStatus} />
          ))}
        </div>
      )}
    </div>
  );
}, sameGroupItems);
