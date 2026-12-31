import { describe, expect, it } from 'vitest';
import { fakeHttp } from '../test-helpers.js';
import type { UsageQueryContext } from '../types.js';
import { createRecipeAdapter, executeUsageRecipe } from './executor.js';
import type { UsageRecipe } from './types.js';

function ctx(overrides: Partial<UsageQueryContext> = {}): UsageQueryContext {
  return {
    apiKey: 'sk-test',
    baseUrl: 'https://api.acme.test/v1',
    now: Date.UTC(2026, 10, 26, 12, 0, 0),
    ...overrides,
  };
}

function recipe(overrides: Partial<UsageRecipe> = {}): UsageRecipe {
  return {
    recipeId: 'acme-balance',
    schemaVersion: 1,
    label: 'Acme 余额',
    match: [{ hostPatterns: ['api.acme.test'] }],
    request: { method: 'GET', path: '/v1/balance', auth: 'bearer' },
    extract: {
      amounts: [
        {
          id: { const: 'balance' },
          label: { const: '余额' },
          unit: { const: 'USD' },
          total: { path: 'balance' },
        },
      ],
    },
    ...overrides,
  };
}

describe('[provider-usage/recipe-origin-restricted] 规则请求 origin 限制', () => {
  it('拒绝协议相对路径与绝对地址且不发送请求', async () => {
    for (const path of ['//evil.example/steal', 'https://evil.example/steal', '/\\evil']) {
      const fake = fakeHttp({ body: { balance: 1 } });
      await expect(
        executeUsageRecipe(
          recipe({ request: { method: 'GET', path, auth: 'bearer' } }),
          ctx(),
          fake.http,
        ),
      ).rejects.toMatchObject({ reason: 'unsupported_provider' });
      expect(fake.requests).toHaveLength(0);
    }
  });

  it('请求保持在配置 baseUrl 的 origin 内', async () => {
    const fake = fakeHttp({ body: { balance: 3 } });
    const report = await executeUsageRecipe(recipe(), ctx(), fake.http);
    expect(fake.requests[0]?.url).toBe('https://api.acme.test/v1/balance');
    expect(fake.requests[0]?.headers.authorization).toBe('Bearer sk-test');
    expect(report.amounts[0]?.total).toBe('3');
  });
});

describe('规则执行器鉴权与请求构造', () => {
  it('支持 bearer/raw/x-api-key/header/none 鉴权', async () => {
    const cases: Array<[UsageRecipe['request'], Record<string, string>]> = [
      [{ method: 'GET', path: '/v1/balance', auth: 'bearer' }, { authorization: 'Bearer sk-test' }],
      [{ method: 'GET', path: '/v1/balance', auth: 'raw' }, { authorization: 'sk-test' }],
      [{ method: 'GET', path: '/v1/balance', auth: 'x-api-key' }, { 'x-api-key': 'sk-test' }],
      [
        { method: 'GET', path: '/v1/balance', auth: 'x-goog-api-key' },
        { 'x-goog-api-key': 'sk-test' },
      ],
      [
        { method: 'GET', path: '/v1/balance', auth: 'header', authHeader: 'api-key' },
        { 'api-key': 'sk-test' },
      ],
      [{ method: 'GET', path: '/v1/balance', auth: 'none' }, {}],
    ];
    for (const [request, expected] of cases) {
      const fake = fakeHttp({ body: { balance: 1 } });
      await executeUsageRecipe(recipe({ request }), ctx(), fake.http);
      const headers = fake.requests[0]?.headers ?? {};
      for (const [key, value] of Object.entries(expected)) {
        expect(headers[key], `${request.auth}:${key}`).toBe(value);
      }
      if (request.auth !== 'raw' && request.auth !== 'bearer') {
        expect(headers.authorization, request.auth).toBeUndefined();
      }
      if (request.auth === 'none') {
        expect(headers['x-api-key']).toBeUndefined();
        expect(headers['x-goog-api-key']).toBeUndefined();
        expect(headers['api-key']).toBeUndefined();
      }
    }
  });

  it('header 鉴权缺少 Header 名时拒绝', async () => {
    const fake = fakeHttp({ body: { balance: 1 } });
    await expect(
      executeUsageRecipe(
        recipe({ request: { method: 'GET', path: '/v1/balance', auth: 'header' } }),
        ctx(),
        fake.http,
      ),
    ).rejects.toMatchObject({ reason: 'unsupported_provider' });
    expect(fake.requests).toHaveLength(0);
  });

  it('合并静态请求头、查询参数与 POST 请求体', async () => {
    const fake = fakeHttp({ body: { balance: 1 } });
    await executeUsageRecipe(
      recipe({
        request: {
          method: 'POST',
          path: '/v1/balance',
          auth: 'bearer',
          headers: { 'X-Tenant': 'demo' },
          query: { 'api-version': '2024-10-21' },
          body: { include: 'all' },
        },
      }),
      ctx(),
      fake.http,
    );
    expect(fake.requests[0]?.url).toBe(
      'https://api.acme.test/v1/balance?api-version=2024-10-21',
    );
    expect(fake.requests[0]?.headers['X-Tenant']).toBe('demo');
    expect(fake.requests[0]?.headers['content-type']).toBe('application/json');
    expect(fake.requests[0]?.body).toBe('{"include":"all"}');
  });
});

describe('规则提取与错误映射', () => {
  it('提取金额、币种、条件过滤与窗口状态', async () => {
    const fake = fakeHttp({
      body: {
        items: [
          { code: 'USD', total: '10.00', active: true },
          { code: 'CNY', total: '20', active: true },
          { code: 'EUR', total: '5', active: false },
        ],
        quota: {
          limit: 100,
          remaining: 70,
          status: 'limited',
          reset_at: '2026-11-26T15:00:00.000Z',
        },
      },
    });
    const report = await executeUsageRecipe(
      recipe({
        checks: [{ when: { path: 'error', exists: true }, fail: 'forbidden' }],
        extract: {
          planName: { path: 'plan' },
          amounts: [
            {
              select: { path: 'items[]', where: { path: 'active', equals: true }, pick: 'all' },
              id: { path: 'code', lower: true },
              label: { path: 'code' },
              unit: { path: 'code' },
              total: { path: 'total' },
            },
          ],
          windows: [
            {
              id: 'monthly',
              label: '每月',
              select: { path: 'quota' },
              usedPercent: {
                mul: [
                  {
                    div: [
                      { sub: [{ path: 'limit' }, { path: 'remaining' }] },
                      { path: 'limit' },
                    ],
                  },
                  { const: 100 },
                ],
              },
              resetsAt: { path: 'reset_at' },
              rateLimitedWhen: { path: 'status', equals: 'limited' },
            },
            {
              id: 'skipped',
              label: '缺失',
              select: { path: 'missing' },
              usedPercent: { const: 10 },
            },
          ],
        },
      }),
      ctx(),
      fake.http,
    );
    expect(report.amounts).toEqual([
      { id: 'usd', label: 'USD', unit: 'USD', total: '10.00' },
      { id: 'cny', label: 'CNY', unit: 'CNY', total: '20' },
    ]);
    expect(report.windows).toEqual([
      {
        id: 'monthly',
        label: '每月',
        usedPercent: 30,
        resetsAt: Date.parse('2026-11-26T15:00:00.000Z'),
        status: 'rate_limited',
      },
    ]);
  });

  it('checks 触发稳定原因', async () => {
    const fake = fakeHttp({ body: { error: 'no plan' } });
    await expect(
      executeUsageRecipe(
        recipe({
          checks: [{ when: { path: 'error', exists: true }, fail: 'not_subscribed' }],
        }),
        ctx(),
        fake.http,
      ),
    ).rejects.toMatchObject({ reason: 'not_subscribed' });
  });

  it('缺失字段返回 malformed_response，空结果按 emptyReason', async () => {
    const malformed = fakeHttp({ body: {} });
    await expect(executeUsageRecipe(recipe(), ctx(), malformed.http)).rejects.toMatchObject({
      reason: 'malformed_response',
    });
    const emptyWindow = fakeHttp({ body: {} });
    await expect(
      executeUsageRecipe(
        recipe({
          extract: {
            emptyReason: 'not_subscribed',
            windows: [{ id: 'w', label: '窗口', usedPercent: { path: 'used' } }],
          },
        }),
        ctx(),
        emptyWindow.http,
      ),
    ).rejects.toMatchObject({ reason: 'not_subscribed' });
    const unauthorized = fakeHttp({ status: 401, body: {} });
    await expect(
      executeUsageRecipe(recipe(), ctx(), unauthorized.http),
    ).rejects.toMatchObject({ reason: 'unauthorized' });
    const limited = fakeHttp({ status: 429, body: {} });
    await expect(executeUsageRecipe(recipe(), ctx(), limited.http)).rejects.toMatchObject({
      reason: 'rate_limited',
    });
    const badJson = fakeHttp({ body: 'not json' });
    await expect(executeUsageRecipe(recipe(), ctx(), badJson.http)).rejects.toMatchObject({
      reason: 'malformed_response',
    });
  });

  it('createRecipeAdapter 暴露规则 id/label 并执行', async () => {
    const adapter = createRecipeAdapter(recipe());
    expect(adapter.id).toBe('acme-balance');
    expect(adapter.label).toBe('Acme 余额');
    expect(adapter.usesBaseUrl).toBe(true);
    const fake = fakeHttp({ body: { balance: 5 } });
    const report = await adapter.query(ctx(), fake.http);
    expect(report.amounts[0]?.total).toBe('5');
  });
});
