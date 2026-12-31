import { fillTemplate } from '@agentgo/i18n';
import { isUpdateRequired } from '@agentgo/client/updates';
import { useMessages } from '../lib/i18n.js';
import { useDesktopUpdate } from './update-context.js';

function statusLabel(
  state: ReturnType<typeof useDesktopUpdate>['snapshot']['state'],
  t: ReturnType<typeof useMessages>['updates'],
): string | null {
  switch (state.status) {
    case 'downloading':
      return fillTemplate(t.downloading, { percent: String(Math.round((state.progress ?? 0) * 100)) });
    case 'verifying':
      return t.verifying;
    case 'installing':
      return t.installing;
    default:
      return null;
  }
}

export function DesktopUpdateGate(): React.ReactElement | null {
  const { snapshot, startUpdate, quit } = useDesktopUpdate();
  const m = useMessages();
  const t = m.updates;
  if (!snapshot.supported) return null;
  const { state } = snapshot;
  if (!isUpdateRequired(state) || state.latest === null) return null;
  const busy =
    state.status === 'downloading' || state.status === 'verifying' || state.status === 'installing';
  const label =
    state.status === 'error' ? t.retry : busy ? statusLabel(state, t) ?? t.preparing : t.upgrade;
  const error =
    state.error === null ? null : fillTemplate(t.updateFailed, { message: state.error });
  return (
    <div className="update-gate-overlay" role="dialog" aria-modal="true" data-testid="update-required-modal">
      <div className="update-gate-card">
        <h2 className="update-gate-title">{t.requiredTitle}</h2>
        <p className="update-gate-desc">
          {fillTemplate(t.requiredDesc, {
            current: state.currentVersion,
            latest: state.latest.version,
          })}
        </p>
        {error !== null && <p className="update-gate-error">{error}</p>}
        <div className="update-gate-actions">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="update-required-action"
            disabled={busy}
            onClick={() => void startUpdate()}
          >
            {label}
          </button>
          {snapshot.canQuit && (
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="update-required-quit"
              onClick={quit}
            >
              {t.quit}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
