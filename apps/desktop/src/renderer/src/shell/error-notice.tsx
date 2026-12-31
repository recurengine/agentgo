import { useMemo, useState, type ReactElement } from 'react';
import { fillTemplate } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../lib/i18n.js';
import {
  describeDesktopError,
  isErrorInfo,
  type ErrorInfo,
} from '../lib/errors.js';
import { Icon } from './icons.js';

export interface ErrorNoticeProps {
  /** Error, raw message, or pre-classified ErrorInfo; null renders nothing. */
  error: unknown;
  testID?: string;
  variant?: 'inline' | 'banner' | 'compact';
  className?: string;
  serverUrl?: string;
  defaultExpanded?: boolean;
  onRetry?: () => void;
  retryLabel?: string;
  onExpandedChange?: (expanded: boolean) => void;
}

/** Shared desktop error surface: readable summary + collapsible diagnostics. */
export function ErrorNotice({
  error,
  testID,
  variant = 'inline',
  className,
  serverUrl,
  defaultExpanded = false,
  onRetry,
  retryLabel,
  onExpandedChange,
}: ErrorNoticeProps): ReactElement | null {
  const m = useMessages();
  const language = useLanguage();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const info = useMemo<ErrorInfo | null>(() => {
    if (error === null || error === undefined) return null;
    if (isErrorInfo(error)) return error;
    return describeDesktopError(
      error,
      m,
      language,
      serverUrl === undefined ? {} : { serverUrl },
    );
  }, [error, m, language, serverUrl]);

  if (info === null) return null;

  const warn =
    info.kind === 'connection' || info.kind === 'desktop' || info.kind === 'timeout';
  const hasDetail = info.detail !== undefined || info.code !== undefined;
  const detailText = info.detail ?? '';
  const showCodeLine =
    info.code !== undefined &&
    !detailText.includes(fillTemplate(m.errors.detail.code, { value: info.code }));
  const classes = [
    'error-notice',
    `error-notice--${variant}`,
    warn ? 'error-notice--warn' : 'error-notice--danger',
    className ?? '',
  ]
    .filter((value) => value.length > 0)
    .join(' ');

  return (
    <div className={classes} role="alert">
      <div className="error-notice-head">
        <Icon name="alert-triangle" />
        <span className="error-notice-title" data-testid={testID}>
          {info.title}
        </span>
        {info.retryable && onRetry !== undefined && (
          <button
            type="button"
            className="error-notice-retry"
            data-testid={testID === undefined ? undefined : `${testID}-retry`}
            onClick={onRetry}
          >
            {retryLabel ?? m.errors.retry}
          </button>
        )}
      </div>
      {variant !== 'compact' && info.hint !== undefined && (
        <div className="error-notice-hint">{info.hint}</div>
      )}
      {hasDetail && (
        <button
          type="button"
          className="error-notice-toggle"
          aria-expanded={expanded}
          data-testid={testID === undefined ? undefined : `${testID}-details`}
          onClick={() => {
            const next = !expanded;
            setExpanded(next);
            onExpandedChange?.(next);
          }}
        >
          {expanded ? m.errors.hideDetails : m.errors.details}
        </button>
      )}
      {expanded && hasDetail && (
        <div className="error-notice-detail">
          {detailText.length > 0 && (
            <div
              className="error-notice-detail-text"
              data-testid={testID === undefined ? undefined : `${testID}-detail`}
            >
              {detailText}
            </div>
          )}
          {showCodeLine && (
            <div className="error-notice-detail-code">
              {fillTemplate(m.errors.detail.code, { value: info.code ?? '' })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
