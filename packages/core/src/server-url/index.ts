/**
 * Shared server address contract.
 *
 * Every host (Daemon, desktop renderer, mobile) validates and normalizes the
 * server base URL, and the relay clients derive WebSocket URLs from it. Keep
 * the rules in one place so a saved address is accepted or rejected the same
 * way in every process.
 */

export const DEFAULT_SERVER_URL = 'http://127.0.0.1:10000';

/**
 * Normalize a server base URL. Returns null for empty or malformed values.
 *
 * Accepts only http(s) URLs with a host, strips surrounding whitespace and
 * trailing slashes, preserves an optional path and port, and rejects values
 * containing whitespace, query strings, fragments or credentials.
 */
export function normalizeServerUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (trimmed.length === 0) return null;
  if (/\s|[?#]/.test(trimmed)) return null;
  // `new URL('http:///path')` treats `path` as the host, so require a host
  // character right after the scheme's `//` before parsing.
  if (!/^https?:\/\/[^\s/]/i.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname.length === 0) return null;
  if (url.username.length > 0 || url.password.length > 0) return null;
  if (url.search.length > 0 || url.hash.length > 0) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path}`;
}

/** Convert an http(s) base URL to ws(s), preserving host, port and path. */
export function toWebSocketUrl(base: string): string {
  return base.replace(/^http/i, 'ws');
}

/** Join a base URL and a path (with optional query), trimming boundary slashes. */
export function joinServerPath(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}


/** Base URL for a local loopback HTTP service (e.g. the Daemon RPC endpoint). */
export function loopbackHttpUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}
