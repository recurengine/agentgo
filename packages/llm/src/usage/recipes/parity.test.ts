import { describe, expect, it } from 'vitest';
import { BUNDLED_PRESET_CATALOG } from '../../presets/catalog.js';
import { balanceAdapters } from '../adapters/balance.js';
import { codingPlanAdapters } from '../adapters/coding-plans.js';
import { fakeHttp } from '../test-helpers.js';
import { UsageFailure, type UsageAdapter, type UsageQueryContext } from '../types.js';
import { executeUsageRecipe } from './executor.js';
import type { UsageRecipe } from './types.js';

const recipeIds = new Set(
  (BUNDLED_PRESET_CATALOG.usageRecipes ?? []).map((item) => item.recipeId),
);

function recipe(id: string): UsageRecipe {
  const found = (BUNDLED_PRESET_CATALOG.usageRecipes ?? []).find((item) => item.recipeId === id);
  if (found === undefined) throw new Error(`missing recipe ${id}`);
  return found;
}

function nativeAdapter(id: string): UsageAdapter {
  const found = [...balanceAdapters, ...codingPlanAdapters].find((item) => item.id === id);
  if (found === undefined) throw new Error(`missing adapter ${id}`);
  return found;
}

function ctx(baseUrl: string, overrides: Partial<UsageQueryContext> = {}): UsageQueryContext {
  return {
    apiKey: 'sk-test',
    baseUrl,
    now: Date.UTC(2026, 10, 26, 12, 0, 0),
    ...overrides,
  };
}

async function compare(
  id: string,
  body: unknown,
  baseUrl: string,
): Promise<void> {
  expect(recipeIds.has(id), id).toBe(true);
  const context = ctx(baseUrl);
  const nativeFake = fakeHttp({ body });
  const recipeFake = fakeHttp({ body });
  const nativeReport = await nativeAdapter(id).query(context, nativeFake.http);
  const recipeReport = await executeUsageRecipe(recipe(id), context, recipeFake.http);
  expect(recipeReport, id).toEqual(nativeReport);
  expect(recipeFake.requests[0]?.url, id).toBe(nativeFake.requests[0]?.url);
  expect(recipeFake.requests[0]?.method, id).toBe(nativeFake.requests[0]?.method);
  expect(recipeFake.requests[0]?.headers.authorization, id).toBe(
    nativeFake.requests[0]?.headers.authorization,
  );
}

async function compareFailure(
  id: string,
  body: unknown,
  baseUrl: string,
  status = 200,
): Promise<void> {
  expect(recipeIds.has(id), id).toBe(true);
  const context = ctx(baseUrl);
  const nativeFake = fakeHttp({ status, body });
  const recipeFake = fakeHttp({ status, body });
  const nativeError = await nativeAdapter(id)
    .query(context, nativeFake.http)
    .then(() => null)
    .catch((error: unknown) => error);
  const recipeError = await executeUsageRecipe(recipe(id), context, recipeFake.http)
    .then(() => null)
    .catch((error: unknown) => error);
  expect(nativeError, id).toBeInstanceOf(UsageFailure);
  expect(recipeError, id).toBeInstanceOf(UsageFailure);
  expect((recipeError as UsageFailure).reason, id).toBe((nativeError as UsageFailure).reason);
}

describe('[provider-usage/recipe-simple-balance] 余额规则与原生实现一致', () => {
  it('DeepSeek 多币种过滤与零余额保留', async () => {
    await compare(
      'deepseek-balance',
      {
        balance_infos: [
          { currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' },
          { currency: 'USD', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' },
        ],
      },
      'https://api.deepseek.com',
    );
    await compare(
      'deepseek-balance',
      {
        balance_infos: [
          { currency: 'CNY', total_balance: '0.00', granted_balance: '0', topped_up_balance: '0' },
        ],
      },
      'https://api.deepseek.com',
    );
    await compare(
      'deepseek-balance',
      {
        balance_infos: [
          { total_balance: '5.00', granted_balance: '0', topped_up_balance: '5.00' },
        ],
      },
      'https://api.deepseek.com',
    );
  });

  it('StepFun、SiliconFlow、OpenRouter、Novita', async () => {
    await compare('stepfun-balance', { balance: 12.5 }, 'https://api.stepfun.com/v1');
    await compare('siliconflow-cn-balance', { data: { totalBalance: '9.9' } }, 'https://api.siliconflow.cn/v1');
    await compare(
      'siliconflow-global-balance',
      { data: { totalBalance: '9.9' } },
      'https://api.siliconflow.com/v1',
    );
    await compare(
      'openrouter-balance',
      { data: { total_credits: 25, total_usage: 10 } },
      'https://openrouter.ai/api/v1',
    );
    await compare('novita-balance', { availableBalance: 123456 }, 'https://api.novita.ai/v3');
  });

  it('Xiaomi MiMo 与 Moonshot', async () => {
    await compare(
      'mimo-balance',
      { balance_infos: [{ currency: 'CNY', total_available: '100', frozen_balance: '5' }] },
      'https://api.xiaomimimo.com/v1',
    );
    await compare(
      'mimo-balance',
      { balance_infos: [{ total_available: '10', frozen_balance: '2' }] },
      'https://api.xiaomimimo.com/v1',
    );
    await compare('moonshot-cn-balance', { data: { available_balance: 49.5 } }, 'https://api.moonshot.cn/v1');
    await compare(
      'moonshot-global-balance',
      { data: { available_balance: 49.5 } },
      'https://api.moonshot.ai/v1',
    );
  });
});

describe('[provider-usage/recipe-simple-plans] 套餐规则与原生实现一致', () => {
  it('Kimi 5 小时与周窗口', async () => {
    await compare(
      'kimi-coding',
      {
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
      'https://api.kimi.com/coding/v1',
    );
  });

  it('Ollama Cloud 月度与回退窗口', async () => {
    await compare(
      'ollama-cloud',
      {
        included: {
          balance_usd: 4,
          allowance_usd: 10,
          period: { until: '2026-12-01T00:00:00Z' },
        },
      },
      'https://ollama.com/v1',
    );
    await compare(
      'ollama-cloud',
      {
        included: {
          session: { remaining_percent: 70, resets_at: '2026-11-26T15:00:00Z' },
          weekly: { remaining_percent: 40, resets_at: '2026-11-30T00:00:00Z' },
        },
      },
      'https://ollama.com/v1',
    );
  });

  it('Xiaomi MiMo Token Plan', async () => {
    await compare(
      'mimo-token-plan',
      {
        quota: { total_credits: 100, used_credits: 25 },
        period: { end_at: '2026-12-01 00:00:00' },
      },
      'https://token-plan-cn.xiaomimimo.com/v1',
    );
  });

  it('缺失字段与 HTTP 错误原因一致', async () => {
    await compareFailure('deepseek-balance', { balance_infos: [] }, 'https://api.deepseek.com');
    await compareFailure('openrouter-balance', {}, 'https://openrouter.ai/api/v1');
    await compareFailure('kimi-coding', {}, 'https://api.kimi.com/coding/v1');
    await compareFailure('ollama-cloud', {}, 'https://ollama.com/v1');
    await compareFailure(
      'mimo-token-plan',
      { quota: { total_credits: 0 } },
      'https://token-plan-cn.xiaomimimo.com/v1',
    );
    await compareFailure('deepseek-balance', {}, 'https://api.deepseek.com', 401);
    await compareFailure('deepseek-balance', {}, 'https://api.deepseek.com', 429);
  });
});
