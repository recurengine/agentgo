import { describe, expect, it } from 'vitest';
import { gcm } from '@noble/ciphers/aes.js';
import {
  CONTENT_FRAME_BYTES,
  CONTENT_HEADER_BYTES,
  ContentDecryptor,
  ContentEncryptor,
  canonicalCiphertextSize,
  contentSha256Hex,
  deriveKeyID,
} from './content.js';
import { generateSecretKey } from './index.js';

function encrypt(key: string, plaintext: Uint8Array, chunkSize: number): Uint8Array {
  const sha256 = contentSha256Hex(plaintext);
  const encryptor = new ContentEncryptor(key, sha256);
  const parts: Uint8Array[] = [encryptor.headerBytes()];
  for (let offset = 0; offset < plaintext.byteLength; offset += chunkSize) {
    parts.push(
      encryptor.push(
        plaintext.subarray(offset, Math.min(offset + chunkSize, plaintext.byteLength)),
      ),
    );
  }
  encryptor.finish(plaintext.byteLength);
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    output.set(part, cursor);
    cursor += part.byteLength;
  }
  return output;
}

function decrypt(
  key: string,
  ciphertext: Uint8Array,
  sha256: string,
  size: number,
  feedSize: number,
): Uint8Array {
  const decryptor = new ContentDecryptor(key, sha256, size);
  const parts: Uint8Array[] = [];
  for (let offset = 0; offset < ciphertext.byteLength; offset += feedSize) {
    parts.push(
      ...decryptor.push(
        ciphertext.subarray(offset, Math.min(offset + feedSize, ciphertext.byteLength)),
      ),
    );
  }
  decryptor.finish();
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    output.set(part, cursor);
    cursor += part.byteLength;
  }
  return output;
}

describe('content envelope', () => {
  it('derives a stable, non-reversible key id', () => {
    const key = generateSecretKey();
    expect(deriveKeyID(key)).toHaveLength(32);
    expect(deriveKeyID(key)).toBe(deriveKeyID(key));
    expect(deriveKeyID(generateSecretKey())).not.toBe(deriveKeyID(key));
  });

  it('computes canonical ciphertext sizes', () => {
    const frameOverhead = 4 + 12 + 16;
    expect(canonicalCiphertextSize(0)).toBe(CONTENT_HEADER_BYTES);
    expect(canonicalCiphertextSize(CONTENT_FRAME_BYTES)).toBe(
      CONTENT_HEADER_BYTES + CONTENT_FRAME_BYTES + frameOverhead,
    );
    expect(canonicalCiphertextSize(CONTENT_FRAME_BYTES + 1)).toBe(
      CONTENT_HEADER_BYTES + CONTENT_FRAME_BYTES + 1 + frameOverhead * 2,
    );
    expect(() => canonicalCiphertextSize(-1)).toThrow();
    expect(() => canonicalCiphertextSize(1.5)).toThrow();
  });

  it('round-trips empty and boundary-sized content across arbitrary input boundaries', () => {
    const key = generateSecretKey();
    const cases = [
      new Uint8Array(),
      new Uint8Array([7]),
      new Uint8Array(CONTENT_FRAME_BYTES).fill(1),
      new Uint8Array(CONTENT_FRAME_BYTES + 1).fill(2),
      Uint8Array.from({ length: 300_000 }, (_, index) => index % 251),
    ];
    for (const plaintext of cases) {
      const ciphertext = encrypt(key, plaintext, 70_000);
      expect(ciphertext.byteLength).toBeGreaterThanOrEqual(CONTENT_HEADER_BYTES);
      const sha256 = contentSha256Hex(plaintext);
      for (const feedSize of [1, 7, 1000, 65_000]) {
        expect(
          decrypt(key, ciphertext, sha256, plaintext.byteLength, feedSize),
        ).toEqual(plaintext);
      }
    }
  });

  it('uses an injected frame decryptor for every frame', () => {
    const key = generateSecretKey();
    const plaintext = Uint8Array.from({ length: 200_000 }, (_, index) => index % 251);
    const sha256 = contentSha256Hex(plaintext);
    const ciphertext = encrypt(key, plaintext, CONTENT_FRAME_BYTES);
    const calls: Array<{
      key: Uint8Array;
      nonce: Uint8Array;
      aad: Uint8Array;
      sealed: Uint8Array;
    }> = [];
    const decryptor = new ContentDecryptor(key, sha256, plaintext.byteLength, {
      decrypt(frameKey, nonce, aad, sealed) {
        calls.push({ key: frameKey, nonce, aad, sealed });
        return gcm(frameKey, nonce, aad).decrypt(sealed);
      },
    });
    const output: Uint8Array[] = [];
    for (let offset = 0; offset < ciphertext.byteLength; offset += 70_000) {
      output.push(
        ...decryptor.push(
          ciphertext.subarray(offset, Math.min(offset + 70_000, ciphertext.byteLength)),
        ),
      );
    }
    decryptor.finish();
    expect(
      Buffer.concat(output.map((part) => Buffer.from(part))).equals(
        Buffer.from(plaintext),
      ),
    ).toBe(true);
    expect(calls).toHaveLength(Math.ceil(plaintext.byteLength / CONTENT_FRAME_BYTES));
    expect(calls[0]?.key).toHaveLength(32);
    expect(calls[0]?.nonce).toHaveLength(12);
    expect(calls[0]?.aad).toHaveLength(CONTENT_HEADER_BYTES + 8);
  });

  it('rejects tampered ciphertext', () => {
    const key = generateSecretKey();
    const plaintext = Uint8Array.from({ length: 1000 }, (_, index) => index);
    const ciphertext = encrypt(key, plaintext, 1000);
    const tampered = ciphertext.slice();
    const index = tampered.byteLength - 1;
    tampered[index] = (tampered[index] ?? 0) ^ 0xff;
    expect(() =>
      decrypt(key, tampered, contentSha256Hex(plaintext), plaintext.byteLength, 128),
    ).toThrow();
  });

  it('rejects truncated envelopes', () => {
    const key = generateSecretKey();
    const plaintext = new Uint8Array(CONTENT_FRAME_BYTES * 2).fill(3);
    const sha256 = contentSha256Hex(plaintext);
    const ciphertext = encrypt(key, plaintext, CONTENT_FRAME_BYTES);
    expect(() =>
      decrypt(key, ciphertext.subarray(0, ciphertext.byteLength - 5), sha256, plaintext.byteLength, 1000),
    ).toThrow();
  });

  it('rejects a mismatched expected sha256', () => {
    const key = generateSecretKey();
    const plaintext = new Uint8Array([1, 2, 3]);
    const ciphertext = encrypt(key, plaintext, 3);
    const decryptor = new ContentDecryptor(key, '0'.repeat(64), plaintext.byteLength);
    expect(() => decryptor.push(ciphertext)).toThrow();
  });
});
