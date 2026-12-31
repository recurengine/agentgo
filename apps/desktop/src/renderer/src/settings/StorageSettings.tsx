import { useEffect, useState, type ReactElement } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { fillTemplate, selectPlural, type Language, type Messages } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../lib/i18n.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { localizedErrorInfo, type ErrorInfo } from '../lib/errors.js';

const RETENTION_VALUES = [1, 3, 6, 12, 0] as const;

function retentionLabel(
  months: number,
  common: Messages['common'],
  language: Language,
): string {
  if (months === 0) return common.retention.forever;
  return fillTemplate(selectPlural(language, months, common.retention.month), { n: months });
}

type RetentionField = 'usageRetentionMonths' | 'sessionRetentionMonths';

interface RetentionSettings {
  usageRetentionMonths: number;
  sessionRetentionMonths: number;
}

export interface StorageSettingsSectionProps {
  client: DaemonClient | null;
}

/**
 * Storage settings backed exclusively by the local Daemon. The desktop keeps
 * no copy in localStorage; every read and write reflects the Daemon value.
 */
export function StorageSettingsSection({
  client,
}: StorageSettingsSectionProps): ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const storage = m.desktop.settings.storage;
  const [settings, setSettings] = useState<RetentionSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorInfo | null>(null);

  useEffect(() => {
    if (client === null) {
      setSettings(null);
      setLoading(false);
      setError(localizedErrorInfo(storage.daemonDisconnected));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void client
      .getStorageSettings({})
      .then((reply) => {
        if (cancelled) return;
        setSettings({
          usageRetentionMonths: reply.settings?.usageRetentionMonths ?? 0,
          sessionRetentionMonths: reply.settings?.sessionRetentionMonths ?? 0,
        });
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setSettings(null);
        setLoading(false);
        setError(localizedErrorInfo(storage.readFailed));
      });
    return () => {
      cancelled = true;
    };
  }, [client, storage.daemonDisconnected, storage.readFailed]);

  const update = async (field: RetentionField, value: number): Promise<void> => {
    if (client === null) return;
    const previous = settings;
    setBusy(true);
    setError(null);
    try {
      const reply = await client.updateStorageSettings(
        field === 'usageRetentionMonths'
          ? { usageRetentionMonths: value }
          : { sessionRetentionMonths: value },
      );
      setSettings({
        usageRetentionMonths: reply.settings?.usageRetentionMonths ?? 0,
        sessionRetentionMonths: reply.settings?.sessionRetentionMonths ?? 0,
      });
    } catch {
      setSettings(previous);
      setError(localizedErrorInfo(storage.saveFailed));
    } finally {
      setBusy(false);
    }
  };

  const disabled = client === null || loading || busy || settings === null;

  const retentionSelect = (
    field: RetentionField,
    value: number,
    testId: string,
  ): ReactElement => (
    <select
      className="select"
      data-testid={testId}
      value={String(value)}
      disabled={disabled}
      onChange={(event) => void update(field, Number(event.target.value))}
    >
      {RETENTION_VALUES.map((months) => (
        <option key={months} value={months}>
          {retentionLabel(months, m.common, language)}
        </option>
      ))}
    </select>
  );

  return (
    <div id="settings-storage">
      <div className="settings-group-head">
        <h2 className="settings-group-title">{storage.title}</h2>
      </div>
      <div className="settings-block">
        <div className="settings-block-title">{storage.retention}</div>
        <div className="setting-card">
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-label">{storage.usage}</div>
              <div className="setting-desc">
                {storage.usageDesc}
              </div>
            </div>
            <div className="setting-control">
              {settings === null ? (
                <select
                  className="select"
                  data-testid="usage-retention-select"
                  value=""
                  disabled
                >
                  <option value="">{loading ? storage.loading : storage.unavailable}</option>
                </select>
              ) : (
                retentionSelect(
                  'usageRetentionMonths',
                  settings.usageRetentionMonths,
                  'usage-retention-select',
                )
              )}
            </div>
          </div>
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-label">{storage.sessions}</div>
              <div className="setting-desc">
                {storage.sessionsDesc}
              </div>
            </div>
            <div className="setting-control">
              {settings === null ? (
                <select
                  className="select"
                  data-testid="session-retention-select"
                  value=""
                  disabled
                >
                  <option value="">{loading ? storage.loading : storage.unavailable}</option>
                </select>
              ) : (
                retentionSelect(
                  'sessionRetentionMonths',
                  settings.sessionRetentionMonths,
                  'session-retention-select',
                )
              )}
            </div>
          </div>
        </div>
        {error !== null && (
          <ErrorNotice
            error={error}
            testID="storage-error"
            variant="compact"
            className="setting-error"
          />
        )}
      </div>
    </div>
  );
}
