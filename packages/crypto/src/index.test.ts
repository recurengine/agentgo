import { describe, expect, it } from 'vitest';
import { fromBase64, generateSecretKey, openBytes, sealBytes } from './index.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function text(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

describe('E2EE envelope', () => {
  it('sealBytes/openBytes 往返并校验 AAD', () => {
    const key = generateSecretKey();
    const sealed = sealBytes(key, encoder.encode('hello'), 'session-1');
    expect(text(openBytes(key, sealed, 'session-1'))).toBe('hello');
    expect(() => openBytes(key, sealed, 'session-2')).toThrow();
  });

  it('接受原始字节 AAD 并保持认证绑定', () => {
    const key = generateSecretKey();
    const aad = new Uint8Array([1, 0, 2]);
    const sealed = sealBytes(key, encoder.encode('hello'), aad);
    expect(text(openBytes(key, sealed, aad))).toBe('hello');
    expect(() => openBytes(key, sealed, new Uint8Array([1, 0, 3]))).toThrow();
  });

  it('篡改密文失败', () => {
    const key = generateSecretKey();
    const sealed = sealBytes(key, encoder.encode('hello'));
    const bytes = new Uint8Array(sealed.ciphertext);
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    expect(() => openBytes(key, { ...sealed, ciphertext: bytes })).toThrow();
  });

  it('空负载也可往返', () => {
    const key = generateSecretKey();
    const sealed = sealBytes(key, new Uint8Array(), 'env-1');
    expect(openBytes(key, sealed, 'env-1')).toEqual(new Uint8Array());
  });

  it('generateSecretKey 生成 32 字节 base64 密钥', () => {
    const key = generateSecretKey();
    expect(key).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(fromBase64(key)).toHaveLength(32);
  });
});
