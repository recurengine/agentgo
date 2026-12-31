import { useEffect } from 'react';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { useDesktopUpdate } from '../updates/update-context.js';

export function UpdateSettingsSection(): React.ReactElement {
  const { snapshot, checkNow, startUpdate } = useDesktopUpdate();
  const m = useMessages();
  const t = m.updates;
  const { state, supported } = snapshot;
  useEffect(() => {
    if (supported) void checkNow();
  }, [supported, checkNow]);
  const checking = state.status === 'checking';
  const busy =
    state.status === 'downloading' || state.status === 'verifying' || state.status === 'installing';
  const status =
    checking
      ? t.checking
      : state.status === 'downloading'
        ? fillTemplate(t.downloading, { percent: String(Math.round((state.progress ?? 0) * 100)) })
        : state.status === 'verifying'
          ? t.verifying
          : state.status === 'installing'
            ? t.installing
            : state.status === 'error'
              ? fillTemplate(t.checkFailed, { message: state.error ?? '' })
              : state.status === 'available' && state.latest !== null
                ? fillTemplate(t.updateAvailable, { version: state.latest.version })
                : state.status === 'up-to-date'
                  ? t.upToDate
                  : null;
  const canUpgrade =
    supported && state.latest !== null && (state.status === 'available' || state.status === 'error') && !busy;

  return (
    <div className="settings-block" data-testid="update-settings-section">
      <div className="settings-group-head">
        <h3 className="settings-group-title">{t.title}</h3>
      </div>
      <div className="setting-card">
        <div className="setting-row" data-testid="update-current-version">
          <div className="setting-main">
            <div className="setting-label">{t.currentVersion}</div>
            <div className="setting-desc mono">{state.currentVersion || '—'}</div>
          </div>
          <span className="tag">agentgo</span>
        </div>
        <div className="setting-row" data-testid="update-latest-version">
          <div className="setting-main">
            <div className="setting-label">{t.latestVersion}</div>
            <div className="setting-desc">{status ?? t.checking}</div>
          </div>
          <span className="tag">{state.latest?.version ?? '—'}</span>
        </div>
      </div>
      {supported ? (
        <div className="update-settings-actions">
          <button
            type="button"
            className="btn btn-soft"
            data-testid="update-check-button"
            disabled={checking || busy}
            onClick={() => void checkNow()}
          >
            {t.checkNow}
          </button>
          {canUpgrade && (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="update-upgrade-button"
              onClick={() => void startUpdate()}
            >
              {t.upgrade}
            </button>
          )}
        </div>
      ) : (
        <p className="update-settings-unavailable">{t.unavailable}</p>
      )}
    </div>
  );
}
