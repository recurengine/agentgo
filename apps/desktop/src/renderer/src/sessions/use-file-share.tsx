import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Messages } from '@agentgo/i18n';
import { revealInFileManagerLabel } from '../lib/file-manager.js';
import { Icon } from '../shell/icons.js';
import type { SessionTab } from './types.js';

export function useFileShare(
  t: Messages,
  sessionId: string | null,
  projectPath: string | undefined,
  tab: SessionTab,
) {
  const copy = t.desktop.sessions;
  const [feedback, setFeedback] = useState<{ path: string; status: 'drag' | 'failed' } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);

  const dismiss = (): void => {
    request.current++;
    setFeedback(null);
  };
  useEffect(dismiss, [sessionId, projectPath, tab]);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal?.();
    return () => element?.close?.();
  }, [feedback]);

  const shareFile = async (path: string, mode: 'share' | 'drag' = 'share'): Promise<void> => {
    if (!sessionId || !projectPath || tab !== 'files') return;
    const id = ++request.current;
    const target = { sessionId, projectPath, relativePath: path };
    const status = await window.agentgo?.shareWorkspaceFile?.(target, mode)
      .catch(() => 'failed' as const) ?? 'failed';
    if (request.current !== id) return;
    if (status !== 'opened') setFeedback({ path, status });
    else if (mode === 'share') setFeedback(null);
  };

  const shareFeedback = feedback === null ? null : feedback.status === 'failed' ? (
    <div className="session-local-path-notice" role="alert" data-testid="file-share-error">
      <span>{copy.shareFailed}</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={dismiss}>{t.common.close}</button>
    </div>
  ) : (
    <dialog
      ref={dialog}
      className="modal file-share-modal"
      aria-label={copy.shareExternal}
      onCancel={dismiss}
      onClick={(event) => { if (event.target === event.currentTarget) dismiss(); }}
    >
      <div className="modal-head">
        <div>
          <div className="modal-title">{copy.shareExternal}</div>
          <div className="modal-sub">{copy.shareDragHint}</div>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="file-share-close"
          aria-label={t.common.close}
          onClick={dismiss}
        >
          <Icon name="x" />
        </button>
      </div>
      <div className="modal-body">
        <div
          className="file-share-card"
          data-testid="file-share-drag"
          title={feedback.path}
          draggable
          onDragStart={(event) => {
            event.preventDefault();
            void shareFile(feedback.path, 'drag');
          }}
        >
          <Icon name="file" />
          <span>{feedback.path.split('/').at(-1)}</span>
        </div>
      </div>
      <div className="modal-foot">
        <button
          type="button"
          className="btn btn-sm"
          data-testid="file-share-reveal"
          onClick={() => {
            if (projectPath) window.agentgo?.revealWorkspaceFile?.(projectPath, feedback.path);
          }}
        >
          {revealInFileManagerLabel(copy)}
        </button>
      </div>
    </dialog>
  );
  return { shareFile, shareFeedback };
}
