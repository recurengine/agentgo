/**
 * Mobile login credential payload shared by desktop (build) and mobile (parse).
 *
 * The desktop shows the payload as a QR code and as copyable text; the mobile
 * app parses the same text to learn the server address, the one-time secret and
 * the computer pairing key. The pairing key is delivered offline and must never
 * be sent to the server. A URL-like format keeps the payload readable and
 * forward-compatible with system deep links.
 */

import { normalizeServerUrl } from '../server-url/index.js';

export interface MobileLoginCredential {
  /** Server base URL, normalized without a trailing slash. */
  serverUrl: string;
  /** One-time login secret issued by the server. */
  credential: string;
  /** Computer-level pre-shared relay key (base64, 32 bytes). */
  pairingKey: string;
}

export const MOBILE_LOGIN_CREDENTIAL_PREFIX = 'agentgo://login?';

/** 32 random bytes encoded as standard base64 (43 payload characters + padding). */
export const MOBILE_PAIRING_KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

export function isMobilePairingKey(value: string): boolean {
  return MOBILE_PAIRING_KEY_PATTERN.test(value);
}

/** Build the QR/clipboard payload from a server URL, one-time secret and pairing key. */
export function buildMobileLoginCredential(input: MobileLoginCredential): string {
  const serverUrl = normalizeServerUrl(input.serverUrl);
  if (serverUrl === null) throw new Error('invalid server url');
  const credential = input.credential.trim();
  if (credential.length === 0) throw new Error('invalid credential');
  const pairingKey = input.pairingKey.trim();
  if (!isMobilePairingKey(pairingKey)) throw new Error('invalid pairing key');
  return `${MOBILE_LOGIN_CREDENTIAL_PREFIX}server=${encodeURIComponent(serverUrl)}&credential=${encodeURIComponent(credential)}&key=${encodeURIComponent(pairingKey)}`;
}

/**
 * Parse a scanned/copied payload. Returns null for anything that is not a
 * well-formed credential; callers surface a diagnostic error to the user.
 *
 * Parsed manually instead of with WHATWG URL: React Native does not reliably
 * support custom schemes.
 */
export function parseMobileLoginCredential(text: string): MobileLoginCredential | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(MOBILE_LOGIN_CREDENTIAL_PREFIX)) return null;
  const params = parseParams(trimmed.slice(MOBILE_LOGIN_CREDENTIAL_PREFIX.length));
  if (params === null) return null;
  const server = params.get('server');
  const credential = params.get('credential')?.trim();
  const pairingKey = params.get('key')?.trim();
  if (server === undefined || credential === undefined || credential.length === 0) return null;
  if (pairingKey === undefined || !isMobilePairingKey(pairingKey)) return null;
  const serverUrl = normalizeServerUrl(server);
  if (serverUrl === null) return null;
  return { serverUrl, credential, pairingKey };
}

/** Parse `a=b&c=d` query parameters for the login credential payload. */
export function parseParams(text: string): Map<string, string> | null {
  const params = new Map<string, string>();
  for (const part of text.split('&')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const key = part.slice(0, separator);
    const value = part.slice(separator + 1);
    try {
      params.set(key, decodeURIComponent(value));
    } catch {
      return null;
    }
  }
  return params;
}
