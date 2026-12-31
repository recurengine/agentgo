import { useState } from 'react';
import type { PermissionCard } from '@agentgo/core/transcript';
import { clipVisualLines, fillTemplate } from '@agentgo/core/transcript';
import type { TranscriptLabels } from './labels.js';

export function PermissionCardView({
  permission,
  labels,
  onRespond,
}: {
  permission: PermissionCard;
  labels: TranscriptLabels;
  onRespond: (allow: boolean) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const clipped = clipVisualLines(permission.detail, { maxLines: 8, columns: 80 });
  const lines = expanded ? permission.detail.split('\n') : clipped.lines;
  return (
    <div className="permission" data-testid="permission-card">
      <strong>{labels.permissionTitle}</strong>
      <div className="permission-detail">
        {lines.map((line, index) => (
          <div key={index}>{line.length > 0 ? line : ' '}</div>
        ))}
      </div>
      {clipped.hiddenLineCount > 0 && (
        <button
          type="button"
          className="permission-detail-toggle"
          data-testid="permission-detail-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded
            ? labels.collapse
            : fillTemplate(labels.moreLines, { n: clipped.hiddenLineCount })}
        </button>
      )}
      <button type="button" data-testid="perm-allow" onClick={() => void onRespond(true)}>
        {labels.allow}
      </button>
      <button type="button" data-testid="perm-deny" onClick={() => void onRespond(false)}>
        {labels.deny}
      </button>
    </div>
  );
}
