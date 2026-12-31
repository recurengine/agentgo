import { describe, expect, it } from 'vitest';
import { relativeTime, sessionTitle } from './index.js';

describe('[localization/relative-time-locale] 相对时间标签注入', () => {
  it('中文标签', () => {
    const now = 1_000_000_000_000;
    const labels = {
      justNow: '刚刚',
      minutesAgo: (n: number) => `${n} 分钟前`,
      hoursAgo: (n: number) => `${n} 小时前`,
      daysAgo: (n: number) => `${n} 天前`,
    };
    expect(relativeTime(now - 1_000, labels, now)).toBe('刚刚');
    expect(relativeTime(now - 2 * 60_000, labels, now)).toBe('2 分钟前');
    expect(relativeTime(now - 2 * 3_600_000, labels, now)).toBe('2 小时前');
    expect(relativeTime(now - 2 * 86_400_000, labels, now)).toBe('2 天前');
  });

  it('英文单复数由调用方注入', () => {
    const now = 1_000_000_000_000;
    const labels = {
      justNow: 'Just now',
      minutesAgo: (n: number) => `${n} minute${n === 1 ? '' : 's'} ago`,
      hoursAgo: (n: number) => `${n} hour${n === 1 ? '' : 's'} ago`,
      daysAgo: (n: number) => `${n} day${n === 1 ? '' : 's'} ago`,
    };
    expect(relativeTime(now - 60_000, labels, now)).toBe('1 minute ago');
    expect(relativeTime(now - 2 * 60_000, labels, now)).toBe('2 minutes ago');
  });
});

describe('sessionTitle 标签注入', () => {
  it('空标题使用注入模板', () => {
    expect(
      sessionTitle({ id: '1234567890', title: '' }, { untitled: 'Session {id}' }),
    ).toBe('Session 12345678');
    expect(
      sessionTitle({ id: '1234567890', title: '  ' }, { untitled: '会话 {id}' }),
    ).toBe('会话 12345678');
  });
});
