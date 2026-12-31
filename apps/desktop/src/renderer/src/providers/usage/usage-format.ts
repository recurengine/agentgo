import type { Language, Messages } from '@agentgo/i18n';
import {
  currencySymbol as sharedCurrencySymbol,
  formatUsageAmount as sharedFormatUsageAmount,
  formatUsageFetchedAt as sharedFormatUsageFetchedAt,
  formatUsageMoney as sharedFormatUsageMoney,
  formatUsagePercent as sharedFormatUsagePercent,
  formatUsageReason as sharedFormatUsageReason,
  formatUsageResetTime as sharedFormatUsageResetTime,
  formatUsageSummary as sharedFormatUsageSummary,
  usageRemainingPercent,
  usageWindowLabel,
  type UsageAmountView,
  type UsageView,
  type UsageWindowView,
} from '@agentgo/i18n';
import {
  ProviderUsageState,
  ProviderUsageWindowStatus,
  type ProviderUsage,
  type ProviderUsageAmount,
  type ProviderUsageWindow,
} from '@agentgo/proto/daemon';

/**
 * Desktop adapter: maps proto `ProviderUsage` into the shared structural view
 * used by both desktop and mobile. Formatting itself lives in `@agentgo/i18n`.
 */

export function currencySymbol(unit: string): string {
  return sharedCurrencySymbol(unit);
}

export function formatMoney(value: string, unit: string, language: Language): string {
  return sharedFormatUsageMoney(value, unit, language);
}

function toAmountView(amount: ProviderUsageAmount): UsageAmountView {
  return {
    id: amount.id,
    label: amount.label,
    unit: amount.unit,
    total: amount.total,
    granted: amount.granted,
    toppedUp: amount.toppedUp,
    used: amount.used,
  };
}

export function formatAmount(amount: ProviderUsageAmount, language: Language): string {
  return sharedFormatUsageAmount(toAmountView(amount), language);
}

export function remainingPercent(window: ProviderUsageWindow): number {
  return usageRemainingPercent({ usedPercent: window.usedPercent });
}

export function formatPercent(value: number): string {
  return sharedFormatUsagePercent(value);
}

export function shortWindowLabel(window: ProviderUsageWindow): string {
  return usageWindowLabel({ id: window.id, label: window.label });
}

export function formatReason(reason: string, messages: Messages): string {
  return sharedFormatUsageReason(reason, messages.desktop.usage.reasons);
}

function toWindowView(window: ProviderUsageWindow): UsageWindowView {
  return {
    id: window.id,
    label: window.label,
    usedPercent: window.usedPercent,
    resetsAt: Number(window.resetsAt),
    status:
      window.status === ProviderUsageWindowStatus.RATE_LIMITED ? 'rate_limited' : 'ok',
  };
}

function toUsageView(usage: ProviderUsage): UsageView {
  return {
    state:
      usage.state === ProviderUsageState.AVAILABLE
        ? 'available'
        : usage.state === ProviderUsageState.UNAVAILABLE
          ? 'unavailable'
          : 'unsupported',
    reason: usage.reason,
    planName: usage.planName,
    amounts: usage.amounts.map(toAmountView),
    windows: usage.windows.map(toWindowView),
    fetchedAt: Number(usage.fetchedAt),
    stale: usage.stale,
    staleReason: usage.staleReason,
  };
}

export function formatUsageSummary(
  usage: ProviderUsage | undefined,
  language: Language,
  messages: Messages,
): string | null {
  return sharedFormatUsageSummary(
    usage === undefined ? undefined : toUsageView(usage),
    language,
    messages.desktop.usage,
  );
}

export function formatResetTime(
  resetsAt: number | bigint,
  language: Language,
  messages: Messages,
): string {
  return sharedFormatUsageResetTime(Number(resetsAt), language, messages.desktop.usage);
}

export function formatFetchedAt(fetchedAt: number | bigint, language: Language): string {
  return sharedFormatUsageFetchedAt(Number(fetchedAt), language);
}
