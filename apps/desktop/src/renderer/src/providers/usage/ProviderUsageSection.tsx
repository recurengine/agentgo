import { fillTemplate } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../../lib/i18n.js';
import {
  ProviderUsageState,
  ProviderUsageWindowStatus,
  type ProviderUsage,
} from '@agentgo/proto/daemon';
import {
  formatAmount,
  formatFetchedAt,
  formatMoney,
  formatPercent,
  formatReason,
  formatResetTime,
  remainingPercent,
  shortWindowLabel,
} from './usage-format.js';

export interface ProviderUsageSectionProps {
  usage: ProviderUsage | undefined;
  loading?: boolean;
}

export function ProviderUsageSection({
  usage,
  loading = false,
}: ProviderUsageSectionProps) {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.desktop.providers;
  if (usage === undefined) {
    return (
      <div className="setting-card" data-testid="provider-usage-section">
        <div className="setting-row">
          <span className="row-sub">{loading ? copy.usageQuerying : copy.noUsage}</span>
        </div>
      </div>
    );
  }

  if (usage.state === ProviderUsageState.UNSUPPORTED) return null;

  if (usage.state === ProviderUsageState.UNAVAILABLE) {
    return (
      <div className="setting-card" data-testid="provider-usage-section">
        <div className="usage-callout is-error">
          <span>{fillTemplate(copy.usageUnavailable, { reason: formatReason(usage.reason, m) })}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="setting-card" data-testid="provider-usage-section">
      {usage.stale && (
        <div className="usage-callout">
          <span>
            {fillTemplate(copy.stale, {
              reason: formatReason(usage.staleReason, m),
              time: formatFetchedAt(usage.fetchedAt, language),
            })}
          </span>
        </div>
      )}
      {usage.planName.length > 0 && (
        <div className="setting-row">
          <div className="setting-main">
            <div className="setting-label">{copy.plan}</div>
          </div>
          <div className="setting-control">
            <span className="tag">{usage.planName}</span>
          </div>
        </div>
      )}
      {usage.amounts.map((amount) => (
        <div className="setting-row" data-testid={`usage-amount-${amount.id}`} key={amount.id}>
          <div className="setting-main">
            <div className="setting-label">{amount.label}</div>
            {(amount.granted.length > 0 || amount.toppedUp.length > 0 || amount.used.length > 0) && (
              <div className="setting-desc">
                {[
                  amount.granted.length > 0
                    ? fillTemplate(copy.granted, {
                        amount: formatMoney(amount.granted, amount.unit, language),
                      })
                    : '',
                  amount.toppedUp.length > 0
                    ? fillTemplate(copy.toppedUp, {
                        amount: formatMoney(amount.toppedUp, amount.unit, language),
                      })
                    : '',
                  amount.used.length > 0
                    ? fillTemplate(copy.used, {
                        amount: formatMoney(amount.used, amount.unit, language),
                      })
                    : '',
                ]
                  .filter((item) => item.length > 0)
                  .join(' · ')}
              </div>
            )}
          </div>
          <div className="setting-control">
            <span className="usage-amount">{formatAmount(amount, language)}</span>
          </div>
        </div>
      ))}
      {usage.windows.map((window) => {
        const remaining = remainingPercent(window);
        const isEmpty = remaining <= 0;
        const level = isEmpty ? 'is-danger' : remaining <= 20 ? 'is-warn' : '';
        return (
          <div
            className="setting-row usage-window-row"
            data-testid={`usage-window-${window.id}`}
            key={window.id}
          >
            <div className="setting-main">
              <div className="setting-label">
                {shortWindowLabel(window)}
                {window.status === ProviderUsageWindowStatus.RATE_LIMITED && (
                  <span className="tag tag-danger usage-tag">{copy.rateLimited}</span>
                )}
              </div>
              <div className="usage-bar" aria-hidden="true">
                <span
                  className={`usage-bar-fill ${level}`}
                  style={{ width: `${remaining}%` }}
                />
              </div>
              {Number(window.resetsAt) > 0 && (
                <div className="setting-desc">{formatResetTime(window.resetsAt, language, m)}</div>
              )}
            </div>
            <div className="setting-control">
              <span className={`usage-percent ${level}`}>
                {isEmpty ? copy.usedUp : fillTemplate(copy.remainingPercent, { percent: formatPercent(remaining) })}
              </span>
            </div>
          </div>
        );
      })}
      {usage.amounts.length === 0 && usage.windows.length === 0 && (
        <div className="setting-row">
          <span className="row-sub">{copy.noUsageData}</span>
        </div>
      )}
      {Number(usage.fetchedAt) > 0 && (
        <div className="usage-footnote">{fillTemplate(copy.updatedAt, { time: formatFetchedAt(usage.fetchedAt, language) })}</div>
      )}
    </div>
  );
}
