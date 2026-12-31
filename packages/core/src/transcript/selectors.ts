import type { TranscriptItem } from './types.js';

/**
 * Whether the active turn already has a user-visible message: a local
 * optimistic bubble or a durable user/command item bound to the active turn.
 *
 * Chat surfaces use this to keep the running indicator below the user's
 * message even when live/running state arrives before the durable user row.
 */
export function hasUserMessageForTurn(
  items: readonly TranscriptItem[],
  activeTurnId: string | null,
): boolean {
  return items.some(
    (item) =>
      item.type === 'user' &&
      (item.optimistic === true ||
        (activeTurnId !== null && activeTurnId.length > 0 && item.turnId === activeTurnId)),
  );
}
