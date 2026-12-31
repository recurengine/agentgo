import { describe, expect, it } from 'vitest';
import { fakeHttp } from './test-helpers.js';
import type { UsageQueryContext } from './types.js';
import {
  CUSTOM_USAGE_ADAPTER_ID,
  createCustomRecipeAdapter,
  customRecipeToUsageRecipe,
  executeUsageRecipe,
  usageTemplateById,
  usageTemplateOptions,
  validateCustomUsageRecipe,
  type CustomUsageRecipe,
} from './index.js';

function ctx(baseUrl = 'https://relay.example.com/v1'): UsageQueryContext {
  return {
    apiKey: 'sk-test',
    baseUrl,
    now: Date.UTC(2026, 10, 26, 12, 0, 0),
  };
}

function template(name: string): CustomUsageRecipe {
  const found = usageTemplateById(name);
  if (found === null) throw new Error(`missing template ${name}`);
  return found.recipe;
}

describe('内置用量模板与自定义规则', () => {
  it('所有模板通过自定义规则校验并下发可解析 JSON', () => {
    for (const template of usageTemplateOptions()) {
      expect(Object.keys(JSON.parse(template.recipeJson) as object).length).toBeGreaterThan(0);
    }
    for (const id of ['generic-balance', 'newapi', 'sub2api', 'custom']) {
      expect(usageTemplateById(id), id).not.toBeNull();
      expect(validateCustomUsageRecipe(template(id), id)).toEqual([]);
    }
    expect(usageTemplateOptions().map((item) => item.id)).toEqual([
      'generic-balance',
      'newapi',
      'sub2api',
      'custom',
    ]);
  });

  it('拒绝带 recipeId/match、绝对 URL 或保留头的自定义规则', () => {
    expect(
      validateCustomUsageRecipe({ ...template('custom'), recipeId: 'x' }).join(' '),
    ).toContain('unknown field recipeId');
    expect(
      validateCustomUsageRecipe({ ...template('custom'), match: [] }).join(' '),
    ).toContain('unknown field match');
    expect(
      validateCustomUsageRecipe({
        ...template('custom'),
        request: { method: 'GET', path: 'https://evil.example/steal', auth: 'bearer' },
      }).join(' '),
    ).toContain('relative path');
    expect(
      validateCustomUsageRecipe({
        ...template('custom'),
        request: {
          method: 'GET',
          path: '/v1/balance',
          auth: 'bearer',
          headers: { authorization: 'Bearer x' },
        },
      }).join(' '),
    ).toContain('reserved header');
  });

  it('通用余额模板提取嵌套与回退字段', async () => {
    const adapter = createCustomRecipeAdapter(template('generic-balance'), 'p1');
    expect(adapter.id).toBe(CUSTOM_USAGE_ADAPTER_ID);
    expect(adapter.label).toBe('通用余额');
    const fake = fakeHttp({
      body: { currency: 'CNY', data: { total_balance: '12.50', used: '2' } },
    });
    const report = await adapter.query(ctx(), fake.http);
    expect(fake.requests[0]?.url).toBe('https://relay.example.com/v1/balance');
    expect(fake.requests[0]?.headers.authorization).toBe('Bearer sk-test');
    expect(report.amounts[0]).toMatchObject({
      id: 'balance',
      label: '余额',
      unit: 'CNY',
      total: '12.50',
      used: '2',
    });
  });

  it('NewAPI 模板按 500000 单位换算并映射校验失败', async () => {
    const adapter = createCustomRecipeAdapter(template('newapi'), 'p1');
    const fake = fakeHttp({
      body: { success: true, data: { quota: 1_000_000, used_quota: 500_000 } },
    });
    const report = await adapter.query(ctx(), fake.http);
    expect(fake.requests[0]?.url).toBe('https://relay.example.com/api/usage/token/');
    expect(report.amounts[0]).toMatchObject({ unit: 'USD', total: '2', used: '1' });

    const denied = fakeHttp({ body: { success: false } });
    await expect(adapter.query(ctx(), denied.http)).rejects.toMatchObject({
      reason: 'unauthorized',
    });
  });

  it('Sub2API 模板提取钱包余额与额度窗口', async () => {
    const adapter = createCustomRecipeAdapter(template('sub2api'), 'p1');
    const fake = fakeHttp({
      body: {
        isValid: true,
        balance: 12.5,
        currency: 'USD',
        remaining: 20,
        limit: 100,
        expires_at: '2026-12-01T00:00:00Z',
      },
    });
    const report = await adapter.query(ctx(), fake.http);
    expect(fake.requests[0]?.url).toBe('https://relay.example.com/v1/usage');
    expect(report.amounts[0]).toMatchObject({ total: '12.5', unit: 'USD' });
    expect(report.windows[0]).toMatchObject({
      id: 'quota',
      usedPercent: 80,
      resetsAt: Date.parse('2026-12-01T00:00:00Z'),
    });

    const invalid = fakeHttp({ body: { isValid: false } });
    await expect(adapter.query(ctx(), invalid.http)).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });

  it('Sub2API 模板仅返回余额或仅返回额度时保留可得数据', async () => {
    const adapter = createCustomRecipeAdapter(template('sub2api'), 'p1');

    const balanceOnly = fakeHttp({
      body: { isValid: true, balance: 12.5, currency: 'USD' },
    });
    const balanceReport = await adapter.query(ctx(), balanceOnly.http);
    expect(balanceReport.amounts[0]).toMatchObject({ total: '12.5', unit: 'USD' });
    expect(balanceReport.windows).toEqual([]);

    const quotaOnly = fakeHttp({
      body: { isValid: true, remaining: 20, limit: 100 },
    });
    const quotaReport = await adapter.query(ctx(), quotaOnly.http);
    expect(quotaReport.amounts).toEqual([]);
    expect(quotaReport.windows[0]).toMatchObject({ id: 'quota', usedPercent: 80 });

    const empty = fakeHttp({ body: { isValid: true } });
    await expect(adapter.query(ctx(), empty.http)).rejects.toMatchObject({
      reason: 'malformed_response',
    });
  });

  it('自定义骨架模板可执行', async () => {
    const adapter = createCustomRecipeAdapter(template('custom'), 'p1');
    const fake = fakeHttp({ body: { balance: 9 } });
    const report = await adapter.query(ctx(), fake.http);
    expect(report.amounts[0]).toMatchObject({ total: '9', unit: 'CNY' });
  });
});

describe('[provider-usage/custom-template-origin] 自定义规则不得跨 origin', () => {
  it('转换后执行器仍拒绝跨 origin 路径且不发请求', async () => {
    const unsafe: CustomUsageRecipe = {
      ...template('custom'),
      request: { method: 'GET', path: '//evil.example/steal', auth: 'bearer' },
    };
    const fake = fakeHttp({ body: { balance: 1 } });
    await expect(
      executeUsageRecipe(
        customRecipeToUsageRecipe(unsafe, 'custom-p1'),
        ctx(),
        fake.http,
      ),
    ).rejects.toMatchObject({ reason: 'unsupported_provider' });
    expect(fake.requests).toHaveLength(0);
  });
});
