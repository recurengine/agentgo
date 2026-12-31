import { describe, expect, it } from 'vitest';
import { parseByteRange } from './media.js';

describe('media byte ranges', () => {
  it('解析起止、开放结尾与后缀范围', () => {
    expect(parseByteRange('bytes=0-3', 10)).toEqual({ start: 0, end: 3 });
    expect(parseByteRange('bytes=4-', 10)).toEqual({ start: 4, end: 9 });
    expect(parseByteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(parseByteRange('bytes=8-100', 10)).toEqual({ start: 8, end: 9 });
  });

  it('拒绝无效或越界范围', () => {
    expect(parseByteRange('items=0-1', 10)).toBeNull();
    expect(parseByteRange('bytes=-', 10)).toBeNull();
    expect(parseByteRange('bytes=5-2', 10)).toBeNull();
    expect(parseByteRange('bytes=10-', 10)).toBeNull();
    expect(parseByteRange('bytes=-0', 10)).toBeNull();
  });
});
