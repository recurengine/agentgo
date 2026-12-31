import { useEffect, type ReactElement } from 'react';
import { fillTemplate, type Messages } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { workspaceMediaType } from '@agentgo/core/files';
import { BinaryMediaPreview } from './BinaryMediaPreview.js';
import type { SessionChangeView } from './types.js';

function statusLabel(status: string, m: Messages): string {
  const labels = m.desktop.sessions.changeStatuses;
  switch (status) {
    case 'A':
      return labels.added;
    case 'M':
      return labels.modified;
    case 'D':
      return labels.deleted;
    case 'R':
      return labels.renamed;
    case 'untracked':
      return labels.untracked;
    default:
      return status;
  }
}

export interface ChangeBinaryDialogProps {
  change: SessionChangeView | null;
  loadMedia(path: string): Promise<string | null>;
  mediaUrl(path: string): string | null;
  onReveal(path: string): void;
  revealLabel: string;
  onClose(): void;
}

function ChangeBinaryBody({
  change,
  loadMedia,
  mediaUrl,
}: {
  change: SessionChangeView;
  loadMedia(path: string): Promise<string | null>;
  mediaUrl(path: string): string | null;
}): ReactElement {
  const copy = useMessages().desktop.sessions;
  if (change.status === 'D') {
    return (
      <div className="file-preview-state" data-testid={`change-binary-deleted-${change.path}`}>
        {copy.fileDeleted}
      </div>
    );
  }
  const media = workspaceMediaType(change.path);
  if (media !== null) {
    return (
      <BinaryMediaPreview
        scope="change"
        path={change.path}
        kind={media.kind}
        cacheKey={change.path}
        loadMedia={loadMedia}
        videoUrl={media.kind === 'video' ? mediaUrl(change.path) : null}
      />
    );
  }
  return (
    <div className="file-preview-state" data-testid={`change-binary-${change.path}`}>
      {copy.binaryPreviewUnavailable}
    </div>
  );
}

export function ChangeBinaryDialog({
  change,
  loadMedia,
  mediaUrl,
  onReveal,
  revealLabel,
  onClose,
}: ChangeBinaryDialogProps): ReactElement | null {
  const m = useMessages();
  const copy = m.desktop.sessions;
  useEffect(() => {
    if (change === null) return undefined;
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [change, onClose]);

  if (change === null) return null;

  return (
    <div
      className="modal-layer is-open"
      data-testid="change-preview-dialog"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="modal change-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${copy.preview} ${change.path}`}
      >
        <div className="modal-head">
          <div className="change-preview-head">
            <div className="modal-title">{change.path}</div>
            <div className="modal-sub">
              {fillTemplate(copy.binaryWithStatus, { status: statusLabel(change.status, m) })}
            </div>
          </div>
          <div className="change-preview-actions">
            {change.status !== 'D' && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="change-preview-reveal"
                onClick={() => onReveal(change.path)}
              >
                {revealLabel}
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="close-change-preview"
              onClick={onClose}
            >
              {m.common.close}
            </button>
          </div>
        </div>
        <div className="modal-body change-preview-body">
          <ChangeBinaryBody
            change={change}
            loadMedia={loadMedia}
            mediaUrl={mediaUrl}
          />
        </div>
      </div>
    </div>
  );
}
