import type { SessionViewState } from './session-store.js';

export interface CachedSessionView {
  state: SessionViewState;
  cursor: number;
}

/** Keep recently visited sessions small in memory for instant switching. */
export const DEFAULT_SESSION_VIEW_CACHE_SIZE = 4;

/** Bounded LRU cache of hydrated desktop session views. */
export class SessionViewCache {
  private readonly entries = new Map<string, CachedSessionView>();

  constructor(private readonly maxEntries = DEFAULT_SESSION_VIEW_CACHE_SIZE) {}

  get(sessionId: string): CachedSessionView | undefined {
    const entry = this.entries.get(sessionId);
    if (entry === undefined) return undefined;
    this.entries.delete(sessionId);
    this.entries.set(sessionId, entry);
    return entry;
  }

  set(sessionId: string, entry: CachedSessionView): void {
    if (entry.state.sessionId !== sessionId) return;
    this.entries.delete(sessionId);
    this.entries.set(sessionId, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(sessionId: string): void {
    this.entries.delete(sessionId);
  }

  get size(): number {
    return this.entries.size;
  }
}
