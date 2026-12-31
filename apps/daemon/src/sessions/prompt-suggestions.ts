import {
  PROMPT_SUGGESTION_EVENT,
  normalizePromptSuggestion,
  type PromptSuggestionPayload,
} from '@agentgo/core/session';
export interface PromptSuggestionStore {
  get(sessionId: string): { turnId: string; suggestion: string } | null;
  set(record: {
    sessionId: string;
    turnId: string;
    suggestion: string;
    createdAt: number;
  }): void;
  delete(sessionId: string): void;
}

export interface PromptSuggestionDeps {
  /** Whether the turn is the latest completed turn of an idle session. */
  isEligible(sessionId: string, turnId: string): boolean;
  publish(sessionId: string, payload: PromptSuggestionPayload): void;
  store: PromptSuggestionStore;
  now(): number;
}

/**
 * Keeps the one next-prompt suggestion a session may show after a completed
 * turn. The latest suggestion is persisted per session so reopening the
 * session (or restarting the Daemon) can restore it; a new turn or session
 * lifecycle change clears both memory and the stored row.
 */
export class PromptSuggestionTracker {
  private readonly current = new Map<string, PromptSuggestionPayload>();

  constructor(private readonly deps: PromptSuggestionDeps) {}

  offer(sessionId: string, turnId: string, raw: string): boolean {
    const suggestion = normalizePromptSuggestion(raw);
    if (suggestion === null) return false;
    if (this.current.has(sessionId)) return false;
    if (!this.deps.isEligible(sessionId, turnId)) return false;
    const payload: PromptSuggestionPayload = { turnId, suggestion };
    this.deps.store.set({
      sessionId,
      turnId,
      suggestion,
      createdAt: this.deps.now(),
    });
    this.current.set(sessionId, payload);
    this.deps.publish(sessionId, payload);
    return true;
  }

  get(sessionId: string): PromptSuggestionPayload | null {
    const cached = this.current.get(sessionId);
    if (cached !== undefined) return cached;
    const stored = this.deps.store.get(sessionId);
    if (stored === null) return null;
    const payload: PromptSuggestionPayload = {
      turnId: stored.turnId,
      suggestion: stored.suggestion,
    };
    this.current.set(sessionId, payload);
    return payload;
  }

  clear(sessionId: string): void {
    this.current.delete(sessionId);
    this.deps.store.delete(sessionId);
  }
}

export { PROMPT_SUGGESTION_EVENT };
