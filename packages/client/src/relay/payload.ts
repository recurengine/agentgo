/** Encoding of the plaintext carried inside an end-to-end sealed relay frame. */
export type RelayPayloadEncoding = 'raw' | 'zstd';

/** Native zstd implementation supplied by the host runtime. */
export interface RelayPayloadCodec {
  compress(data: Uint8Array): Promise<Uint8Array>;
  decompress(data: Uint8Array, maxBytes: number): Promise<Uint8Array>;
}

export const RELAY_COMPRESS_MIN_BYTES = 512;
export const RELAY_MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;
const MIN_SAVING_BYTES = 64;
const MIN_SAVING_RATIO = 0.1;

export function shouldAttemptRelayCompression(
  data: Uint8Array,
  codec: RelayPayloadCodec | null,
  compress: boolean,
): boolean {
  return (
    compress &&
    codec !== null &&
    data.length >= RELAY_COMPRESS_MIN_BYTES &&
    data.length <= RELAY_MAX_DECOMPRESSED_BYTES
  );
}

export interface EncodedRelayPayload {
  encoding: RelayPayloadEncoding;
  bytes: Uint8Array;
}

/**
 * Compress one protobuf payload when zstd saves enough to justify the work.
 * Compression failures fall back to the original bytes rather than dropping a frame.
 */
export async function encodeRelayPayload(
  data: Uint8Array,
  codec: RelayPayloadCodec | null,
  compress: boolean,
): Promise<EncodedRelayPayload> {
  if (!shouldAttemptRelayCompression(data, codec, compress) || codec === null) {
    return { encoding: 'raw', bytes: data };
  }

  let compressed: Uint8Array;
  try {
    compressed = await codec.compress(data);
  } catch {
    return { encoding: 'raw', bytes: data };
  }

  const minSaving = Math.max(MIN_SAVING_BYTES, Math.floor(data.length * MIN_SAVING_RATIO));
  if (compressed.length > data.length - minSaving) {
    return { encoding: 'raw', bytes: data };
  }
  return { encoding: 'zstd', bytes: compressed };
}

/** Decode a sealed payload after authentication. Raw payloads pass through unchanged. */
export async function decodeRelayPayload(
  encoding: RelayPayloadEncoding,
  data: Uint8Array,
  codec: RelayPayloadCodec | null,
): Promise<Uint8Array> {
  if (encoding === 'raw') return data;
  if (codec === null) throw new Error('zstd relay payload codec unavailable');
  return codec.decompress(data, RELAY_MAX_DECOMPRESSED_BYTES);
}
