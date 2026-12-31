import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { fillTemplate, type Messages } from '@agentgo/i18n';
import { diffContent, type DiffContent } from '@agentgo/core/transcript';
import { Icon } from '../shell/icons.js';
import { ChangeBinaryDialog } from './ChangeBinaryDialog.js';
import type { SessionChangeView } from './types.js';
import { ErrorNotice } from '../shell/error-notice.js';

export interface SessionChangesPaneProps {
  t: Messages;
  changes: readonly SessionChangeView[];
  error: string | null;
  loadMedia(path: string): Promise<string | null>;
  mediaUrl(path: string): string | null;
  onReveal(path: string): void;
  revealLabel: string;
}

const EMPTY_DIFF: DiffContent = { lines: [], additions: 0, removals: 0 };

function ChangeHeader({
  t,
  change,
  content,
}: {
  t: Messages;
  change: SessionChangeView;
  content: DiffContent;
}): ReactElement {
  return (
    <>
      <Icon name="caret" className="ic change-caret" />
      <span className="change-icon">
        <Icon name="file" />
      </span>
      <span className="change-path">{change.path}</span>
      {change.binary ? (
        <span className="tag">{t.desktop.sessions.binaryTag}</span>
      ) : (
        <>
          {content.additions > 0 && (
            <span className="diff-count add">+{content.additions}</span>
          )}
          {content.removals > 0 && (
            <span className="diff-count del">-{content.removals}</span>
          )}
        </>
      )}
    </>
  );
}

function ChangeItem({
  t,
  change,
  content,
  onOpenBinary,
}: {
  t: Messages;
  change: SessionChangeView;
  content: DiffContent;
  onOpenBinary(change: SessionChangeView): void;
}): ReactElement {
  const [open, setOpen] = useState(false);

  if (change.binary) {
    return (
      <div className="change-item" data-testid={`change-${change.path}`}>
        <button
          type="button"
          className="change-file change-file-button"
          onClick={() => onOpenBinary(change)}
        >
          <ChangeHeader t={t} change={change} content={content} />
        </button>
      </div>
    );
  }

  return (
    <details className="change-item" data-testid={`change-${change.path}`} open={open}>
      <summary
        className="change-file"
        onClick={(event) => {
          event.preventDefault();
          setOpen((value) => !value);
        }}
      >
        <ChangeHeader t={t} change={change} content={content} />
      </summary>
      {content.lines.length > 0 ? (
        <div className="diff">
          {content.lines.map((line, lineIndex) => (
            <div
              key={lineIndex}
              className={`diff-line ${
                line.kind === 'add'
                  ? 'diff-add'
                  : line.kind === 'del'
                    ? 'diff-del'
                    : ''
              }`}
            >
              {`${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}${line.text}`}
            </div>
          ))}
        </div>
      ) : (
        <div className="diff-empty">{fillTemplate(t.desktop.sessions.noDiff, { status: change.status })}</div>
      )}
    </details>
  );
}

export function SessionChangesPane({
  t,
  changes,
  error,
  loadMedia,
  mediaUrl,
  onReveal,
  revealLabel,
}: SessionChangesPaneProps): ReactElement {
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const previewChange =
    previewPath === null
      ? null
      : (changes.find((change) => change.path === previewPath && change.binary) ?? null);

  useEffect(() => {
    if (
      previewPath !== null &&
      !changes.some((change) => change.path === previewPath && change.binary)
    ) {
      setPreviewPath(null);
    }
  }, [changes, previewPath]);

  const { files, totals } = useMemo(() => {
    let additions = 0;
    let removals = 0;
    const contents = changes.map((change) => {
      const content = diffContent(change.diff, change.path);
      additions += content.additions;
      removals += content.removals;
      return content;
    });
    return { files: contents, totals: { additions, removals } };
  }, [changes]);

  return (
    <div className="detail-body-scroll">
      <div className="changes-view" data-testid="changes-list">
        <div className="changes-head">
          <div className="changes-head-main">
            <div className="view-title">{t.chat.changes}</div>
            <div className="changes-stats" data-testid="changes-summary">
              <span>{fillTemplate(t.desktop.sessions.fileCount, { n: changes.length })}</span>
              {totals.additions > 0 && (
                <span className="diff-count add">+{totals.additions}</span>
              )}
              {totals.removals > 0 && (
                <span className="diff-count del">-{totals.removals}</span>
              )}
            </div>
          </div>
        </div>
        {error !== null && <ErrorNotice error={error} />}
        {error === null && changes.length === 0 && (
          <div className="empty-state">
            <div className="empty-icon">
              <Icon name="diff" />
            </div>
            <div className="empty-title">{t.chat.noChanges}</div>
          </div>
        )}
        <div className="change-list">
          {changes.map((change, index) => (
            <ChangeItem
              key={change.path}
              t={t}
              change={change}
              content={files[index] ?? EMPTY_DIFF}
              onOpenBinary={(target) => setPreviewPath(target.path)}
            />
          ))}
        </div>
      </div>
      <ChangeBinaryDialog
        change={previewChange}
        loadMedia={loadMedia}
        mediaUrl={mediaUrl}
        onReveal={onReveal}
        revealLabel={revealLabel}
        onClose={() => setPreviewPath(null)}
      />
    </div>
  );
}
