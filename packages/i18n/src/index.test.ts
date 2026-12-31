import { describe, expect, it } from 'vitest';
import { en, messages as zh, resolveMessages } from './index.js';

type LeafKind = 'string' | 'plural';

function leafPaths(
  value: unknown,
  prefix = '',
  out = new Map<string, LeafKind>(),
): Map<string, LeafKind> {
  if (typeof value === 'string') {
    out.set(prefix, 'string');
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 2 && 'one' in record && 'other' in record) {
      out.set(prefix, 'plural');
      return out;
    }
    for (const key of keys) {
      leafPaths(record[key], prefix.length === 0 ? key : `${prefix}.${key}`, out);
    }
  }
  return out;
}

function leafValue(value: unknown, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = value;
  for (const part of parts) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function placeholders(value: unknown): string[] {
  const texts =
    typeof value === 'string'
      ? [value]
      : value !== null && typeof value === 'object'
        ? Object.values(value).filter((item): item is string => typeof item === 'string')
        : [];
  const found = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/\{(\w+)\}/g)) {
      const name = match[1];
      if (name !== undefined) found.add(name);
    }
  }
  return [...found].sort();
}

const CJK = /[㐀-鿿]/;

describe('[localization/no-missing-copy] 中英文文案完整性', () => {
  const zhLeaves = leafPaths(zh);
  const enLeaves = leafPaths(en);

  it('键路径与叶子类型一致', () => {
    expect([...enLeaves.keys()].sort()).toEqual([...zhLeaves.keys()].sort());
    for (const [path, kind] of zhLeaves) {
      expect(enLeaves.get(path), path).toBe(kind);
    }
  });

  it('所有叶子非空且占位符一致', () => {
    for (const [path, kind] of zhLeaves) {
      const zhValue = leafValue(zh, path);
      const enValue = leafValue(en, path);
      if (kind === 'string') {
        expect(typeof zhValue, path).toBe('string');
        expect(typeof enValue, path).toBe('string');
        expect((zhValue as string).length, path).toBeGreaterThan(0);
        expect((enValue as string).length, path).toBeGreaterThan(0);
      } else {
        const zhForms = zhValue as { one: string; other: string };
        const enForms = enValue as { one: string; other: string };
        expect(zhForms.one.length, path).toBeGreaterThan(0);
        expect(zhForms.other.length, path).toBeGreaterThan(0);
        expect(enForms.one.length, path).toBeGreaterThan(0);
        expect(enForms.other.length, path).toBeGreaterThan(0);
      }
      expect(placeholders(enValue), path).toEqual(placeholders(zhValue));
    }
  });

  it('英文文案不包含中文（语言名称除外）', () => {
    for (const [path, kind] of enLeaves) {
      const value = leafValue(en, path);
      const texts =
        kind === 'string' ? [value as string] : Object.values(value as Record<string, string>);
      for (const text of texts) {
        if (path === 'common.languageZh') continue;
        expect(CJK.test(text), `${path}: ${text}`).toBe(false);
      }
    }
  });
});

describe('resolveMessages', () => {
  it('按语言返回对应文案表', () => {
    expect(resolveMessages('zh-CN')).toBe(zh);
    expect(resolveMessages('en')).toBe(en);
  });
});
