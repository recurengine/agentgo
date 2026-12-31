import { describe, expect, it } from 'vitest';
import { PromptSuggestionTracker, type PromptSuggestionStore } from './prompt-suggestions.js';

interface StoredSuggestion {
  turnId: string;
  suggestion: string;
  createdAt: number;
}

function memoryStore() {
  const rows = new Map<string, StoredSuggestion>();
  const store: PromptSuggestionStore = {
    get: (sessionId) => {
      const row = rows.get(sessionId);
      return row === undefined
        ? null
        : { turnId: row.turnId, suggestion: row.suggestion };
    },
    set: (record) => {
      rows.set(record.sessionId, {
        turnId: record.turnId,
        suggestion: record.suggestion,
        createdAt: record.createdAt,
      });
    },
    delete: (sessionId) => {
      rows.delete(sessionId);
    },
  };
  return { store, rows };
}

function tracker(eligible = true, store = memoryStore()) {
  const published: { sessionId: string; turnId: string; suggestion: string }[] = [];
  const control = { eligible };
  const instance = new PromptSuggestionTracker({
    isEligible: () => control.eligible,
    publish: (sessionId, payload) => published.push({ sessionId, ...payload }),
    store: store.store,
    now: () => 123,
  });
  return { instance, published, control, store };
}

describe('PromptSuggestionTracker', () => {
  it('publishes one normalized suggestion and persists it for an eligible turn', () => {
    const { instance, published, store } = tracker();
    expect(instance.offer('s1', 't1', '  Run   the\ntests  ')).toBe(true);
    expect(published).toEqual([{ sessionId: 's1', turnId: 't1', suggestion: 'Run the tests' }]);
    expect(store.rows.get('s1')).toEqual({
      turnId: 't1',
      suggestion: 'Run the tests',
      createdAt: 123,
    });
    expect(instance.offer('s1', 't1', 'Another')).toBe(false);
  });

  it('does not publish when the turn is not eligible and re-allows after clear', () => {
    const { instance, published, control, store } = tracker(false);
    expect(instance.offer('s1', 't1', 'Run the tests')).toBe(false);
    expect(store.rows.size).toBe(0);
    control.eligible = true;
    expect(instance.offer('s1', 't1', 'Run the tests')).toBe(true);
    instance.clear('s1');
    expect(store.rows.size).toBe(0);
    expect(instance.offer('s1', 't1', 'Run the tests')).toBe(true);
    expect(published).toHaveLength(2);
  });

  it('drops unusable suggestions without persisting', () => {
    const { instance, published, store } = tracker();
    expect(instance.offer('s1', 't1', '   ')).toBe(false);
    expect(instance.offer('s1', 't1', 'x'.repeat(201))).toBe(false);
    expect(published).toEqual([]);
    expect(store.rows.size).toBe(0);
  });

  it('reads a stored suggestion after a restart and clears it from storage', () => {
    const store = memoryStore();
    const first = tracker(true, store);
    first.instance.offer('s1', 't1', 'Run the tests');
    first.instance.clear('s1');
    first.instance.offer('s1', 't1', 'Run the tests');

    const restarted = tracker(true, store);
    expect(restarted.instance.get('s1')).toEqual({
      turnId: 't1',
      suggestion: 'Run the tests',
    });
    restarted.instance.clear('s1');
    expect(store.rows.size).toBe(0);
    expect(restarted.instance.get('s1')).toBeNull();
  });
});
