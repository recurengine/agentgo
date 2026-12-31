import { useEffect, useState } from 'react';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import type { CustomProvider } from '@agentgo/proto/daemon';
import { ErrorNotice } from '../shell/error-notice.js';
import { displayError, type ErrorInfo } from '../lib/errors.js';

export interface ProviderDeleteDialogProps {
  open: boolean;
  provider: CustomProvider | undefined;
  onClose(): void;
  onConfirm(): Promise<void>;
}

export function ProviderDeleteDialog({
  open,
  provider,
  onClose,
  onConfirm,
}: ProviderDeleteDialogProps) {
  const m = useMessages();
  const copy = m.desktop.providers.delete;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | ErrorInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    setSaving(false);
    setError(null);
  }, [open, provider?.providerId]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, saving, onClose]);

  if (!open || provider === undefined) return null;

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
      data-testid="provider-delete-dialog"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={copy.title}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{copy.title}</div>
            <div className="modal-sub">{fillTemplate(copy.confirm, { name: provider.name })}</div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="close-provider-delete"
            disabled={saving}
            onClick={close}
          >
            {m.common.close}
          </button>
        </div>
        <div className="modal-body">
          <p className="setting-desc">
            {copy.warning}
          </p>
          {error !== null && (
            <ErrorNotice
              error={error}
              testID="provider-delete-error"
              variant="compact"
              className="field-error"
            />
          )}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="cancel-provider-delete"
            disabled={saving}
            onClick={close}
          >
            {m.common.cancel}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid="confirm-provider-delete"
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
