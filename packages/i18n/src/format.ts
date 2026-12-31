import type { Language, PluralForms } from './types.js';

/**
 * Replace `{name}` placeholders with the supplied values. Missing values
 * become an empty string so a stale call site cannot leak a raw template.
 */
export function fillTemplate(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = values[key];
    return value === undefined ? '' : String(value);
  });
}

const pluralRules = new Map<string, Intl.PluralRules>();

/** Pick singular/plural copy; falls back to a count check without Intl. */
export function selectPlural(
  language: Language,
  count: number,
  forms: PluralForms,
): string {
  let rules = pluralRules.get(language);
  if (rules === undefined) {
    try {
      rules = new Intl.PluralRules(language);
      pluralRules.set(language, rules);
    } catch {
      return count === 1 ? forms.one : forms.other;
    }
  }
  return rules.select(count) === 'one' ? forms.one : forms.other;
}
