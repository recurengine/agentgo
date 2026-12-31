import type { TurnStatus } from '@agentgo/core/session';
import type { TranscriptItem } from '@agentgo/core/transcript';

/**
 * A worker that completed (or was canceled mid-) turn keeps provider-native
 * context for the next turn. Only a failed turn (which closes the worker)
 * leaves no usable context.
 */
export function establishesNativeContext(status: TurnStatus): boolean {
  return status === 'completed' || status === 'canceled';
}

/**
 * Whether the durable transcript has actual conversation content worth
 * injecting. Agent-switch markers and turn-status rows alone do not count;
 * otherwise switching agents in an empty session would inject a prefix.
 */
export function hasConversationContent(items: readonly TranscriptItem[]): boolean {
  return items.some((item) => {
    switch (item.type) {
      case 'user':
      case 'agentMessage':
        return item.text.trim().length > 0;
      case 'reasoning':
      case 'toolCall':
      case 'raw':
        return true;
      default:
        return false;
    }
  });
}
