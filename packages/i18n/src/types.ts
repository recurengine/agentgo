export type Language = 'zh-CN' | 'en';

/** Device-local preference; only mobile exposes the system-following option. */
export type LanguagePreference = 'system' | Language;

/** English needs singular/plural forms; zh uses identical strings for both. */
export interface PluralForms {
  one: string;
  other: string;
}

/**
 * Turn a `as const` message table into the runtime message shape: string
 * literals widen to `string`, plural objects keep their one/other structure,
 * and nested namespaces stay fully typed so missing or extra keys fail `tsc`.
 */
export type DeepMessages<T> = {
  -readonly [K in keyof T]: T[K] extends string
    ? string
    : T[K] extends PluralForms
      ? PluralForms
      : DeepMessages<T[K]>;
};

/** Callbacks consumed by `@agentgo/core` relative-time formatting. */
export interface RelativeTimeLabels {
  justNow: string;
  minutesAgo: (count: number) => string;
  hoursAgo: (count: number) => string;
  daysAgo: (count: number) => string;
}
