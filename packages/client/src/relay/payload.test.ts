import { describe, expect, it, vi } from 'vitest';
import {
  decodeRelayPayload,
  encodeRelayPayload,
  shouldAttemptRelayCompression,
  type RelayPayloadCodec,
} from './payload.js';

function bytes(length: number, value = 7): Uint8Array {
  return new Uint8Array(length).fill(value);
}

describe('relay payload compression', () => {
  it('leaves small payloads untouched without calling the codec', async () => {
    const compress = vi.fn(async () => bytes(1));
    const codec: RelayPayloadCodec = { compress, decompress: vi.fn() };
    const input = bytes(100);
    expect(await encodeRelayPayload(input, codec, true)).toEqual({
      encoding: 'raw',
      bytes: input,
    });
    expect(compress).not.toHaveBeenCalled();
  });

  it('uses zstd only when the compressed payload saves enough', async () => {
    const input = bytes(2_000);
    const codec: RelayPayloadCodec = {
      compress: async () => bytes(400),
      decompress: async () => input,
    };
    expect(shouldAttemptRelayCompression(input, codec, true)).toBe(true);
    expect(await encodeRelayPayload(input, codec, true)).toEqual({
      encoding: 'zstd',
      bytes: bytes(400),
    });

    const poor: RelayPayloadCodec = {
      compress: async () => bytes(1_950),
      decompress: async () => input,
    };
    expect((await encodeRelayPayload(input, poor, true)).encoding).toBe('raw');
  });

  it('falls back to raw when compression fails', async () => {
    const input = bytes(2_000);
    const codec: RelayPayloadCodec = {
      compress: async () => {
        throw new Error('native failure');
      },
      decompress: async () => input,
    };
    expect(await encodeRelayPayload(input, codec, true)).toEqual({
      encoding: 'raw',
      bytes: input,
    });
  });

  it('passes the decompression limit to the codec and rejects missing codecs', async () => {
    const decompress = vi.fn(async (_data: Uint8Array, limit: number) => bytes(limit));
    const codec: RelayPayloadCodec = { compress: vi.fn(), decompress };
    await decodeRelayPayload('zstd', bytes(10), codec);
    expect(decompress.mock.calls[0]?.[1]).toBe(16 * 1024 * 1024);
    await expect(decodeRelayPayload('zstd', bytes(10), null)).rejects.toThrow(
      'codec unavailable',
    );
    const raw = bytes(10);
    expect(await decodeRelayPayload('raw', raw, null)).toBe(raw);
  });
});
