import { afterEach, describe, expect, it } from 'vitest';
import type { MobileRequest, MobileUsageStatsResult } from '@agentgo/core/mobile';
import {
  SessionRepository,
  TurnRepository,
  UsageRepository,
} from '../store/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

function local(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

function request(
  method: MobileRequest['method'],
  params: Record<string, unknown>,
): MobileRequest {
  return { kind: 'request', id: `req-${method}`, method, params };
}

function seedUsage(daemon: TestDaemon, createdAt: number): void {
  const db = daemon.handle.db;
  new SessionRepository(db).create({
    agentId: 'claude',
    status: 'completed',
    title: '',
    activeTurnId: null,
    createdAt: 1,
    updatedAt: 1,
    endedAt: null,
    lastUserMessageAt: 1,
  });
  new TurnRepository(db).create({
    sessionId: '1',
    agentId: 'claude',
    clientTurnId: 'c1',
    status: 'completed',
    createdAt,
    endedAt: createdAt + 1,
    error: null,
    usage: null,
    snapshot: {
      turnId: '1',
      modelRef: { providerId: 'anthropic', modelId: 'claude-sonnet-5' },
      effort: 'medium',
      route: 'native',
    },
  });
  new UsageRepository(db).insert({
    sessionId: '1',
    turnId: '1',
    agentId: 'claude',
    providerId: 'anthropic',
    modelId: 'claude-sonnet-5',
    createdAt: createdAt + 1,
    inputTokens: 100,
    cachedInputTokens: 60,
    outputTokens: 10,
    requestCount: 1,
  });
}

describe('[usage-statistics/mobile-relay-method] 移动中继用量统计', () => {
  it('经中继返回当前电脑的真实桶、合计与筛选项', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const from = local(2026, 3, 15, 9);
    const to = local(2026, 3, 15, 10);
    seedUsage(daemon, from + 60_000);

    const result = (await daemon.handle.mobile.dispatch(
      'phone-1',
      request('get_usage_stats', {
        from,
        to,
        granularity: 'hour',
        agentIds: [],
        providerIds: [],
        modelIds: [],
      }),
    )) as MobileUsageStatsResult;

    expect(result.buckets).toEqual([
      {
        start: from,
        inputCachedTokens: 60,
        inputUncachedTokens: 40,
        outputTokens: 10,
        turnCount: 1,
        modelRequestCount: 1,
      },
    ]);
    expect(result.totals).toEqual({
      inputCachedTokens: 60,
      inputUncachedTokens: 40,
      outputTokens: 10,
      turnCount: 1,
      modelRequestCount: 1,
      turnsWithUsage: 1,
    });
    expect(result.agents.map((facet) => facet.id)).toEqual(['claude']);
    expect(result.providers.map((facet) => facet.id)).toEqual(['anthropic']);
    expect(result.models.map((facet) => facet.id)).toEqual(['claude-sonnet-5']);
  });

  it('按 Agent/供应商/模型筛选取交集', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const from = local(2026, 3, 15, 9);
    const to = local(2026, 3, 15, 10);
    seedUsage(daemon, from + 60_000);

    const matching = (await daemon.handle.mobile.dispatch(
      'phone-1',
      request('get_usage_stats', {
        from,
        to,
        granularity: 'hour',
        agentIds: ['claude'],
        providerIds: ['anthropic'],
        modelIds: ['claude-sonnet-5'],
      }),
    )) as MobileUsageStatsResult;
    expect(matching.totals.turnCount).toBe(1);

    const missing = (await daemon.handle.mobile.dispatch(
      'phone-1',
      request('get_usage_stats', {
        from,
        to,
        granularity: 'hour',
        agentIds: ['codex'],
        providerIds: [],
        modelIds: [],
      }),
    )) as MobileUsageStatsResult;
    expect(missing.buckets).toEqual([]);
    expect(missing.totals.turnCount).toBe(0);
  });

  it('非法范围返回可读错误', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    await expect(
      daemon.handle.mobile.dispatch(
        'phone-1',
        request('get_usage_stats', {
          from: 10,
          to: 10,
          granularity: 'hour',
          agentIds: [],
          providerIds: [],
          modelIds: [],
        }),
      ),
    ).rejects.toThrow(/invalid usage statistics range/);
  });

  it('超过 5000 桶返回可读错误', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    await expect(
      daemon.handle.mobile.dispatch(
        'phone-1',
        request('get_usage_stats', {
          from: 0,
          to: 5_001 * 3_600_000,
          granularity: 'hour',
          agentIds: [],
          providerIds: [],
          modelIds: [],
        }),
      ),
    ).rejects.toThrow(/exceeds 5000 buckets/);
  });
});
