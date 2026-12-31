import { describe, expect, it } from 'vitest';
import { buildRelativeTimeLabels, formatNumber, intlLocale } from './intl.js';
import { en, messages as zh } from './index.js';

describe('intlLocale', () => {
  it('映射到区域格式', () => {
    expect(intlLocale('en')).toBe('en-US');
    expect(intlLocale('zh-CN')).toBe('zh-CN');
  });
});

describe('formatNumber', () => {
  it('按语言分组', () => {
    expect(formatNumber(1234567, 'en')).toBe('1,234,567');
    expect(formatNumber(1234567, 'zh-CN')).toBe('1,234,567');
  });
});

describe('buildRelativeTimeLabels', () => {
  it('中文相对时间', () => {
    const labels = buildRelativeTimeLabels('zh-CN', zh.common.relativeTime);
    expect(labels.justNow).toBe('刚刚');
    expect(labels.minutesAgo(1)).toBe('1 分钟前');
    expect(labels.hoursAgo(2)).toBe('2 小时前');
    expect(labels.daysAgo(3)).toBe('3 天前');
  });

  it('英文区分单复数', () => {
    const labels = buildRelativeTimeLabels('en', en.common.relativeTime);
    expect(labels.justNow).toBe('Just now');
    expect(labels.minutesAgo(1)).toBe('1 minute ago');
    expect(labels.minutesAgo(2)).toBe('2 minutes ago');
    expect(labels.hoursAgo(1)).toBe('1 hour ago');
    expect(labels.daysAgo(2)).toBe('2 days ago');
  });
});
