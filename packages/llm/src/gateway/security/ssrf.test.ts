import { describe, expect, it } from 'vitest';
import { GatewayError } from '../types.js';
import { assertSafeEndpointUrl } from './ssrf.js';

describe('[model-gateway/ssrf-rejected] SSRF 校验', () => {
  it('拒绝 loopback、link-local 与元数据地址', () => {
    for (const url of [
      'http://127.0.0.1:8080',
      'http://localhost:8080',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]:8080',
      'http://metadata.google.internal',
    ]) {
      expect(() => assertSafeEndpointUrl(url)).toThrow(GatewayError);
    }
  });

  it('允许公网 http(s) 地址', () => {
    expect(assertSafeEndpointUrl('https://api.example.com/v1').hostname).toBe('api.example.com');
  });

  it('测试可显式允许 loopback，但仍拒绝元数据地址', () => {
    expect(
      assertSafeEndpointUrl('http://127.0.0.1:1234/v1', { allowLoopback: true }).port,
    ).toBe('1234');
    expect(() =>
      assertSafeEndpointUrl('http://169.254.169.254/latest/meta-data', {
        allowLoopback: true,
      }),
    ).toThrow(GatewayError);
  });

  it('拒绝非 http(s) 协议', () => {
    expect(() => assertSafeEndpointUrl('file:///etc/passwd')).toThrow(GatewayError);
  });
});
