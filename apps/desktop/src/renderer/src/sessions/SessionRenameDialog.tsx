import { useEffect, useState } from 'react';
import { normalizeSessionTitle } from '@agentgo/core/session';
import { useMessages } from '../lib/i18n.js';
import type { Session } from '@agentgo/client/daemon';
import { ErrorNotice } from '../shell/error-notice.js';
import { displayError, type ErrorInfo } from '../lib/errors.js';

export interface SessionRenameDialogProps {
  open: boolean;
  session: Session | undefined;
  onClose(): void;
  onConfirm(title: string): Promise<void>;
}

export function SessionRenameDialog({
  open,
  session,
  onClose,
  onConfirm,
}: SessionRenameDialogProps): React.ReactElement | null {
  const m = useMessages();
  const copy = m.desktop.dialogs.sessionRename;
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | ErrorInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    setValue(session?.title ?? '');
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

  const normalized = normalizeSessionTitle(value);
  const canSubmit = normalized.length > 0 && !saving;

  const close = (): void => {
    if (!saving) onClose();
  };

  const submit = async (): Promise<void> => {
    if (!canSubmit) return;
    setError(null);
    setSaving(true);
    try {
      await onConfirm(normalized);
    } catch (caught) {
      setError(displayError(caught, copy.failed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-layer is-open"
      data-testid="session-rename-dialog"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={copy.title}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{copy.title}</div>
            <div className="modal-sub">{copy.hint}</div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="session-rename-close"
            disabled={saving}
            onClick={close}
          >
            {m.common.close}
          </button>
        </div>
        <div className="modal-body">
          <input
            className="input"
            data-testid="session-rename-input"
            aria-label={copy.nameAria}
            maxLength={80}
            autoFocus
            placeholder={m.common.untitledSession.split('{id}').join(session.id.slice(0, 8))}
            value={value}
            disabled={saving}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void submit();
              }
            }}
          />
          {error !== null && (
            <ErrorNotice
              error={error}
              testID="session-rename-error"
              variant="compact"
              className="field-error"
            />
          )}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="session-rename-cancel"
            disabled={saving}
            onClick={close}
          >
            {m.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="session-rename-confirm"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {saving ? m.common.saving : m.common.save}
          </button>
        </div>
      </div>
    </div>
  );
}
