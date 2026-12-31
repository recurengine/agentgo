import { describe, expect, it } from 'vitest';
import {
  queryClaudeOfficialUsage,
  queryCodexOfficialUsage,
  queryGeminiOfficialUsage,
} from './official.js';
import { fakeHttp } from './test-helpers.js';

describe('[provider-usage/official-subscriptions] 官方订阅额度解析', () => {
  it('Claude 窗口、模型专属周限额与超额用量', async () => {
    const { http } = fakeHttp({
      body: {
        five_hour: { utilization: 30, resets_at: '2026-11-26T15:00:00Z' },
        seven_day: { utilization: 55, resets_at: '2026-11-30T00:00:00Z' },
        limits: [
          {
            kind: 'weekly_scoped',
            group: 'weekly',
            percent: 70,
            resets_at: '2026-11-30T00:00:00Z',
            scope: { model: { display_name: 'Opus' } },
          },
        ],
        extra_usage: {
          is_enabled: true,
          monthly_limit: 50,
          used_credits: 12,
          currency: 'USD',
        },
      },
    });
    const report = await queryClaudeOfficialUsage('token', http);
    expect(report.windows.map((item) => [item.id, item.usedPercent])).toEqual([
      ['five_hour', 30],
      ['seven_day', 55],
      ['seven_day_opus', 70],
    ]);
    expect(report.amounts[0]).toMatchObject({
      id: 'extra_usage',
      total: '50',
      used: '12',
      unit: 'USD',
    });
  });

  it('Codex 主/次窗口、计划名与 Credits', async () => {
    const { http } = fakeHttp({
      body: {
        plan_type: 'pro',
        rate_limit: {
          primary_window: {
            used_percent: 25,
            limit_window_seconds: 18000,
            reset_at: 1_796_000_000,
          },
          secondary_window: {
            used_percent: 0,
            limit_window_seconds: 604800,
            reset_at: 1_796_600_000,
          },
        },
        credits: { has_credits: true, unlimited: false, balance: '62.5' },
      },
    });
    const report = await queryCodexOfficialUsage('token', 'account-1', http);
    expect(report.planName).toBe('Pro 200');
    expect(report.windows.map((item) => [item.id, item.usedPercent])).toEqual([
      ['five_hour', 25],
      ['weekly_limit', 0],
    ]);
    expect(report.windows[1]?.resetsAt).toBeUndefined();
    expect(report.amounts[0]).toMatchObject({ id: 'credits', total: '62.5' });
  });

  it('Gemini 先 loadCodeAssist 再按模型分类取最低剩余', async () => {
    const fake = fakeHttp(
      { body: { cloudaicompanionProject: { id: 'project-1' } } },
      {
        body: {
          buckets: [
            { modelId: 'gemini-pro', remainingFraction: 0.4, resetTime: '2026-11-26T15:00:00Z' },
            { modelId: 'gemini-pro-latest', remainingFraction: 0.2 },
            { modelId: 'gemini-flash', remainingFraction: 0.8 },
          ],
        },
      },
    );
    const report = await queryGeminiOfficialUsage('token', fake.http);
    expect(fake.requests[0]?.url).toContain('loadCodeAssist');
    expect(fake.requests[1]?.body).toContain('project-1');
    expect(report.windows.map((item) => [item.id, item.usedPercent])).toEqual([
      ['gemini_pro', 80],
      ['gemini_flash', 20],
    ]);
  });

  it('401 映射 credential_expired', async () => {
    const { http } = fakeHttp({ status: 401, body: {} });
    await expect(queryClaudeOfficialUsage('token', http)).rejects.toMatchObject({
      reason: 'credential_expired',
    });
  });
});
