/** Shared exponential backoff used by relay reconnects and sync retries. */

export interface BackoffOptions {
  base: number;
  max: number;
  /** Largest exponent applied to the base delay (default 6). */
  capExponent?: number;
}

/**
 * Exponential delay for a 1-based attempt counter. Mirrors the formula used
 * across the clients: `min(max, base * 2 ** min(attempt - 1, cap))`.
 */
export function backoffDelay(attempt: number, options: BackoffOptions): number {
  const exponent = Math.min(attempt - 1, options.capExponent ?? 6);
  return Math.min(options.max, options.base * 2 ** exponent);
}


/** Default exponential backoff used by client sync/reconnect loops. */
export const DEFAULT_SYNC_BACKOFF = { base: 500, max: 30_000 } as const;
