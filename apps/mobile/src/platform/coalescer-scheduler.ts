import {
  immediateScheduler,
  timeoutScheduler,
  type CoalescerScheduler,
} from '@agentgo/core/transcript';

declare global {
  // Tests set this so streamed events apply synchronously.
  var __AGENTGO_IMMEDIATE_EVENTS__: boolean | undefined;
}

/**
 * Coalesce streamed deltas within one frame. Tests flush immediately so
 * existing assertions keep observing the final state after each event.
 */
export function mobileCoalescerScheduler(delay = 32): CoalescerScheduler {
  if (globalThis.__AGENTGO_IMMEDIATE_EVENTS__ === true) return immediateScheduler;
  return timeoutScheduler(delay);
}
