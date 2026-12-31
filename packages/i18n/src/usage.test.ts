import { describe, expect, it } from 'vitest';
import { en, messages as zh } from './index.js';
import {
  formatUsageMoney,
  formatUsagePercent,
  formatUsageReason,
  formatUsageSummary,
  usageRemainingPercent,
  usageWindowLabel,
  type UsageView,
} from './usage.js';

function usage(overrides: Partial<UsageView> = {}): UsageView {
  return {
    state: 'available',
    reason: '',
    planName: '',
    amounts: [],
    windows: [],
    fetchedAt: 1,
    stale: false,
    staleReason: '',
    ...overrides,
  };
}

describe('[provider-usage/mobile-list-summary] 余量展示格式化', () => {
  it('金额带币种符号', () => {
    expect(formatUsageMoney('110.00', 'CNY', 'zh-CN')).toBe('¥110.00');
    expect(formatUsageMoney('12.5', 'USD', 'en')).toBe('$12.50');
    expect(formatUsageMoney('', 'CNY', 'zh-CN')).toBe('—');
    expect(formatUsageMoney('42', 'credits', 'zh-CN')).toBe('42 credits');
  });

  it('摘要优先金额，其次额度窗口', () => {
    const copy = zh.desktop.usage;
    expect(
      formatUsageSummary(
        usage({
          amounts: [
            {
              id: 'cny',
              label: '人民币',
              unit: 'CNY',
              total: '110.00',
              granted: '10.00',
              toppedUp: '100.00',
              used: '',
            },
          ],
        }),
        'zh-CN',
        copy,
      ),
    ).toBe('余额 ¥110.00');

    expect(
      formatUsageSummary(
        usage({
          windows: [
            { id: 'five_hour', label: '5 小时', usedPercent: 30, resetsAt: 0, status: 'ok' },
            { id: 'weekly_limit', label: '每周', usedPercent: 100, resetsAt: 0, status: 'rate_limited' },
          ],
        }),
        'zh-CN',
        copy,
      ),
    ).toBe('5h 70% · week 已用完');
  });

  it('不可用显示原因，unsupported 与空结果不显示', () => {
    const copy = en.desktop.usage;
    expect(
      formatUsageSummary(
        usage({ state: 'unavailable', reason: 'unauthorized' }),
        'en',
        copy,
      ),
    ).toBe('Invalid API key');
    expect(
      formatUsageSummary(
        usage({ state: 'unavailable', reason: 'custom_reason' }),
        'en',
        copy,
      ),
    ).toBe('custom_reason');
    expect(formatUsageSummary(usage({ state: 'unsupported' }), 'en', copy)).toBeNull();
    expect(formatUsageSummary(usage(), 'en', copy)).toBeNull();
    expect(formatUsageSummary(undefined, 'en', copy)).toBeNull();
  });

  it('未知原因回退到 unknown 文案', () => {
    expect(formatUsageReason('', zh.desktop.usage.reasons)).toBe('查询失败');
  });

  it('剩余百分比与百分比格式', () => {
    expect(usageRemainingPercent({ usedPercent: 30 })).toBe(70);
    expect(usageRemainingPercent({ usedPercent: 150 })).toBe(0);
    expect(formatUsagePercent(70)).toBe('70');
    expect(formatUsagePercent(66.7)).toBe('66.7');
  });
});

describe('[provider-usage/mobile-detail-display] 余量窗口标签', () => {
  it.each([
    ['five_hour', '5h'],
    ['weekly_limit', 'week'],
    ['seven_day', 'week'],
    ['seven_day_opus', 'week Opus'],
    ['seven_day_sonnet', 'week Sonnet'],
    ['seven_day_fable', 'week Fable'],
    ['monthly', 'month'],
    ['thirty_day', 'month'],
    ['credits', 'credits'],
    ['6_hour', '6h'],
    ['2_day', '2d'],
  ])('%s -> %s', (id, expected) => {
    expect(usageWindowLabel({ id, label: '' })).toBe(expected);
  });

  it('未知窗口回退到 Daemon 标签', () => {
    expect(usageWindowLabel({ id: 'gemini_pro', label: 'Pro' })).toBe('Pro');
  });
});
