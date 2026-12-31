import { describe, expect, it } from 'vitest';
import { comparePaths, fileRevisionKey, folderAncestors } from './index.js';

describe('shared workspace path helpers', () => {
  it('lists folder ancestors outermost first', () => {
    expect(folderAncestors('src/features/a.ts')).toEqual(['src', 'src/features', 'src/features/a.ts']);
    expect(folderAncestors('')).toEqual([]);
  });

  it('compares paths deterministically and keys file revisions', () => {
    expect(comparePaths('a', 'b')).toBe(-1);
    expect(comparePaths('b', 'a')).toBe(1);
    expect(comparePaths('a', 'a')).toBe(0);
    expect(fileRevisionKey(undefined)).toBe('');
    expect(fileRevisionKey({ size: 12, updatedAt: 34 })).toBe('12:34');
  });
});
