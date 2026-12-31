import { describe, expect, it } from 'vitest';
import { hasUserMessageForTurn } from './selectors.js';
import type { TranscriptItem, UserTranscriptItem } from './types.js';

function user(overrides: Partial<UserTranscriptItem> = {}): UserTranscriptItem {
  return {
    type: 'user',
    id: 'u-1',
    text: 'hello',
    status: 'completed',
    ...overrides,
  };
}

function items(...entries: TranscriptItem[]): TranscriptItem[] {
  return entries;
}

describe('hasUserMessageForTurn', () => {
  it('accepts a local optimistic user before the turn binding exists', () => {
    expect(hasUserMessageForTurn(items(user({ optimistic: true })), null)).toBe(true);
  });

  it('accepts a durable user item bound to the active turn', () => {
    expect(hasUserMessageForTurn(items(user({ turnId: 'turn-1' })), 'turn-1')).toBe(true);
  });

  it('rejects a user item from another turn', () => {
    expect(hasUserMessageForTurn(items(user({ turnId: 'turn-old' })), 'turn-1')).toBe(false);
  });

  it('rejects non-optimistic users when the active turn is unknown', () => {
    expect(hasUserMessageForTurn(items(user({ turnId: 'turn-1' })), null)).toBe(false);
    expect(hasUserMessageForTurn(items(user({ turnId: 'turn-1' })), '')).toBe(false);
  });

  it('rejects transcripts with no user items', () => {
    expect(
      hasUserMessageForTurn(
        items({
          type: 'agentMessage',
          id: 'a-1',
          text: 'reply',
          status: 'completed',
        }),
        'turn-1',
      ),
    ).toBe(false);
  });
});
