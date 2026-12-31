import type { Language } from './types.js';
import { fillTemplate } from './format.js';
import { formatDateTime, formatNumber } from './intl.js';

/**
 * Structural view of a normalized provider usage result, shared by desktop
 * (proto) and mobile (relay JSON) clients. Kept free of proto/generated types.
 */
export interface UsageAmountView {
  id: string;
  label: string;
  unit: string;
  total: string;
  granted: string;
  toppedUp: string;
  used: string;
}

export interface UsageWindowView {
  id: string;
  label: string;
  /** Used percent 0-100; remaining is derived for display. */
  usedPercent: number;
  resetsAt: number;
  status: 'ok' | 'rate_limited';
}

export interface UsageView {
  state: 'available' | 'unavailable' | 'unsupported';
  reason: string;
  planName: string;
  amounts: readonly UsageAmountView[];
  windows: readonly UsageWindowView[];
  fetchedAt: number;
  stale: boolean;
  staleReason: string;
}

export interface UsageReasonLabels {
  credential_missing: string;
  credential_expired: string;
  not_subscribed: string;
  unauthorized: string;
  forbidden: string;
  rate_limited: string;
  upstream_error: string;
  unreachable: string;
  timeout: string;
  malformed_response: string;
  disabled: string;
  unsupported_provider: string;
  agent_not_authenticated: string;
  not_subscription_login: string;
  unknown: string;
}

/** Copy used by compact list summaries. */
export interface UsageSummaryCopy {
  balance: string;
  windowUsedUp: string;
  windowPercent: string;
  reasons: UsageReasonLabels;
}

/** Copy used by reset-time formatting. */
export interface UsageResetCopy {
  resetPast: string;
  resetInMinutes: string;
  resetInHours: string;
  resetInDays: string;
  resetSuffix: string;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  CNY: '¥',
  USD: '$',
  EUR: '€',
};

export function currencySymbol(unit: string): string {
  return CURRENCY_SYMBOLS[unit.toUpperCase()] ?? '';
}

export function formatUsageMoney(value: string, unit: string, language: Language): string {
  if (value.trim().length === 0) return '—';
  const number = Number(value);
  const symbol = currencySymbol(unit);
  const text = Number.isFinite(number)
    ? formatNumber(
        number,
        language,
        symbol.length > 0
          ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
          : { maximumFractionDigits: 4 },
      )
    : value;
  if (symbol.length > 0) return `${symbol}${text}`;
  if (unit.trim().length > 0) return `${text} ${unit}`;
  return text;
}

export function formatUsageAmount(amount: UsageAmountView, language: Language): string {
  return formatUsageMoney(amount.total, amount.unit, language);
}

export function usageRemainingPercent(window: Pick<UsageWindowView, 'usedPercent'>): number {
  const value = 100 - window.usedPercent;
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

export function formatUsagePercent(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function usageWindowLabel(window: Pick<UsageWindowView, 'id' | 'label'>): string {
  switch (window.id) {
    case 'five_hour':
      return '5h';
    case 'weekly_limit':
    case 'seven_day':
      return 'week';
    case 'seven_day_opus':
      return 'week Opus';
    case 'seven_day_sonnet':
      return 'week Sonnet';
    case 'seven_day_fable':
      return 'week Fable';
    case 'monthly':
    case 'thirty_day':
      return 'month';
    case 'credits':
      return 'credits';
    default: {
      const hours = /^(\d+)_hour$/.exec(window.id);
      if (hours !== null) return `${hours[1] ?? ''}h`;
      const days = /^(\d+)_day$/.exec(window.id);
      if (days !== null) return `${days[1] ?? ''}d`;
      return window.label;
    }
  }
}

export function formatUsageReason(reason: string, reasons: UsageReasonLabels): string {
  const table = reasons as unknown as Record<string, string>;
  return table[reason] ?? (reason.length > 0 ? reason : reasons.unknown);
}

export function formatUsageSummary(
  usage: UsageView | undefined,
  language: Language,
  copy: UsageSummaryCopy,
): string | null {
  if (usage === undefined) return null;
  if (usage.state === 'unsupported') return null;
  if (usage.state === 'unavailable') return formatUsageReason(usage.reason, copy.reasons);
  if (usage.amounts.length > 0) {
    const amount = usage.amounts[0];
    if (amount === undefined) return null;
    return fillTemplate(copy.balance, {
      amount: formatUsageAmount(amount, language),
    });
  }
  if (usage.windows.length > 0) {
    return usage.windows
      .slice(0, 3)
      .map((window) => {
        const remaining = usageRemainingPercent(window);
        return remaining <= 0
          ? fillTemplate(copy.windowUsedUp, {
              window: usageWindowLabel(window),
            })
          : fillTemplate(copy.windowPercent, {
              window: usageWindowLabel(window),
              percent: formatUsagePercent(remaining),
            });
      })
      .join(' · ');
  }
  return null;
}

export function formatUsageResetTime(
  resetsAt: number,
  language: Language,
  copy: UsageResetCopy,
): string {
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return '';
  const now = Date.now();
  const diff = resetsAt - now;
  const absolute = formatDateTime(resetsAt, language, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (diff <= 0) {
    return fillTemplate(copy.resetPast, { time: absolute });
  }
  const minutes = Math.round(diff / 60_000);
  const relative =
    minutes < 60
      ? fillTemplate(copy.resetInMinutes, { n: minutes })
      : minutes < 24 * 60
        ? fillTemplate(copy.resetInHours, {
            hours: Math.floor(minutes / 60),
            minutes: minutes % 60,
          })
        : fillTemplate(copy.resetInDays, {
            n: Math.floor(minutes / (24 * 60)),
          });
  return fillTemplate(copy.resetSuffix, { relative, time: absolute });
}

export function formatUsageFetchedAt(fetchedAt: number, language: Language): string {
  if (!Number.isFinite(fetchedAt) || fetchedAt <= 0) return '';
  return formatDateTime(fetchedAt, language, { hour: '2-digit', minute: '2-digit' });
}
