import { useEffect, useState } from 'react';
import { useMessages } from '../lib/i18n.js';
import type { Project } from '@agentgo/client/daemon';
import type { ProjectDeleteOptions } from './types.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { displayError, type ErrorInfo } from '../lib/errors.js';

export interface ProjectDeleteDialogProps {
  open: boolean;
  project: Project | undefined;
  onClose(): void;
  onConfirm(options: ProjectDeleteOptions): Promise<void>;
}

export function ProjectDeleteDialog({
  open,
  project,
  onClose,
  onConfirm,
}: ProjectDeleteDialogProps) {
  const m = useMessages();
  const copy = m.desktop.projects;
  const [deleteDirectory, setDeleteDirectory] = useState(false);
  const [deleteResources, setDeleteResources] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | ErrorInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    setDeleteDirectory(false);
    setDeleteResources(false);
    setSaving(false);
    setError(null);
  }, [open, project?.id]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, saving, onClose]);

  if (!open || project === undefined) return null;

  const anyDelete = deleteDirectory || deleteResources;
  const confirmLabel =
    deleteDirectory && deleteResources
      ? copy.deleteDirWithResources
      : deleteDirectory
        ? copy.deleteDirAndRemove
        : deleteResources
          ? copy.deleteResourcesAndRemove
          : copy.remove;

  const close = (): void => {
    if (!saving) onClose();
  };

  const submit = async (): Promise<void> => {
    setError(null);
    setSaving(true);
    try {
      await onConfirm({ deleteDirectory, deleteResources });
    } catch (caught) {
      setError(displayError(caught, copy.removeFailed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-layer is-open"
      data-testid="project-delete-dialog"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={copy.removeTitle}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{copy.removeTitle}</div>
            <div className="modal-sub">
              {project.name} · <code>{project.path}</code>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="close-project-delete"
            onClick={close}
          >
            {m.common.close}
          </button>
        </div>
        <div className="modal-body">
          <div className="setting-card">
            <div className="setting-row">
              <div className="setting-main">
                <div className="setting-label">{copy.deleteLocalDir}</div>
                <div className="setting-desc">
                  {copy.deleteLocalDirPrefix} <code>{project.path}</code>
                  {copy.deleteLocalDirSuffix}
                </div>
              </div>
              <div className="setting-control">
                <input
                  type="checkbox"
                  className="switch-input"
                  data-testid="project-delete-directory"
                  checked={deleteDirectory}
                  onChange={(event) => setDeleteDirectory(event.target.checked)}
                />
              </div>
            </div>
            <div className="setting-row">
              <div className="setting-main">
                <div className="setting-label">{copy.deleteResources}</div>
                <div className="setting-desc">
                  {copy.deleteResourcesDesc}
                </div>
              </div>
              <div className="setting-control">
                <input
                  type="checkbox"
                  className="switch-input"
                  data-testid="project-delete-resources"
                  checked={deleteResources}
                  onChange={(event) => setDeleteResources(event.target.checked)}
                />
              </div>
            </div>
          </div>
          {error !== null && (
            <ErrorNotice
              error={error}
              testID="project-delete-error"
              variant="compact"
              className="field-error"
            />
          )}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="cancel-project-delete"
            onClick={close}
          >
            {m.common.cancel}
          </button>
          <button
            type="button"
            className={anyDelete ? 'btn btn-danger' : 'btn btn-primary'}
            data-testid="confirm-project-delete"
            disabled={saving}
            onClick={() => void submit()}
          >
            {saving ? copy.removing : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
