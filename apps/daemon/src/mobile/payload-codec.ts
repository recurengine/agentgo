import { zstdCompress, zstdDecompress } from 'node:zlib';
import type { RelayPayloadCodec } from '@agentgo/client/relay';

function zstdCompressAsync(data: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zstdCompress(data, (error, result) => {
      if (error !== null) reject(error);
      else resolve(new Uint8Array(result.buffer, result.byteOffset, result.byteLength));
    });
  });
}

function zstdDecompressAsync(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zstdDecompress(data, { maxOutputLength: maxBytes }, (error, result) => {
      if (error !== null) reject(error);
      else resolve(new Uint8Array(result.buffer, result.byteOffset, result.byteLength));
    });
  });
}

/** Native libzstd through Node's built-in zlib; work runs off the event loop. */
export const daemonRelayCodec: RelayPayloadCodec = {
  compress: zstdCompressAsync,
  decompress: zstdDecompressAsync,
};
