import { describe, expect, it } from 'vitest';
import {
  MAX_USAGE_BUCKETS,
  adaptiveGranularity,
  addTokenUsage,
  aggregateUsageStats,
  bucketStart,
  countUsageBuckets,
  nextBucketStart,
  presetRange,
  tokenCounts,
  type UsageStatRecord,
  type UsageStatTurn,
} from './index.js';

function local(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

function turn(
  turnId: string,
  createdAt: number,
  agentId = 'claude',
  providerId = 'anthropic',
  modelId = 'claude-sonnet',
): UsageStatTurn {
  return { turnId, createdAt, agentId, providerId, modelId };
}

function record(
  turnId: string,
  createdAt: number,
  usage: UsageStatRecord['usage'],
  agentId = 'claude',
  providerId = 'anthropic',
  modelId = 'claude-sonnet',
): UsageStatRecord {
  return { turnId, createdAt, agentId, providerId, modelId, usage };
}

describe('[usage-statistics/granularity] 本地日历分桶', () => {
  it('月/日/小时桶从本地日历边界开始', () => {
    const ms = local(2026, 3, 15, 10, 42);
    expect(bucketStart(ms, 'hour')).toBe(local(2026, 3, 15, 10));
    expect(bucketStart(ms, 'day')).toBe(local(2026, 3, 15));
    expect(bucketStart(ms, 'month')).toBe(local(2026, 3, 1));

    expect(nextBucketStart(local(2026, 3, 15, 10), 'hour')).toBe(local(2026, 3, 15, 11));
    expect(nextBucketStart(local(2026, 3, 15), 'day')).toBe(local(2026, 3, 16));
    expect(nextBucketStart(local(2026, 1, 31), 'month')).toBe(local(2026, 2, 1));
  });

  it('按左闭右开区间计算桶数', () => {
    expect(countUsageBuckets(local(2026, 3, 15, 10, 30), local(2026, 3, 15, 13), 'hour')).toBe(3);
    expect(countUsageBuckets(local(2026, 3, 15, 0, 1), local(2026, 3, 16, 0), 'day')).toBe(1);
    expect(countUsageBuckets(local(2026, 1, 31, 12), local(2026, 3, 1), 'month')).toBe(2);
    expect(countUsageBuckets(local(2026, 3, 15), local(2026, 3, 15), 'day')).toBe(0);
    expect(countUsageBuckets(local(2026, 3, 16), local(2026, 3, 15), 'day')).toBe(0);
    expect(
      countUsageBuckets(local(2020, 1, 1), local(2021, 1, 1), 'hour'),
    ).toBeGreaterThan(MAX_USAGE_BUCKETS);
  });
});

describe('[usage-statistics/adaptive-granularity-thresholds] 自适应粒度分档', () => {
  const from = local(2026, 3, 1);

  it('3 天及以内用小时，4 天用日', () => {
    expect(adaptiveGranularity(from, local(2026, 3, 4))).toBe('hour');
    expect(adaptiveGranularity(from, local(2026, 3, 5))).toBe('day');
  });

  it('90 天及以内用日，91 天用月', () => {
    expect(adaptiveGranularity(from, local(2026, 5, 30))).toBe('day');
    expect(adaptiveGranularity(from, local(2026, 5, 31))).toBe('month');
    expect(adaptiveGranularity(local(2026, 1, 1), local(2027, 1, 1))).toBe('month');
  });

  it('非法或空区间防御性返回小时', () => {
    expect(adaptiveGranularity(from, from)).toBe('hour');
    expect(adaptiveGranularity(local(2026, 3, 2), from)).toBe('hour');
    expect(adaptiveGranularity(Number.NaN, from)).toBe('hour');
  });

  it('快捷范围映射由范围长度决定', () => {
    const now = local(2026, 12, 8, 12);
    const expected = {
      today: 'hour',
      last7: 'day',
      last30: 'day',
      thisMonth: 'day',
      last90: 'day',
      thisYear: 'month',
    } as const;
    for (const [key, value] of Object.entries(expected)) {
      const range = presetRange(key as keyof typeof expected, now);
      expect(adaptiveGranularity(range.from, range.to)).toBe(value);
    }
  });
});

describe('[usage-statistics/long-turn] 长 turn 跨桶', () => {
  it('token 按响应时间分布，回合数只在开始桶', () => {
    const result = aggregateUsageStats(
      {
        turns: [turn('t1', local(2026, 3, 15, 23, 50))],
        usages: [
          record('t1', local(2026, 3, 15, 23, 55), {
            inputTokens: 100,
            cachedInputTokens: 60,
            outputTokens: 10,
          }),
          record('t1', local(2026, 3, 16, 0, 10), {
            inputTokens: 50,
            outputTokens: 5,
          }),
        ],
      },
      {
        from: local(2026, 3, 15),
        to: local(2026, 3, 17),
        granularity: 'day',
      },
    );

    expect(result.buckets).toHaveLength(2);
    expect(result.buckets[0]).toEqual({
      start: local(2026, 3, 15),
      inputCachedTokens: 60,
      inputUncachedTokens: 40,
      outputTokens: 10,
      turnCount: 1,
      modelRequestCount: 1,
    });
    expect(result.buckets[1]).toEqual({
      start: local(2026, 3, 16),
      inputCachedTokens: 0,
      inputUncachedTokens: 50,
      outputTokens: 5,
      turnCount: 0,
      modelRequestCount: 1,
    });
    expect(result.totals).toEqual({
      inputCachedTokens: 60,
      inputUncachedTokens: 90,
      outputTokens: 15,
      turnCount: 1,
      modelRequestCount: 2,
      turnsWithUsage: 1,
    });
  });

  it('跨月 turn 的用量进入下一个月桶', () => {
    const result = aggregateUsageStats(
      {
        turns: [turn('t1', local(2026, 1, 31, 23, 50))],
        usages: [
          record('t1', local(2026, 1, 31, 23, 55), { inputTokens: 10, outputTokens: 1 }),
          record('t1', local(2026, 2, 1, 0, 10), { inputTokens: 20, outputTokens: 2 }),
        ],
      },
      {
        from: local(2026, 1, 1),
        to: local(2026, 3, 1),
        granularity: 'month',
      },
    );

    expect(result.buckets.map((bucket) => bucket.start)).toEqual([
      local(2026, 1, 1),
      local(2026, 2, 1),
    ]);
    expect(result.buckets[0]?.turnCount).toBe(1);
    expect(result.buckets[0]?.inputUncachedTokens).toBe(10);
    expect(result.buckets[1]?.turnCount).toBe(0);
    expect(result.buckets[1]?.inputUncachedTokens).toBe(20);
  });
});

describe('[usage-statistics/metrics] 指标口径', () => {
  it('缓存命中大于总输入时未命中按 0 计', () => {
    expect(
      tokenCounts({ inputTokens: 10, cachedInputTokens: 20, outputTokens: 5, requestCount: 2 }),
    ).toEqual({
      inputCachedTokens: 10,
      inputUncachedTokens: 0,
      outputTokens: 5,
      modelRequestCount: 2,
    });
  });

  it('缺失请求数时每条记录按 1 次模型请求计', () => {
    expect(tokenCounts({ inputTokens: 3, outputTokens: 1 }).modelRequestCount).toBe(1);
  });

  it('turn 总数包含没有 usage 的 turn，但不伪造 token', () => {
    const result = aggregateUsageStats(
      {
        turns: [
          turn('t1', local(2026, 3, 15, 9)),
          turn('t2', local(2026, 3, 15, 10), 'kimi', 'kimi', 'kimi-k2'),
        ],
        usages: [record('t1', local(2026, 3, 15, 9, 1), { inputTokens: 10, outputTokens: 2 })],
      },
      {
        from: local(2026, 3, 15),
        to: local(2026, 3, 16),
        granularity: 'day',
      },
    );

    expect(result.totals.turnCount).toBe(2);
    expect(result.totals.turnsWithUsage).toBe(1);
    expect(result.totals.inputCachedTokens).toBe(0);
    expect(result.totals.inputUncachedTokens).toBe(10);
    expect(result.totals.outputTokens).toBe(2);
    expect(result.totals.modelRequestCount).toBe(1);
  });

  it('只有 usage 没有新 turn 时仍产生用量桶', () => {
    const result = aggregateUsageStats(
      {
        turns: [],
        usages: [record('t1', local(2026, 3, 15, 12), { inputTokens: 7, outputTokens: 3 })],
      },
      {
        from: local(2026, 3, 15),
        to: local(2026, 3, 16),
        granularity: 'day',
      },
    );

    expect(result.buckets).toHaveLength(1);
    expect(result.buckets[0]?.turnCount).toBe(0);
    expect(result.buckets[0]?.inputUncachedTokens).toBe(7);
    expect(result.totals.turnCount).toBe(0);
    expect(result.totals.turnsWithUsage).toBe(1);
  });

  it('缺失 usage 字段按 0 计', () => {
    expect(tokenCounts({})).toEqual({
      inputCachedTokens: 0,
      inputUncachedTokens: 0,
      outputTokens: 0,
      modelRequestCount: 1,
    });
  });

  it('累计只增加存在的字段', () => {
    expect(addTokenUsage({ inputTokens: 10 }, { outputTokens: 2 })).toEqual({
      inputTokens: 10,
      outputTokens: 2,
    });
    expect(addTokenUsage({ inputTokens: 10 }, { inputTokens: 5 })).toEqual({
      inputTokens: 15,
    });
  });
});

describe('[usage-statistics/filters] 维度筛选与 facets', () => {
  const turns = [
    turn('t1', local(2026, 3, 15, 9), 'claude', 'anthropic', 'claude-sonnet'),
    turn('t2', local(2026, 3, 15, 10), 'codex', 'openai', 'gpt-5'),
    turn('t3', local(2026, 3, 16, 10), 'kimi', 'kimi', 'kimi-k2'),
  ];
  const usages = [
    record('t1', local(2026, 3, 15, 9, 1), { inputTokens: 10 }, 'claude', 'anthropic', 'claude-sonnet'),
    record('t2', local(2026, 3, 15, 10, 1), { inputTokens: 20 }, 'codex', 'openai', 'gpt-5'),
    record('t3', local(2026, 3, 16, 10, 1), { inputTokens: 30 }, 'kimi', 'kimi', 'kimi-k2'),
  ];
  const range = { from: local(2026, 3, 15), to: local(2026, 3, 17), granularity: 'day' as const };

  it('多个维度取交集', () => {
    const result = aggregateUsageStats(
      { turns, usages },
      { ...range, agentIds: ['claude'], providerIds: ['anthropic'], modelIds: ['claude-sonnet'] },
    );
    expect(result.totals.turnCount).toBe(1);
    expect(result.totals.inputUncachedTokens).toBe(10);
    expect(result.buckets).toHaveLength(1);
  });

  it('facets 不受维度筛选影响，且合并 turn 与 usage 的来源', () => {
    const result = aggregateUsageStats(
      { turns, usages: usages.filter((item) => item.turnId !== 't3') },
      { ...range, agentIds: ['claude'] },
    );
    expect(result.facets.agentIds).toEqual(['claude', 'codex', 'kimi']);
    expect(result.facets.providerIds).toEqual(['anthropic', 'kimi', 'openai']);
    expect(result.facets.modelIds).toEqual(['claude-sonnet', 'gpt-5', 'kimi-k2']);
  });

  it('时间范围外的数据不进入桶或 facets', () => {
    const result = aggregateUsageStats(
      {
        turns: [turn('outside', local(2026, 2, 1))],
        usages: [record('outside', local(2026, 2, 1), { inputTokens: 99 })],
      },
      { ...range },
    );
    expect(result.buckets).toEqual([]);
    expect(result.facets.agentIds).toEqual([]);
    expect(result.totals).toEqual({
      inputCachedTokens: 0,
      inputUncachedTokens: 0,
      outputTokens: 0,
      turnCount: 0,
      modelRequestCount: 0,
      turnsWithUsage: 0,
    });
  });

  it('空维度数组表示不过滤', () => {
    const result = aggregateUsageStats(
      { turns, usages },
      { ...range, agentIds: [], providerIds: [], modelIds: [] },
    );
    expect(result.totals.turnCount).toBe(3);
  });

  it('无效区间抛出 RangeError', () => {
    expect(() =>
      aggregateUsageStats({ turns: [], usages: [] }, { ...range, to: range.from }),
    ).toThrow(RangeError);
  });
});
