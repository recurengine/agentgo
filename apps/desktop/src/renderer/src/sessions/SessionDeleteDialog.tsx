import { useEffect, useState } from 'react';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import type { Session } from '@agentgo/client/daemon';
import { sessionTitle } from '../lib/session-title.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { displayError, type ErrorInfo } from '../lib/errors.js';

export interface SessionDeleteDialogProps {
  open: boolean;
  session: Session | undefined;
  onClose(): void;
  onConfirm(): Promise<void>;
}

export function SessionDeleteDialog({
  open,
  session,
  onClose,
  onConfirm,
}: SessionDeleteDialogProps) {
  const m = useMessages();
  const copy = m.desktop.dialogs.sessionDelete;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | ErrorInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    setSaving(false);
    setError(null);
  }, [open, session?.id]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, saving, onClose]);

  if (!open || session === undefined) return null;

  const close = (): void => {
    if (!saving) onClose();
  };

  const submit = async (): Promise<void> => {
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      await onConfirm();
    } catch (caught) {
      setError(displayError(caught, copy.failed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-layer is-open"
      data-testid="session-delete-dialog"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={copy.title}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{copy.title}</div>
            <div className="modal-sub">{fillTemplate(copy.confirm, { title: sessionTitle(session, m) })}</div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="close-session-delete"
            disabled={saving}
            onClick={close}
          >
            {m.common.close}
          </button>
        </div>
        <div className="modal-body">
          <p className="setting-desc" data-testid="session-delete-warning">
            {copy.warning}
          </p>
          {error !== null && (
            <ErrorNotice
              error={error}
              testID="session-delete-error"
              variant="compact"
              className="field-error"
            />
          )}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="cancel-session-delete"
            disabled={saving}
            onClick={close}
          >
            {m.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid="confirm-session-delete"
            disabled={saving}
            onClick={() => void submit()}
          >
            {saving ? m.common.deleting : m.common.delete}
          </button>
        </div>
      </div>
    </div>
  );
}
