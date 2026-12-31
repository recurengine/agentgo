import { describe, expect, it } from 'vitest';
import { fromBinary } from '@bufbuild/protobuf';
import { FrameSchema, ServerPushKind, ServerPushSchema } from '@agentgo/proto/relay';
import { decodeFrame, decodeNoticeFrame, encodeFrame, encodeNoticeFrame } from './frame.js';

const sealed = {
  nonce: new Uint8Array([1, 2, 3]),
  ciphertext: new Uint8Array([4, 5, 6, 7]),
};

describe('relay frame codec', () => {
  it('[mobile-remote-access/relay-frame-encoding] round-trips route and sealed bytes', () => {
    const bytes = encodeFrame(
      {
        kind: 'push',
        targetRole: 'mobile',
      },
      sealed,
      'zstd',
    );
    expect(decodeFrame(bytes)).toEqual({
      route: { kind: 'push', targetRole: 'mobile' },
      sealed,
      encoding: 'zstd',
    });
  });

  it('preserves source and target connection ids', () => {
    const bytes = encodeFrame(
      {
        kind: 'response',
        sourceConnId: 'computer-1',
        targetConnId: 'mobile-1',
      },
      sealed,
      'raw',
    );
    expect(decodeFrame(bytes).route).toEqual({
      kind: 'response',
      sourceConnId: 'computer-1',
      targetConnId: 'mobile-1',
    });
  });

  it('rejects missing route or empty ciphertext', () => {
    expect(() => decodeFrame(new Uint8Array())).toThrow('invalid relay frame');
    expect(() =>
      decodeFrame(
        encodeFrame(
          { kind: 'push' },
          { nonce: new Uint8Array(), ciphertext: sealed.ciphertext },
          'raw',
        ),
      ),
    ).toThrow('invalid sealed frame');
  });

  it('[mobile-remote-access/desktop-offline-notice] round-trips presence notices through the ciphertext payload', () => {
    for (const kind of ['computer_offline', 'computer_online'] as const) {
      const bytes = encodeNoticeFrame(kind);
      expect(decodeNoticeFrame(bytes)).toBe(kind);
      const frame = fromBinary(FrameSchema, bytes);
      expect(frame.nonce.length).toBe(0);
      const want = kind === 'computer_offline' ? ServerPushKind.COMPUTER_OFFLINE : ServerPushKind.COMPUTER_ONLINE;
      expect(fromBinary(ServerPushSchema, frame.ciphertext).kind).toBe(want);
      expect(() => decodeFrame(bytes)).toThrow('invalid relay frame');
    }
  });

  it('returns null for sealed frames and malformed bytes', () => {
    expect(decodeNoticeFrame(encodeFrame({ kind: 'push' }, sealed, 'raw'))).toBeNull();
    expect(decodeNoticeFrame(new Uint8Array([0xff, 0xff]))).toBeNull();
  });
});
