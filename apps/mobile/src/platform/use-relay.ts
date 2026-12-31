import type {
  MobileSessionChangesPage,
  MobileSessionEventsPage,
  MobileSessionEventsParams,
} from '@agentgo/core/mobile';
import {
  useSharedRelay,
  type RelayEventHandlers,
  type RelayOptions,
} from './relay-provider.js';
import type { MobileRelayClient, MobileRelayOptions } from './relay.js';

export type { RelayOptions };

export interface RelayState {
  ready: boolean;
  error: string | null;
  request<T>(
    method: Parameters<MobileRelayClient['request']>[0],
    params?: Record<string, unknown>,
    options?: { timeout?: number },
  ): Promise<T>;
  subscribeSession(sessionId: string): void;
  unsubscribeSession(sessionId: string): void;
  listSessionEvents(
    sessionId: string,
    params?: MobileSessionEventsParams,
  ): Promise<MobileSessionEventsPage>;
  listSessionChanges(params?: {
    afterUpdatedAt?: number;
    afterSessionId?: string;
    limit?: number;
  }): Promise<MobileSessionChangesPage>;
  registerEventHandlers(handlers: RelayEventHandlers): () => void;
  /** Clear reconnect backoff and attempt a fresh connection immediately. */
  retry(): void;
}

/**
 * Read the app-wide relay. The arguments are retained for call-site
 * compatibility with screens that still accept relay bootstrap options, but
 * the connection itself is always owned by RelayProvider.
 */
export function useRelay(
  _relayOptions?: RelayOptions | null,
  _createRelay?: (options: MobileRelayOptions) => MobileRelayClient,
): RelayState {
  const shared = useSharedRelay();
  if (shared === null) {
    throw new Error('useRelay requires RelayProvider');
  }
  return shared;
}
