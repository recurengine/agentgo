import type { Language } from './types.js';
import type { Messages } from './zh-CN/index.js';
import { messages as zh } from './zh-CN/index.js';
import { messages as en } from './en/index.js';

export type {
  DeepMessages,
  Language,
  LanguagePreference,
  PluralForms,
  RelativeTimeLabels,
} from './types.js';
export { fillTemplate, selectPlural } from './format.js';
export {
  buildRelativeTimeLabels,
  formatDateTime,
  formatNumber,
  formatTime,
  intlLocale,
  type RelativeTimeMessages,
} from './intl.js';
export {
  currencySymbol,
  formatUsageAmount,
  formatUsageFetchedAt,
  formatUsageMoney,
  formatUsagePercent,
  formatUsageReason,
  formatUsageResetTime,
  formatUsageSummary,
  usageRemainingPercent,
  usageWindowLabel,
} from './usage.js';
export type {
  UsageAmountView,
  UsageReasonLabels,
  UsageResetCopy,
  UsageSummaryCopy,
  UsageView,
  UsageWindowView,
} from './usage.js';
export { en };
export type { Messages } from './zh-CN/index.js';

export const DEFAULT_LANGUAGE: Language = 'zh-CN';

/** Simplified Chinese is the default table and the canonical key shape. */
export const messages = zh;

export function isLanguage(value: unknown): value is Language {
  return value === 'zh-CN' || value === 'en';
}

export function resolveMessages(language: Language): Messages {
  return language === 'en' ? en : zh;
}
