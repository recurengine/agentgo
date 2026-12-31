import { describe, expect, it } from 'vitest';
import { volcengineAdapter } from './volcengine.js';
import { fakeHttp } from '../test-helpers.js';
import type { UsageQueryContext } from '../types.js';

function ctx(overrides: Partial<UsageQueryContext> = {}): UsageQueryContext {
  return {
    apiKey: '',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
    now: Date.UTC(2026, 0, 1, 0, 0, 0),
    extraCredentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET' },
    ...overrides,
  };
}

describe('[provider-usage/volcengine-signature] 火山方舟签名与额度', () => {
  it('固定输入产生确定性签名与请求头', async () => {
    const fake = fakeHttp({
      body: {
        Result: {
          PlanType: 'Pro',
          AFPFiveHour: { Quota: 100, Used: 25, ResetTime: 1_796_000_000 },
          AFPWeekly: { Quota: 500, Used: 200 },
          AFPMonthly: { Quota: 2000, Used: 500 },
        },
      },
    });
    const report = await volcengineAdapter.query(ctx(), fake.http);
    expect(fake.requests[0]).toMatchObject({
      method: 'POST',
      url: 'https://open.volcengineapi.com/?Action=GetAFPUsage&Region=cn-beijing&Version=2024-01-01',
    });
    expect(fake.requests[0]?.headers['X-Date']).toBe('20260101T000000Z');
    expect(fake.requests[0]?.headers['X-Content-Sha256']).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(fake.requests[0]?.headers.Authorization).toBe(
      'HMAC-SHA256 Credential=AKID/20260101/cn-beijing/ark/request, ' +
        'SignedHeaders=host;x-date;x-content-sha256;content-type, ' +
        'Signature=4bcdd471c14acf55203d8a2e57b6eef2e8c482e8b49f626d875be7488951b614',
    );
    expect(report.windows.map((item) => [item.id, item.usedPercent])).toEqual([
      ['five_hour', 25],
      ['weekly_limit', 40],
      ['monthly', 25],
    ]);
    expect(report.planName).toBe('Agent Plan Pro');
  });

  it('AFP 为空时回退 Coding Plan', async () => {
    const fake = fakeHttp(
      { body: { Result: {} } },
      {
        body: {
          Result: {
            QuotaUsage: [
              { Level: 'session', Percent: 40, ResetTime: 1_796_000_000 },
              { Level: 'weekly', Percent: 70 },
              { Level: 'monthly', Percent: 20 },
            ],
          },
        },
      },
    );
    const report = await volcengineAdapter.query(ctx(), fake.http);
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[1]?.url).toContain('Action=GetCodingPlanUsage');
    expect(report.windows.map((item) => item.usedPercent)).toEqual([40, 70, 20]);
    expect(report.planName).toBe('Coding Plan');
  });

  it('缺少 AK/SK 返回 credential_missing 且不请求', async () => {
    const fake = fakeHttp();
    const base = ctx();
    const withoutCredentials: UsageQueryContext = {
      apiKey: base.apiKey,
      baseUrl: base.baseUrl,
      now: base.now,
    };
    await expect(
      volcengineAdapter.query(withoutCredentials, fake.http),
    ).rejects.toMatchObject({ reason: 'credential_missing' });
    expect(fake.requests).toHaveLength(0);
  });

  it('签名/鉴权错误信封映射 credential_expired', async () => {
    const fake = fakeHttp({
      status: 400,
      body: {
        ResponseMetadata: {
          Error: { Code: 'InvalidAuthorization', Message: 'signature mismatch' },
        },
      },
    });
    await expect(volcengineAdapter.query(ctx(), fake.http)).rejects.toMatchObject({
      reason: 'credential_expired',
    });
  });
});
