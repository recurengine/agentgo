import { describe, expect, it } from 'vitest';
import { generateSecretKey } from '@agentgo/crypto';
import { decodeFrame } from './frame.js';
import { RELAY_MAX_DECOMPRESSED_BYTES, type RelayPayloadCodec } from './payload.js';
import { openRelayPayload, sealRelayPayload } from './sealed.js';
import { RelaySender } from './sender.js';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('RelaySender', () => {
  it('keeps async compression ordered and skips compression behind a backlog', async () => {
    const key = generateSecretKey();
    const sent: Uint8Array[] = [];
    const codec: RelayPayloadCodec = {
      compress: async (data) => {
        await delay(20);
        return data.subarray(0, 20);
      },
      decompress: async (data) => data,
    };
    const sender = new RelaySender({
      seal: (plaintext, encoding) =>
        sealRelayPayload(key, plaintext, 'computer-1', encoding),
      codec,
      sendRaw: (bytes) => {
        sent.push(bytes);
        return true;
      },
    });

    const first = new Uint8Array(1_000).fill(1);
    const second = new Uint8Array(1_000).fill(2);
    const third = new Uint8Array(10).fill(3);
    const results = await Promise.all([
      sender.send({ kind: 'push', targetConnId: 'first' }, first),
      sender.send({ kind: 'push', targetConnId: 'second' }, second),
      sender.send({ kind: 'push', targetConnId: 'third' }, third),
    ]);

    expect(results).toEqual([true, true, true]);
    const frames = sent.map((raw) => decodeFrame(raw));
    expect(frames.map((frame) => frame.route.targetConnId)).toEqual([
      'first',
      'second',
      'third',
    ]);
    expect(frames.map((frame) => frame.encoding)).toEqual(['zstd', 'raw', 'raw']);
    expect(
      openRelayPayload(key, frames[0]!.sealed, 'computer-1', 'zstd').length,
    ).toBe(20);
    expect(
      openRelayPayload(key, frames[1]!.sealed, 'computer-1', 'raw'),
    ).toEqual(second);
  });

  it('sends small payloads synchronously when nothing is queued', async () => {
    const key = generateSecretKey();
    const sent: Uint8Array[] = [];
    const sender = new RelaySender({
      seal: (plaintext, encoding) =>
        sealRelayPayload(key, plaintext, 'computer-1', encoding),
      codec: null,
      sendRaw: (bytes) => {
        sent.push(bytes);
        return true;
      },
    });
    void sender.send({ kind: 'push' }, new Uint8Array(10));
    expect(sent).toHaveLength(1);
    expect(decodeFrame(sent[0]!).encoding).toBe('raw');
  });

  it('drops queued frames after reset', async () => {
    const key = generateSecretKey();
    const sent: Uint8Array[] = [];
    const codec: RelayPayloadCodec = {
      compress: async (data) => {
        await delay(20);
        return data.subarray(0, 20);
      },
      decompress: async (data) => data,
    };
    const sender = new RelaySender({
      seal: (plaintext, encoding) =>
        sealRelayPayload(key, plaintext, 'computer-1', encoding),
      codec,
      sendRaw: (bytes) => {
        sent.push(bytes);
        return true;
      },
    });
    const first = sender.send({ kind: 'push' }, new Uint8Array(1_000));
    sender.reset();
    expect(await first).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('[mobile-remote-access/relay-oversized-frame-dropped] 超限明文帧被丢弃且后续帧仍可发送', async () => {
    const key = generateSecretKey();
    const sent: Uint8Array[] = [];
    const sender = new RelaySender({
      seal: (plaintext, encoding) =>
        sealRelayPayload(key, plaintext, 'computer-1', encoding),
      codec: null,
      sendRaw: (bytes) => {
        sent.push(bytes);
        return true;
      },
    });

    const oversized = new Uint8Array(RELAY_MAX_DECOMPRESSED_BYTES + 1);
    expect(await sender.send({ kind: 'push' }, oversized)).toBe(false);
    expect(sent).toHaveLength(0);

    expect(await sender.send({ kind: 'push' }, new Uint8Array(10))).toBe(true);
    expect(sent).toHaveLength(1);
  });
});
