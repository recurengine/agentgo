import { Buffer } from 'buffer';
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

export const CONTENT_MAGIC = 'AGF1';
export const CONTENT_VERSION = 1;
export const CONTENT_HEADER_BYTES = 41;
export const CONTENT_FRAME_BYTES = 64 * 1024;
export const CONTENT_NONCE_BYTES = 12;
export const CONTENT_TAG_BYTES = 16;

function decodeBase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'));
}

function utf8(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'utf8'));
}

const MAGIC_BYTES = utf8(CONTENT_MAGIC);
const KEY_SALT = utf8('agentgo-file-salt-v1');
const KEY_ID_INFO = utf8('agentgo/file/keyid/v1');

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    offset,
    true,
  );
}

export function contentSha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/** 计算规范 64 KiB 帧信封的密文总字节数。 */
export function canonicalCiphertextSize(plaintextSize: number): number {
  if (!Number.isSafeInteger(plaintextSize) || plaintextSize < 0) {
    throw new Error('invalid plaintext size');
  }
  const frames = Math.ceil(plaintextSize / CONTENT_FRAME_BYTES);
  return (
    CONTENT_HEADER_BYTES +
    plaintextSize +
    frames * (4 + CONTENT_NONCE_BYTES + CONTENT_TAG_BYTES)
  );
}

/** 由配对密钥与明文 SHA-256 派生每文件独立 AES-256-GCM 密钥。 */
export function deriveContentKey(pairingKeyB64: string, sha256Hex: string): Uint8Array {
  if (sha256Hex.length !== 64) throw new Error('invalid content sha256');
  return hkdf(
    sha256,
    decodeBase64(pairingKeyB64),
    KEY_SALT,
    utf8(`agentgo/file/content/v1/${sha256Hex}`),
    32,
  );
}

/** 由配对密钥派生不可逆的服务端对象键命名空间。 */
export function deriveKeyID(pairingKeyB64: string): string {
  return bytesToHex(
    sha256(concat(KEY_ID_INFO, decodeBase64(pairingKeyB64))).slice(0, 16),
  );
}

function buildHeader(sha256Hex: string): Uint8Array {
  if (sha256Hex.length !== 64) throw new Error('invalid content sha256');
  const header = new Uint8Array(CONTENT_HEADER_BYTES);
  header.set(MAGIC_BYTES, 0);
  header[4] = CONTENT_VERSION;
  header.set(uint32(CONTENT_FRAME_BYTES), 5);
  header.set(hexToBytes(sha256Hex), 9);
  return header;
}

/** 流式写出分块 AES-256-GCM 信封。 */
export class ContentEncryptor {
  private readonly key: Uint8Array;
  private readonly header: Uint8Array;
  private frameIndex = 0;
  private plaintextBytes = 0;
  private finished = false;

  constructor(pairingKeyB64: string, plaintextSha256: string) {
    this.key = deriveContentKey(pairingKeyB64, plaintextSha256);
    this.header = buildHeader(plaintextSha256);
  }

  /** 返回信封头，必须作为密文的第一个字节序列写入。 */
  headerBytes(): Uint8Array {
    return this.header.slice();
  }

  /** 加密一段明文；可大于单帧，内部按 64 KiB 切分。返回完整帧字节。 */
  push(plaintext: Uint8Array): Uint8Array {
    if (this.finished) throw new Error('content encryptor already finished');
    const frames: Uint8Array[] = [];
    for (let offset = 0; offset < plaintext.byteLength; offset += CONTENT_FRAME_BYTES) {
      const chunk = plaintext.subarray(
        offset,
        Math.min(offset + CONTENT_FRAME_BYTES, plaintext.byteLength),
      );
      frames.push(this.encryptFrame(chunk));
      this.plaintextBytes += chunk.byteLength;
    }
    return concat(...frames);
  }

  finish(expectedPlaintextBytes?: number): void {
    if (this.finished) return;
    if (
      expectedPlaintextBytes !== undefined &&
      this.plaintextBytes !== expectedPlaintextBytes
    ) {
      throw new Error('content size mismatch');
    }
    this.finished = true;
  }

  private encryptFrame(plaintext: Uint8Array): Uint8Array {
    if (plaintext.byteLength === 0 || plaintext.byteLength > CONTENT_FRAME_BYTES) {
      throw new Error('invalid content frame size');
    }
    const nonce = new Uint8Array(CONTENT_NONCE_BYTES);
    globalThis.crypto.getRandomValues(nonce);
    const plainLength = uint32(plaintext.byteLength);
    const aad = concat(this.header, uint32(this.frameIndex), plainLength);
    const ciphertext = gcm(this.key, nonce, aad).encrypt(plaintext);
    this.frameIndex += 1;
    return concat(plainLength, nonce, ciphertext);
  }
}

/** 可替换的帧解密实现；移动端用原生 AES-GCM，缺省走纯 JS。 */
export interface ContentFrameDecryptor {
  decrypt(
    key: Uint8Array,
    nonce: Uint8Array,
    aad: Uint8Array,
    sealed: Uint8Array,
  ): Uint8Array;
}

/** 流式解析并解密分块信封，允许任意输入分块边界。 */
export class ContentDecryptor {
  private readonly pairingKeyB64: string;
  private readonly expectedSha256: string;
  private readonly expectedSize: number;
  private readonly frameDecryptor: ContentFrameDecryptor | undefined;
  private readonly carry: Uint8Array[] = [];
  private carryOffset = 0;
  private bufferedBytes = 0;
  private key: Uint8Array | null = null;
  private header: Uint8Array | null = null;
  private chunkBytes = 0;
  private frameIndex = 0;
  private plaintextBytes = 0;
  private finished = false;

  constructor(
    pairingKeyB64: string,
    expectedSha256: string,
    expectedSize: number,
    frameDecryptor?: ContentFrameDecryptor,
  ) {
    if (expectedSha256.length !== 64 || expectedSize < 0) {
      throw new Error('invalid expected content metadata');
    }
    this.pairingKeyB64 = pairingKeyB64;
    this.expectedSha256 = expectedSha256;
    this.expectedSize = expectedSize;
    this.frameDecryptor = frameDecryptor;
  }

  /** 接收任意长度的密文分块，返回已解密的完整明文帧。 */
  push(ciphertext: Uint8Array): Uint8Array[] {
    if (this.finished) throw new Error('content decryptor already finished');
    if (ciphertext.byteLength > 0) {
      this.carry.push(ciphertext);
      this.bufferedBytes += ciphertext.byteLength;
    }
    const output: Uint8Array[] = [];
    this.parseHeader();
    if (this.header === null) return output;
    while (true) {
      const frameLength = this.peekFrameLength();
      if (frameLength === null || this.bufferedBytes < frameLength) break;
      const frame = this.take(frameLength);
      output.push(this.decryptFrame(frame));
    }
    return output;
  }

  /** 校验没有残余字节且明文总大小符合预期。 */
  finish(): void {
    if (this.finished) return;
    if (this.header === null) throw new Error('content envelope missing header');
    if (this.bufferedBytes !== 0) throw new Error('content envelope truncated');
    if (this.plaintextBytes !== this.expectedSize) {
      throw new Error('content size mismatch');
    }
    this.finished = true;
  }

  private parseHeader(): void {
    if (this.header !== null || this.bufferedBytes < CONTENT_HEADER_BYTES) return;
    const header = this.take(CONTENT_HEADER_BYTES);
    if (
      String.fromCharCode(...header.subarray(0, 4)) !== CONTENT_MAGIC ||
      header[4] !== CONTENT_VERSION
    ) {
      throw new Error('invalid content envelope header');
    }
    this.chunkBytes = readUint32(header, 5);
    if (this.chunkBytes === 0 || this.chunkBytes > CONTENT_FRAME_BYTES) {
      throw new Error('invalid content chunk size');
    }
    const headerSha = bytesToHex(header.subarray(9, 41));
    if (headerSha !== this.expectedSha256) {
      throw new Error('content sha256 mismatch');
    }
    this.header = header;
    this.key = deriveContentKey(this.pairingKeyB64, this.expectedSha256);
  }

  private peekFrameLength(): number | null {
    if (this.bufferedBytes < 4) return null;
    const header = this.peek(4);
    const plainLength = readUint32(header, 0);
    if (plainLength === 0 || plainLength > this.chunkBytes) {
      throw new Error('invalid content frame length');
    }
    return 4 + CONTENT_NONCE_BYTES + plainLength + CONTENT_TAG_BYTES;
  }

  private decryptFrame(frame: Uint8Array): Uint8Array {
    const plainLength = readUint32(frame, 0);
    const nonce = frame.subarray(4, 4 + CONTENT_NONCE_BYTES);
    const ciphertext = frame.subarray(4 + CONTENT_NONCE_BYTES);
    const aad = concat(
      this.header as Uint8Array,
      uint32(this.frameIndex),
      uint32(plainLength),
    );
    const plaintext =
      this.frameDecryptor === undefined
        ? gcm(this.key as Uint8Array, nonce, aad).decrypt(ciphertext)
        : this.frameDecryptor.decrypt(
            this.key as Uint8Array,
            nonce,
            aad,
            ciphertext,
          );
    this.frameIndex += 1;
    this.plaintextBytes += plaintext.byteLength;
    if (this.plaintextBytes > this.expectedSize) {
      throw new Error('content size mismatch');
    }
    return plaintext;
  }

  private peek(length: number): Uint8Array {
    const first = this.carry[0];
    if (
      first !== undefined &&
      first.byteLength - this.carryOffset >= length
    ) {
      return first.subarray(this.carryOffset, this.carryOffset + length);
    }
    return this.compact().subarray(0, length);
  }

  private take(length: number): Uint8Array {
    const first = this.carry[0];
    const buffer =
      first !== undefined && first.byteLength - this.carryOffset >= length
        ? first
        : this.compact();
    const start = this.carryOffset;
    const value = buffer.subarray(start, start + length);
    this.carryOffset = start + length;
    this.bufferedBytes -= length;
    this.dropConsumed();
    return value;
  }

  private dropConsumed(): void {
    while (this.carry.length > 0) {
      const first = this.carry[0] as Uint8Array;
      if (this.carryOffset < first.byteLength) return;
      this.carry.shift();
      this.carryOffset = 0;
    }
  }

  private compact(): Uint8Array {
    const first = this.carry[0];
    if (first === undefined) return new Uint8Array(0);
    if (this.carry.length === 1 && this.carryOffset === 0) return first;
    const merged = concat(
      ...this.carry.map((chunk, index) =>
        index === 0 ? chunk.subarray(this.carryOffset) : chunk,
      ),
    );
    this.carry.length = 0;
    this.carry.push(merged);
    this.carryOffset = 0;
    return merged;
  }
}
