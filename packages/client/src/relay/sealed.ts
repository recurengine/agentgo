import { openBytes, sealBytes, type SealedBytes } from '@agentgo/crypto';
import type { RelayPayloadEncoding } from './payload.js';

const textEncoder = new TextEncoder();
const AAD_PREFIX = textEncoder.encode('agentgo.relay.sealed.v1\0');

/**
 * Build the canonical AES-GCM AAD for a sealed relay frame. The encoding is
 * authenticated alongside the computer id so a relay cannot change how the
 * decrypted plaintext is interpreted.
 */
export function relaySealedAad(
  computerId: string,
  encoding: RelayPayloadEncoding,
): Uint8Array {
  const computer = textEncoder.encode(computerId);
  const aad = new Uint8Array(AAD_PREFIX.length + 4 + computer.length + 1);
  aad.set(AAD_PREFIX, 0);
  let offset = AAD_PREFIX.length;
  new DataView(aad.buffer).setUint32(offset, computer.length);
  offset += 4;
  aad.set(computer, offset);
  offset += computer.length;
  aad[offset] = encoding === 'zstd' ? 2 : 1;
  return aad;
}

export function sealRelayPayload(
  pairingKey: string,
  plaintext: Uint8Array,
  computerId: string,
  encoding: RelayPayloadEncoding,
): SealedBytes {
  return sealBytes(pairingKey, plaintext, relaySealedAad(computerId, encoding));
}

export function openRelayPayload(
  pairingKey: string,
  sealed: SealedBytes,
  computerId: string,
  encoding: RelayPayloadEncoding,
): Uint8Array {
  return openBytes(pairingKey, sealed, relaySealedAad(computerId, encoding));
}
