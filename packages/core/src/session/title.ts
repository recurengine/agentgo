export const SESSION_TITLE_MAX_LENGTH = 80;

/**
 * Normalize a session title: collapse consecutive whitespace, trim, and
 * truncate by Unicode code point. Used by both automatic title derivation and
 * explicit user renames so both paths share one rule set.
 */
export function normalizeSessionTitle(input: string): string {
  const normalized = input.replace(/\s+/g, ' ').trim();
  return [...normalized].slice(0, SESSION_TITLE_MAX_LENGTH).join('');
}

/**
 * Derive a stable session title from the first non-empty line of user input.
 * Whitespace is collapsed and truncation is code-point safe.
 */
export function deriveSessionTitle(input: string): string {
  const firstLine =
    input
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .find((line) => line.trim().length > 0) ?? '';
  return normalizeSessionTitle(firstLine);
}
