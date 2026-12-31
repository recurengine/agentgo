import { Buffer } from 'buffer';
import { gcm } from '@noble/ciphers/aes.js';

const encoder = {
  encode: (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8')),
};

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

export function fromBase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'));
}

export function generateSecretKey(): string {
  return toBase64(randomBytes(32));
}

export * from './content.js';

export interface SealedBytes {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

/** Additional authenticated data: text is encoded as UTF-8, bytes are used as-is. */
export type Aad = string | Uint8Array;

function aadBytes(aad?: Aad): Uint8Array | undefined {
  if (aad === undefined || aad instanceof Uint8Array) return aad;
  return encoder.encode(aad);
}

/** Seal arbitrary bytes with AES-256-GCM. */
export function sealBytes(keyB64: string, plaintext: Uint8Array, aad?: Aad): SealedBytes {
  const key = fromBase64(keyB64);
  const nonce = randomBytes(12);
  const cipher = gcm(key, nonce, aadBytes(aad));
  const ciphertext = cipher.encrypt(plaintext);
  return { nonce, ciphertext };
}

/** Open an AES-256-GCM sealed payload; throws on authentication failure. */
export function openBytes(keyB64: string, payload: SealedBytes, aad?: Aad): Uint8Array {
  const key = fromBase64(keyB64);
  const cipher = gcm(key, payload.nonce, aadBytes(aad));
  return cipher.decrypt(payload.ciphertext);
}
