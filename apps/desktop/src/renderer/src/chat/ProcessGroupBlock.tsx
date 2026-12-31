import { memo } from 'react';
import type { ProcessGroup, TurnSummary } from '@agentgo/core/transcript';
import {
  fillTemplate,
  processGroupSummary,
  sameItemReferences,
  toolActivityState,
} from '@agentgo/core/transcript';
import { TranscriptItemView } from './TranscriptItem.js';
import type { TranscriptLabels } from './labels.js';
import { groupActivityPreview } from './group-activity-preview.js';
import { useItemExpansion } from './transcript-expansion.js';

function sameProcessGroup(
  prev: {
    group: ProcessGroup;
    labels: TranscriptLabels;
    turnStatus?: TurnSummary['status'] | undefined;
    onOpenLocalPath?: ((path: string) => void) | undefined;
  },
  next: {
    group: ProcessGroup;
    labels: TranscriptLabels;
    turnStatus?: TurnSummary['status'] | undefined;
    onOpenLocalPath?: ((path: string) => void) | undefined;
  },
): boolean {
  return (
    prev.labels === next.labels &&
    prev.turnStatus === next.turnStatus &&
    prev.onOpenLocalPath === next.onOpenLocalPath &&
    prev.group.id === next.group.id &&
    sameItemReferences(prev.group.items, next.group.items)
  );
}

export const ProcessGroupBlock = memo(function ProcessGroupBlock({
  group,
  labels,
  turnStatus,
  onOpenLocalPath,
}: {
  group: ProcessGroup;
  labels: TranscriptLabels;
  turnStatus?: TurnSummary['status'] | undefined;
  onOpenLocalPath?: ((path: string) => void) | undefined;
}) {
  const { expanded, toggle } = useItemExpansion(group.id);
  const failed = group.failedCount > 0;
  const toolItems = group.items.filter((item) => item.type === 'toolCall');
  const activity = toolActivityState(toolItems, turnStatus, labels);
  const running = activity.running || group.runningCount > 0;
  const header = activity.running ? activity.runningTitle : undefined;
  const preview = !expanded && running ? groupActivityPreview(activity) : undefined;
  return (
    <div className={failed ? 'transcript-group is-error' : 'transcript-group'}>
      <div className="transcript-group-head-row">
        <button
          type="button"
          className="transcript-tool-head transcript-group-head"
          data-testid={`process-group-${group.id}`}
          aria-expanded={expanded}
          onClick={toggle}
        >
          <span className="transcript-group-leading" aria-hidden="true">
            {running && <span className="transcript-group-running">✻</span>}
          </span>
          <span className="transcript-tool-name">
            {header ?? processGroupSummary(group, labels)}
          </span>
          <span className="transcript-tool-stats">
            {failed && (
              <span className="transcript-status is-error">
                {fillTemplate(labels.groupProcessFailed, { n: group.failedCount })}
              </span>
            )}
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
          data-testid={`process-group-preview-${group.id}`}
        >
          <span className="transcript-group-preview-prefix">{preview.prefix}</span>
          <span className="transcript-group-preview-text">{preview.text}</span>
        </div>
      )}
      {expanded && (
        <div className="transcript-group-items" data-testid={`process-group-items-${group.id}`}>
          {group.items.map((item) => (
            <TranscriptItemView
              key={item.id}
              item={item}
              labels={labels}
              turnStatus={turnStatus}
              onOpenLocalPath={onOpenLocalPath}
            />
          ))}
        </div>
      )}
    </div>
  );
}, sameProcessGroup);
