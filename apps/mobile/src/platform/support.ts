/** Public support address used by the Help & feedback email flow. */
export const SUPPORT_EMAIL = 'dev@agentgo.club';

export function publicPage(page: 'privacy' | 'terms' | 'support', language: string): string {
  const configured = process.env.EXPO_PUBLIC_AGENTGO_WEBSITE_ORIGIN?.trim();
  // Never derive policy links from a user-provided pairing URL.
  const site = configured && /^https:\/\/[a-z0-9.-]+\/?$/i.test(configured)
    ? configured.replace(/\/$/, '')
    : 'https://agentgo.club';
  return `${site}/docs/${language === 'en' ? 'en/' : ''}${page}.html`;
}
