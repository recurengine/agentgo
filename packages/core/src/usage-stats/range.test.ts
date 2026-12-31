import { describe, expect, it } from 'vitest';
import {
  chartAxisLabel,
  chartBucketLabel,
  endOfDayExclusive,
  fromDateInput,
  presetRange,
  tableBucketLabel,
  toDateInput,
} from './range.js';

function local(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

describe('[usage-statistics/mobile-time-range] 统计时间范围纯函数', () => {
  it('默认今天从本地 0 点到当前时刻', () => {
    const now = local(2026, 3, 15, 9, 30);
    expect(presetRange('today', now)).toEqual({
      from: local(2026, 3, 15),
      to: now + 1,
    });
  });

  it('快捷范围按本地日历计算且左闭右开', () => {
    const now = local(2026, 3, 15, 9, 30);
    expect(presetRange('last7', now)).toEqual({
      from: local(2026, 3, 9),
      to: now + 1,
    });
    expect(presetRange('last30', now)).toEqual({
      from: local(2026, 2, 14),
      to: now + 1,
    });
    expect(presetRange('thisMonth', now)).toEqual({
      from: local(2026, 3, 1),
      to: now + 1,
    });
    expect(presetRange('last90', now)).toEqual({
      from: local(2025, 12, 16),
      to: now + 1,
    });
    expect(presetRange('thisYear', now)).toEqual({
      from: local(2026, 1, 1),
      to: now + 1,
    });
  });

  it('自定义结束日期覆盖当日全天', () => {
    const start = fromDateInput('2026-03-15');
    expect(start).toBe(local(2026, 3, 15));
    expect(endOfDayExclusive(start ?? 0)).toBe(local(2026, 3, 16));
    expect(toDateInput(start ?? 0)).toBe('2026-03-15');
  });

  it('拒绝无效日期输入', () => {
    expect(fromDateInput('2026-02-30')).toBeNull();
    expect(fromDateInput('2026-2-3')).toBeNull();
    expect(fromDateInput('not-a-date')).toBeNull();
  });

  it('桶标签按粒度使用本地时间', () => {
    const ms = local(2026, 3, 15, 9, 5);
    expect(chartBucketLabel(ms, 'month')).toBe('2026-03');
    expect(chartBucketLabel(ms, 'day')).toBe('03-15');
    expect(chartBucketLabel(ms, 'hour')).toBe('03-15 09:00');
    expect(tableBucketLabel(ms, 'month')).toBe('2026-03');
    expect(tableBucketLabel(ms, 'day')).toBe('2026-03-15');
    expect(tableBucketLabel(ms, 'hour')).toBe('2026-03-15 09:00');
  });

  it('图表横轴标签按所选范围省略不会变化的日期单位', () => {
    const ms = local(2026, 3, 15, 9);
    // 同一天：小时粒度只显示小时
    expect(chartAxisLabel(ms, 'hour', local(2026, 3, 15), local(2026, 3, 16))).toBe('09:00');
    // 跨日但同年：小时粒度保留月日
    expect(chartAxisLabel(ms, 'hour', local(2026, 3, 14), local(2026, 3, 16))).toBe('03-15 09:00');
    expect(chartAxisLabel(ms, 'hour', local(2026, 3, 14), local(2026, 3, 16))).not.toContain('2026');
    // 跨年：小时粒度保留年份
    expect(chartAxisLabel(ms, 'hour', local(2025, 12, 20), local(2026, 1, 5))).toBe('2026-03-15 09:00');
    // 同月：日粒度只显示日
    expect(chartAxisLabel(ms, 'day', local(2026, 3, 1), local(2026, 4, 1))).toBe('15');
    // 同年跨月：日粒度显示月日
    expect(chartAxisLabel(ms, 'day', local(2026, 2, 20), local(2026, 3, 20))).toBe('03-15');
    // 跨年：日粒度保留年份
    expect(chartAxisLabel(ms, 'day', local(2025, 12, 20), local(2026, 3, 20))).toBe('2026-03-15');
    // 同年：月粒度只显示月；跨年保留年份
    expect(chartAxisLabel(ms, 'month', local(2026, 1, 1), local(2027, 1, 1))).toBe('03');
    expect(chartAxisLabel(local(2025, 12, 1), 'month', local(2025, 11, 1), local(2026, 3, 1))).toBe(
      '2025-12',
    );
  });
});
