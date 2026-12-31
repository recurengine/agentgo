/** Transient live-event type for a predicted next user prompt. */
export const PROMPT_SUGGESTION_EVENT = 'session.prompt_suggestion';

/** Upper bound for a suggestion shown in the composer. */
export const PROMPT_SUGGESTION_MAX_LENGTH = 200;

export interface PromptSuggestionPayload {
  turnId: string;
  suggestion: string;
}

/**
 * A suggestion must be a single short line. Anything else is treated as an
 * unusable model artifact and dropped.
 */
export function normalizePromptSuggestion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length === 0 || text.length > PROMPT_SUGGESTION_MAX_LENGTH) return null;
  return text;
}

export function parsePromptSuggestionPayload(payloadJson: string): PromptSuggestionPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.turnId !== 'string' || record.turnId.length === 0) return null;
  const suggestion = normalizePromptSuggestion(record.suggestion);
  if (suggestion === null) return null;
  return { turnId: record.turnId, suggestion };
}
