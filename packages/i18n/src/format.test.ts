import { describe, expect, it } from 'vitest';
import { fillTemplate, selectPlural } from './format.js';

describe('fillTemplate', () => {
  it('替换占位符并重复使用同一值', () => {
    expect(fillTemplate('{a} and {a}', { a: 3 })).toBe('3 and 3');
  });

  it('缺失值输出空字符串', () => {
    expect(fillTemplate('x {missing} y', {})).toBe('x  y');
  });

  it('非字符串值转为字符串', () => {
    expect(fillTemplate('{n} items', { n: 12 })).toBe('12 items');
  });
});

describe('selectPlural', () => {
  it('英文区分单复数', () => {
    const forms = { one: '{n} minute ago', other: '{n} minutes ago' };
    expect(selectPlural('en', 1, forms)).toBe('{n} minute ago');
    expect(selectPlural('en', 2, forms)).toBe('{n} minutes ago');
  });

  it('中文两种形态相同', () => {
    const forms = { one: '{n} 分钟前', other: '{n} 分钟前' };
    expect(selectPlural('zh-CN', 1, forms)).toBe('{n} 分钟前');
  });
});
