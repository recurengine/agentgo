import { useEffect, useState, type ReactElement } from 'react';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../lib/i18n.js';
import { SUPPORT_EMAIL, type DiagnosticLogInfo } from '../../../shared/diagnostics.js';

type Status = 'idle' | 'mailOpened' | 'mailFailed' | 'logsOpened' | 'logsFailed';
type LogState = 'loading' | 'ready' | 'unavailable';

export interface HelpFeedbackSectionProps {
  version: string;
}

export function HelpFeedbackSection({
  version,
}: HelpFeedbackSectionProps): ReactElement {
  const copy = useMessages().desktop.settings.help;
  const [logInfo, setLogInfo] = useState<DiagnosticLogInfo | null>(null);
  const [logState, setLogState] = useState<LogState>('loading');
  const [status, setStatus] = useState<Status>('idle');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const api = window.agentgo?.diagnostics;
    if (api === undefined) {
      setLogState('unavailable');
      return;
    }
    let active = true;
    void api
      .getLogInfo()
      .then((info) => {
        if (!active) return;
        setLogInfo(info);
        setLogState('ready');
      })
      .catch(() => {
        if (active) setLogState('unavailable');
      });
    return () => {
      active = false;
    };
  }, []);

  const copyAddress = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setCopied(true);
    } catch {
      // The address is visible on screen even if clipboard access is denied.
    }
  };

  const openLogs = async (): Promise<void> => {
    const api = window.agentgo?.diagnostics;
    if (api === undefined) {
      setStatus('logsFailed');
      return;
    }
    try {
      const result = await api.openLogDirectory();
      setStatus(result.opened ? 'logsOpened' : 'logsFailed');
    } catch {
      setStatus('logsFailed');
    }
  };

  const sendMail = async (): Promise<void> => {
    const api = window.agentgo?.diagnostics;
    if (api === undefined) {
      setStatus('mailFailed');
      return;
    }
    try {
      const opened = await api.composeMail({
        subject: copy.subject,
        body: fillTemplate(copy.body, { version }),
      });
      setStatus(opened ? 'mailOpened' : 'mailFailed');
    } catch {
      setStatus('mailFailed');
    }
  };

  const logDirectory =
    logState === 'ready'
      ? (logInfo?.directory ?? copy.logDirectoryUnknown)
      : logState === 'loading'
        ? copy.logDirectoryLoading
        : copy.logDirectoryUnknown;
  const statusText =
    status === 'mailOpened'
      ? copy.mailOpened
      : status === 'mailFailed'
        ? fillTemplate(copy.mailFailed, { email: SUPPORT_EMAIL })
        : status === 'logsOpened'
          ? copy.logsOpened
          : status === 'logsFailed'
            ? copy.logsFailed
            : '';

  return (
    <div id="settings-help" data-testid="settings-help">
      <div className="settings-group-head">
        <h2 className="settings-group-title">{copy.title}</h2>
      </div>
      <div className="settings-block">
        <div className="setting-card">
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-label">{copy.recipient}</div>
            </div>
            <div className="setting-control">
              <span className="tag">{SUPPORT_EMAIL}</span>
            </div>
          </div>
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-label">{copy.logDirectory}</div>
              <div className="setting-desc">{copy.privacy}</div>
            </div>
            <div className="setting-control">
              <code className="code-inline" data-testid="help-log-directory">
                {logDirectory}
              </code>
            </div>
          </div>
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-label">{copy.logFile}</div>
              <div className="setting-desc">{copy.privacy}</div>
            </div>
            <div className="setting-control">
              <code className="code-inline" data-testid="help-log-file">
                {logInfo?.file ?? logDirectory}
              </code>
            </div>
          </div>
        </div>
      </div>
      <div className="settings-block">
        <div className="settings-block-title">{copy.title}</div>
        <div className="setting-card">
          <div className="setting-row">
            <div className="setting-main">
              <div className="setting-desc">{copy.attachHint}</div>
            </div>
            <div className="setting-control">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="help-send-mail"
                onClick={() => void sendMail()}
              >
                {copy.send}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="help-open-logs"
                onClick={() => void openLogs()}
              >
                {copy.openLogs}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="help-copy-email"
                onClick={() => void copyAddress()}
              >
                {copied ? copy.copied : copy.copyAddress}
              </button>
            </div>
          </div>
        </div>
      </div>
      {statusText.length > 0 && (
        <div className="setting-desc" data-testid="help-status">
          {statusText}
        </div>
      )}
    </div>
  );
}
