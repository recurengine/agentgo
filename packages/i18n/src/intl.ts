import { fillTemplate, selectPlural } from './format.js';
import type { Language, PluralForms, RelativeTimeLabels } from './types.js';

export function intlLocale(language: Language): string {
  return language === 'en' ? 'en-US' : 'zh-CN';
}

const numberFormatters = new Map<string, Intl.NumberFormat>();
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function numberFormatter(
  language: Language,
  options: Intl.NumberFormatOptions | undefined,
): Intl.NumberFormat | null {
  const key = `${language}:${options === undefined ? '' : JSON.stringify(options)}`;
  const cached = numberFormatters.get(key);
  if (cached !== undefined) return cached;
  try {
    const formatter = new Intl.NumberFormat(intlLocale(language), options);
    numberFormatters.set(key, formatter);
    return formatter;
  } catch {
    return null;
  }
}

function dateTimeFormatter(
  language: Language,
  options: Intl.DateTimeFormatOptions | undefined,
): Intl.DateTimeFormat | null {
  const key = `${language}:${options === undefined ? '' : JSON.stringify(options)}`;
  const cached = dateTimeFormatters.get(key);
  if (cached !== undefined) return cached;
  try {
    const formatter = new Intl.DateTimeFormat(intlLocale(language), options);
    dateTimeFormatters.set(key, formatter);
    return formatter;
  } catch {
    return null;
  }
}

export function formatNumber(
  value: number,
  language: Language,
  options?: Intl.NumberFormatOptions,
): string {
  const formatter = numberFormatter(language, options);
  return formatter === null ? String(value) : formatter.format(value);
}

export function formatTime(
  at: number | bigint,
  language: Language,
  options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' },
): string {
  const formatter = dateTimeFormatter(language, options);
  const date = new Date(Number(at));
  return formatter === null ? date.toISOString() : formatter.format(date);
}

export function formatDateTime(
  at: number | bigint,
  language: Language,
  options: Intl.DateTimeFormatOptions = {},
): string {
  return formatTime(at, language, options);
}

export interface RelativeTimeMessages {
  justNow: string;
  minutes: PluralForms;
  hours: PluralForms;
  days: PluralForms;
}

export function buildRelativeTimeLabels(
  language: Language,
  messages: RelativeTimeMessages,
): RelativeTimeLabels {
  const forms = (
    template: PluralForms,
    count: number,
  ): string => fillTemplate(selectPlural(language, count, template), { n: count });
  return {
    justNow: messages.justNow,
    minutesAgo: (count) => forms(messages.minutes, count),
    hoursAgo: (count) => forms(messages.hours, count),
    daysAgo: (count) => forms(messages.days, count),
  };
}
