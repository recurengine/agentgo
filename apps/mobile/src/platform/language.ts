import type { Language, LanguagePreference } from '@agentgo/i18n';

/**
 * Resolve the persisted preference into a concrete locale.
 * `system` follows the device language: Chinese → zh-CN, anything else → en;
 * an unknown device language falls back to Simplified Chinese.
 */
export function resolveMobileLanguage(
  preference: LanguagePreference,
  systemLanguageCode: string | null | undefined,
): Language {
  if (preference === 'zh-CN' || preference === 'en') return preference;
  if (systemLanguageCode === null || systemLanguageCode === undefined) return 'zh-CN';
  if (systemLanguageCode.length === 0) return 'zh-CN';
  return systemLanguageCode.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}
