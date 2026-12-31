import { describe, expect, it } from 'vitest';
import {
  buildMobileLoginCredential,
  isMobilePairingKey,
  parseMobileLoginCredential,
} from './index.js';

const PAIRING_KEY = `${'A'.repeat(43)}=`;
const ENCODED_PAIRING_KEY = `${'A'.repeat(43)}%3D`;

describe('buildMobileLoginCredential', () => {
  it('encodes the server URL, credential and pairing key', () => {
    expect(
      buildMobileLoginCredential({
        serverUrl: 'https://connect.example.dev:8443/base/',
        credential: 'abc123',
        pairingKey: PAIRING_KEY,
      }),
    ).toBe(
      `agentgo://login?server=https%3A%2F%2Fconnect.example.dev%3A8443%2Fbase&credential=abc123&key=${ENCODED_PAIRING_KEY}`,
    );
  });

  it('rejects non-http server URLs, empty credentials and invalid keys', () => {
    expect(() =>
      buildMobileLoginCredential({
        serverUrl: 'ftp://example.com',
        credential: 'abc',
        pairingKey: PAIRING_KEY,
      }),
    ).toThrow();
    expect(() =>
      buildMobileLoginCredential({
        serverUrl: 'http://example.com',
        credential: '  ',
        pairingKey: PAIRING_KEY,
      }),
    ).toThrow();
    expect(() =>
      buildMobileLoginCredential({
        serverUrl: 'http://example.com',
        credential: 'abc',
        pairingKey: 'short',
      }),
    ).toThrow();
  });
});

describe('parseMobileLoginCredential', () => {
  it('round-trips the payload and normalizes the trailing slash', () => {
    const parsed = parseMobileLoginCredential(
      buildMobileLoginCredential({
        serverUrl: 'http://127.0.0.1:8080/',
        credential: 'secret-token',
        pairingKey: PAIRING_KEY,
      }),
    );
    expect(parsed).toEqual({
      serverUrl: 'http://127.0.0.1:8080',
      credential: 'secret-token',
      pairingKey: PAIRING_KEY,
    });
  });

  it('trims surrounding whitespace from pasted text', () => {
    expect(
      parseMobileLoginCredential(
        `  agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=abc&key=${ENCODED_PAIRING_KEY}  `,
      ),
    ).toEqual({
      serverUrl: 'http://localhost:8080',
      credential: 'abc',
      pairingKey: PAIRING_KEY,
    });
  });

  it('returns null for malformed input or a missing/invalid key', () => {
    expect(parseMobileLoginCredential('')).toBeNull();
    expect(parseMobileLoginCredential('agentgo://login?server=http%3A%2F%2Fx')).toBeNull();
    expect(parseMobileLoginCredential('agentgo://login?credential=abc')).toBeNull();
    expect(parseMobileLoginCredential('https://example.com')).toBeNull();
    expect(parseMobileLoginCredential('agentgo://login?server=ftp%3A%2F%2Fx&credential=a')).toBeNull();
    expect(parseMobileLoginCredential('agentgo://login?server=%E0%A4%A&credential=a')).toBeNull();
    expect(
      parseMobileLoginCredential(
        'agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=abc',
      ),
    ).toBeNull();
    expect(
      parseMobileLoginCredential(
        'agentgo://login?server=http%3A%2F%2Flocalhost%3A8080&credential=abc&key=bad',
      ),
    ).toBeNull();
  });
});

describe('isMobilePairingKey', () => {
  it('accepts 32-byte base64 keys only', () => {
    expect(isMobilePairingKey(PAIRING_KEY)).toBe(true);
    expect(isMobilePairingKey(`${'A'.repeat(42)}=`)).toBe(false);
    expect(isMobilePairingKey('')).toBe(false);
  });
});
