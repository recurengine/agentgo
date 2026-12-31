import { describe, expect, it } from 'vitest';
import { generateSecretKey } from '@agentgo/crypto';
import { openRelayPayload, sealRelayPayload } from './sealed.js';

describe('sealed relay payload AAD', () => {
  const key = generateSecretKey();

  it('binds the payload encoding to the ciphertext', () => {
    const plaintext = new Uint8Array([1, 2, 3]);
    const sealed = sealRelayPayload(key, plaintext, 'computer-1', 'zstd');
    expect(openRelayPayload(key, sealed, 'computer-1', 'zstd')).toEqual(plaintext);
    expect(() => openRelayPayload(key, sealed, 'computer-1', 'raw')).toThrow();
  });

  it('keeps the computer id authenticated', () => {
    const sealed = sealRelayPayload(key, new Uint8Array([4]), 'computer-1', 'raw');
    expect(() => openRelayPayload(key, sealed, 'computer-2', 'raw')).toThrow();
  });
});
