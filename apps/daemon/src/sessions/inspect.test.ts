import { describe, expect, it } from 'vitest';
import { fileUpdatedAt } from './inspect.js';

describe('fileUpdatedAt', () => {
  it('优先使用 mtimeNs 换算整数毫秒', () => {
    expect(fileUpdatedAt({ mtimeNs: 1797493449615420814n, mtimeMs: 1797493449615.42 })).toBe(
      1797493449615,
    );
  });

  it('mtimeNs 缺失（Electron asar 虚拟 stats）时回退 mtimeMs', () => {
    const value = fileUpdatedAt({ mtimeMs: 1797493449615.42 });
    expect(Number.isSafeInteger(value)).toBe(true);
    expect(value).toBe(1797493449615);
    expect(fileUpdatedAt({ mtimeMs: 1797494574903 })).toBe(1797494574903);
    expect(fileUpdatedAt({ mtimeMs: 1797493449615n })).toBe(1797493449615);
  });

  it('非法或非有限输入返回 0 且永不为 NaN', () => {
    expect(fileUpdatedAt({})).toBe(0);
    expect(fileUpdatedAt({ mtimeMs: Number.NaN })).toBe(0);
    expect(fileUpdatedAt({ mtimeMs: Number.POSITIVE_INFINITY })).toBe(0);
    expect(fileUpdatedAt({ mtimeNs: 10n ** 400n })).toBe(0);
  });
});
