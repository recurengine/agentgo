import type { SealedBytes } from '@agentgo/crypto';
import { encodeFrame } from './frame.js';
import {
  encodeRelayPayload,
  RELAY_MAX_DECOMPRESSED_BYTES,
  shouldAttemptRelayCompression,
  type RelayPayloadCodec,
  type RelayPayloadEncoding,
} from './payload.js';
import type { MobileFrameRoute } from '@agentgo/core/mobile';

export interface RelaySenderOptions {
  seal(plaintext: Uint8Array, encoding: RelayPayloadEncoding): SealedBytes;
  codec: RelayPayloadCodec | null;
  sendRaw(bytes: Uint8Array): boolean;
}

export interface RelaySendOptions {
  /** Set false for payloads already known to be incompressible. */
  compress?: boolean;
}

/**
 * Ordered outbound pipeline for sealed relay frames.
 *
 * Compression is asynchronous, so frames are prepared and sent one at a time
 * in submission order. When a frame is already queued, later frames skip
 * compression and go out raw once their turn arrives.
 */
export class RelaySender {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private generation = 0;

  constructor(private readonly options: RelaySenderOptions) {}

  send(
    route: MobileFrameRoute,
    plaintext: Uint8Array,
    options: RelaySendOptions = {},
  ): Promise<boolean> {
    // The receiver refuses to decompress beyond this limit, and an oversized
    // raw frame makes the relay close the whole connection. Drop the frame
    // instead of taking the connection down with it.
    if (plaintext.byteLength > RELAY_MAX_DECOMPRESSED_BYTES) {
      return Promise.resolve(false);
    }
    const generation = this.generation;
    const mayCompress = options.compress !== false;
    if (
      this.pending === 0 &&
      !shouldAttemptRelayCompression(plaintext, this.options.codec, mayCompress)
    ) {
      try {
        const sealed = this.options.seal(plaintext, 'raw');
        return Promise.resolve(
          this.options.sendRaw(encodeFrame(route, sealed, 'raw')),
        );
      } catch {
        return Promise.resolve(false);
      }
    }

    const compress = mayCompress && this.pending === 0;
    this.pending += 1;

    const task = this.tail.then(async (): Promise<boolean> => {
      if (generation !== this.generation) return false;
      try {
        const prepared = await encodeRelayPayload(
          plaintext,
          this.options.codec,
          compress,
        );
        if (generation !== this.generation) return false;
        const sealed = this.options.seal(prepared.bytes, prepared.encoding);
        return this.options.sendRaw(encodeFrame(route, sealed, prepared.encoding));
      } catch {
        return false;
      }
    });

    const finish = () => {
      if (generation === this.generation) this.pending -= 1;
    };
    this.tail = task.then(finish, finish);
    return task;
  }

  /** Drop queued work that belongs to a connection that is already gone. */
  reset(): void {
    this.generation += 1;
    this.pending = 0;
    this.tail = Promise.resolve();
  }
}
