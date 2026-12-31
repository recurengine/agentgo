import { describe, expect, it } from 'vitest';
import { daemonRelayCodec } from './payload-codec.js';

describe('daemon relay zstd codec', () => {
  it('round-trips protobuf-sized payloads with native zstd', async () => {
    const source = new TextEncoder().encode('{"events":['.repeat(400) + ']}'.repeat(400));
    const compressed = await daemonRelayCodec.compress(source);
    expect(compressed.length).toBeLessThan(source.length / 2);
    expect(await daemonRelayCodec.decompress(compressed, source.length)).toEqual(source);
  });

  it('rejects output beyond the decompression limit', async () => {
    const source = new Uint8Array(4_096).fill(3);
    const compressed = await daemonRelayCodec.compress(source);
    await expect(daemonRelayCodec.decompress(compressed, 1_024)).rejects.toThrow();
  });
});
