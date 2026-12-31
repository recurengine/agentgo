import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SESSION_RETENTION_MONTHS,
  DEFAULT_USAGE_RETENTION_MONTHS,
  RETENTION_MONTH_OPTIONS,
  isRetentionMonths,
  retentionCutoff,
} from './index.js';

function local(
  year: number,
  month: number,
  day: number,
  hour = 10,
  minute = 15,
  second = 30,
  millisecond = 123,
): number {
  return new Date(year, month - 1, day, hour, minute, second, millisecond).getTime();
}

describe('[usage-statistics/retention-calendar] 保留截止时间', () => {
  it('默认永久且只接受预设月数与永久', () => {
    expect(DEFAULT_USAGE_RETENTION_MONTHS).toBe(0);
    expect(DEFAULT_SESSION_RETENTION_MONTHS).toBe(0);
    expect([...RETENTION_MONTH_OPTIONS]).toEqual([1, 3, 6, 12]);
    for (const value of [0, 1, 3, 6, 12]) {
      expect(isRetentionMonths(value)).toBe(true);
    }
    for (const value of [-1, 2, 1.5, Number.NaN, '3', null, undefined]) {
      expect(isRetentionMonths(value)).toBe(false);
    }
  });

  it('目标月没有对应日期时取该月最后一天同一本地时刻', () => {
    expect(retentionCutoff(local(2026, 3, 31), 1)).toBe(local(2026, 2, 28));
    expect(retentionCutoff(local(2024, 3, 31), 1)).toBe(local(2024, 2, 29));
    expect(retentionCutoff(local(2026, 5, 31), 3)).toBe(local(2026, 2, 28));
  });

  it('跨年回退保持本地日历日', () => {
    expect(retentionCutoff(local(2026, 1, 31), 1)).toBe(local(2025, 12, 31));
    expect(retentionCutoff(local(2026, 2, 15), 12)).toBe(local(2025, 2, 15));
  });

  it('普通日期按本地日历回退', () => {
    expect(retentionCutoff(local(2026, 11, 30), 6)).toBe(local(2026, 5, 30));
    expect(retentionCutoff(local(2026, 7, 1), 3)).toBe(local(2026, 4, 1));
  });

  it('永久保留没有截止时间', () => {
    expect(retentionCutoff(local(2026, 12, 1), 0)).toBeNull();
  });
});
