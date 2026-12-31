import { describe, expect, it } from 'vitest';
import { codingPlanAdapters } from './coding-plans.js';
import { fakeHttp } from '../test-helpers.js';
import type { UsageQueryContext } from '../types.js';

const adapter = (id: string) => {
  const found = codingPlanAdapters.find((item) => item.id === id);
  if (found === undefined) throw new Error(`missing adapter ${id}`);
  return found;
};

function ctx(baseUrl: string, overrides: Partial<UsageQueryContext> = {}): UsageQueryContext {
  return {
    apiKey: 'sk-test',
    baseUrl,
    now: Date.UTC(2026, 10, 26, 12, 0, 0),
    ...overrides,
  };
}

describe('[provider-usage/coding-plan-providers] 套餐额度供应商', () => {
  it('Kimi 5 小时与周窗口', async () => {
    const { http } = fakeHttp({
      body: {
        limits: [
          {
            detail: {
              limit: 100,
              remaining: 60,
              resetTime: '2026-11-26T15:00:00.000Z',
            },
          },
        ],
        usage: { limit: 500, remaining: 300, resetTime: '2026-11-30T00:00:00.000Z' },
      },
    });
    const report = await adapter('kimi-coding').query(
      ctx('https://api.kimi.com/coding/v1'),
      http,
    );
    expect(report.windows.map((item) => [item.id, item.usedPercent])).toEqual([
      ['five_hour', 40],
      ['weekly_limit', 40],
    ]);
    expect(report.windows[0]?.resetsAt).toBe(Date.parse('2026-11-26T15:00:00.000Z'));
  });

  it('智谱个人套餐按 unit 分类且无套餐时回落余额', async () => {
    const plan = fakeHttp({
      body: {
        success: true,
        data: {
          level: 'Pro',
          limits: [
            { type: 'TOKENS_LIMIT', unit: 3, percentage: 30, nextResetTime: 1_796_000_000_000 },
            { type: 'TOKENS_LIMIT', unit: 6, percentage: 60, nextResetTime: 1_796_600_000_000 },
          ],
        },
      },
    });
    const report = await adapter('zhipu-plan').query(
      ctx('https://open.bigmodel.cn/api/paas/v4'),
      plan.http,
    );
    expect(report.planName).toBe('Pro');
    expect(report.windows.map((item) => item.usedPercent)).toEqual([30, 60]);

    const fallback = fakeHttp(
      { body: { success: false, msg: '当前用户不存在coding plan' } },
      { body: { success: true, data: { availableBalance: 12 } } },
    );
    const balance = await adapter('zhipu-plan').query(
      ctx('https://open.bigmodel.cn/api/paas/v4'),
      fallback.http,
    );
    expect(balance.amounts[0]?.total).toBe('12');
    expect(fallback.requests[1]?.url).toContain('/api/biz/account/');
  });

  it('智谱团队版要求组织与项目并附加请求头', async () => {
    const fake = fakeHttp({
      body: {
        success: true,
        data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, percentage: 10 }] },
      },
    });
    const report = await adapter('zhipu-team-plan').query(
      ctx('https://open.bigmodel.cn', {
        variant: 'team',
        organizationId: 'org-1',
        projectId: 'project-1',
      }),
      fake.http,
    );
    expect(report.windows[0]?.usedPercent).toBe(10);
    expect(fake.requests[0]?.url).toContain('type=2');
    expect(fake.requests[0]?.headers['bigmodel-organization']).toBe('org-1');
    expect(fake.requests[0]?.headers['bigmodel-project']).toBe('project-1');
  });

  it('MiniMax 国内/国际端点与周状态', async () => {
    const fake = fakeHttp({
      body: {
        base_resp: { status_code: 0 },
        model_remains: [
          {
            model_name: 'general',
            current_interval_remaining_percent: 70,
            end_time: 1_796_000_000_000,
            current_weekly_status: 2,
            current_weekly_remaining_percent: 0,
            weekly_end_time: 1_796_600_000_000,
          },
        ],
      },
    });
    const report = await adapter('minimax-cn-plan').query(
      ctx('https://api.minimax.cn/v1'),
      fake.http,
    );
    expect(fake.requests[0]?.url).toBe(
      'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains',
    );
    expect(report.windows.map((item) => [item.usedPercent, item.status])).toEqual([
      [30, 'ok'],
      [100, 'rate_limited'],
    ]);
  });

  it('ZenMux 百分比与计划名', async () => {
    const { http } = fakeHttp({
      body: {
        success: true,
        data: {
          quota_5_hour: { usage_percentage: 0.3, resets_at: '2026-11-26T15:00:00Z' },
          quota_7_day: { usage_percentage: 0.6, resets_at: '2026-11-30T00:00:00Z' },
          plan: { tier: 'Tier 2' },
        },
      },
    });
    const report = await adapter('zenmux-plan').query(
      ctx('https://zenmux.ai/api/v1'),
      http,
    );
    expect(report.planName).toBe('Tier 2');
    expect(report.windows.map((item) => item.usedPercent)).toEqual([30, 60]);
  });

  it('OpenCode Go 三窗口、限流与零用量丢弃重置时间', async () => {
    const fake = fakeHttp({
      body: {
        usage: {
          rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-26T15:00:00Z' },
          weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-30T00:00:00Z' },
          monthly: { status: 'ok', percent: 0, resetsAt: '2026-12-01T00:00:00Z' },
        },
      },
    });
    const report = await adapter('opencode-go').query(
      ctx('https://opencode.ai/inference/go/openai/v1'),
      fake.http,
    );
    expect(report.windows.map((item) => item.id)).toEqual([
      'five_hour',
      'weekly_limit',
      'monthly',
    ]);
    expect(report.windows[1]?.status).toBe('rate_limited');
    expect(report.windows[2]?.resetsAt).toBeUndefined();
    expect(fake.requests[0]?.url).toBe('https://opencode.ai/inference/go/v1/usage');
  });

  it('OpenCode Go 403 表示未订阅', async () => {
    const { http } = fakeHttp({ status: 403, body: {} });
    await expect(
      adapter('opencode-go').query(ctx('https://opencode.ai/inference/go'), http),
    ).rejects.toMatchObject({ reason: 'not_subscribed' });
  });

  it('Command Code 多步请求与月度/窗口额度', async () => {
    const fake = fakeHttp(
      { body: { org: { id: 'org-1' } } },
      {
        body: {
          credits: {
            monthlyCredits: 10,
            purchasedCredits: 5,
            freeCredits: 0,
            planId: 'pro',
            windowLimits: {
              limited: true,
              fiveHour: { used: 1, cap: 4, resetAt: '2026-11-26T15:00:00Z' },
              weekly: { used: 2, cap: 10, resetAt: '2026-11-30T00:00:00Z' },
            },
          },
        },
      },
      {
        body: {
          data: {
            currentPeriodStart: '2026-11-01T00:00:00Z',
            currentPeriodEnd: '2026-12-01T00:00:00Z',
            planId: 'pro',
          },
        },
      },
      { body: { totalCost: 5 } },
    );
    const report = await adapter('command-code-plan').query(
      ctx('https://api.commandcode.ai/provider'),
      fake.http,
    );
    expect(fake.requests).toHaveLength(4);
    expect(fake.requests[1]?.url).toContain('orgId=org-1');
    expect(fake.requests[3]?.url).toContain('since=2026-11-01');
    expect(report.windows.map((item) => item.usedPercent)).toEqual([25, 20, 25]);
    expect(report.planName).toBe('pro');
  });

  it('Ollama Cloud 新套餐折算月度比例', async () => {
    const { http } = fakeHttp({
      body: {
        included: {
          balance_usd: 4,
          allowance_usd: 10,
          period: { until: '2026-12-01T00:00:00Z' },
        },
      },
    });
    const report = await adapter('ollama-cloud').query(
      ctx('https://ollama.com/v1'),
      http,
    );
    expect(report.windows[0]).toMatchObject({ id: 'monthly', usedPercent: 60 });
  });

  it('MiMo Token Plan 额度比例', async () => {
    const { http } = fakeHttp({
      body: {
        quota: { total_credits: 100, used_credits: 25 },
        period: { end_at: '2026-12-01 00:00:00' },
      },
    });
    const report = await adapter('mimo-token-plan').query(
      ctx('https://token-plan-cn.xiaomimimo.com/v1'),
      http,
    );
    expect(report.windows[0]?.usedPercent).toBe(25);
    expect(report.windows[0]?.resetsAt).toBe(Date.UTC(2026, 11, 1));
  });

  it('缺少字段返回 malformed_response', async () => {
    const { http } = fakeHttp({ body: { usage: {} } });
    await expect(
      adapter('opencode-go').query(ctx('https://opencode.ai/inference/go'), http),
    ).rejects.toMatchObject({ reason: 'malformed_response' });
  });
});
