import { describe, expect, it } from 'vitest';
import { balanceAdapters } from './balance.js';
import { fakeHttp } from '../test-helpers.js';
import { UsageFailure, type UsageQueryContext } from '../types.js';

const adapter = (id: string) => {
  const found = balanceAdapters.find((item) => item.id === id);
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

describe('[provider-usage/balance-providers] 余额供应商', () => {
  it('DeepSeek 多币种并隐藏零余额钱包', async () => {
    const { http } = fakeHttp({
      body: {
        is_available: true,
        balance_infos: [
          {
            currency: 'CNY',
            total_balance: '110.00',
            granted_balance: '10.00',
            topped_up_balance: '100.00',
          },
          {
            currency: 'USD',
            total_balance: '0.00',
            granted_balance: '0.00',
            topped_up_balance: '0.00',
          },
        ],
      },
    });
    const report = await adapter('deepseek-balance').query(
      ctx('https://api.deepseek.com'),
      http,
    );
    expect(report.state).toBe('available');
    expect(report.amounts).toEqual([
      {
        id: 'cny',
        label: 'CNY',
        unit: 'CNY',
        total: '110.00',
        granted: '10.00',
        toppedUp: '100.00',
      },
    ]);
  });

  it('DeepSeek 保留零余额（仅一个钱包）', async () => {
    const { http } = fakeHttp({
      body: {
        balance_infos: [
          { currency: 'CNY', total_balance: '0.00', granted_balance: '0', topped_up_balance: '0' },
        ],
      },
    });
    const report = await adapter('deepseek-balance').query(
      ctx('https://api.deepseek.com'),
      http,
    );
    expect(report.amounts[0]?.total).toBe('0.00');
  });

  it('StepFun 余额', async () => {
    const fake = fakeHttp({ body: { balance: 12.5 } });
    const report = await adapter('stepfun-balance').query(
      ctx('https://api.stepfun.ai'),
      fake.http,
    );
    expect(fake.requests[0]?.url).toBe('https://api.stepfun.com/v1/accounts');
    expect(report.amounts[0]).toMatchObject({ unit: 'CNY', total: '12.5' });
  });

  it('SiliconFlow 国内外币种', async () => {
    const cn = fakeHttp({ body: { data: { totalBalance: '9.9' } } });
    expect(
      (await adapter('siliconflow-cn-balance').query(
        ctx('https://api.siliconflow.cn/v1'),
        cn.http,
      )).amounts[0]?.unit,
    ).toBe('CNY');
    const global = fakeHttp({ body: { data: { totalBalance: '9.9' } } });
    expect(
      (await adapter('siliconflow-global-balance').query(
        ctx('https://api.siliconflow.com/v1'),
        global.http,
      )).amounts[0]?.unit,
    ).toBe('USD');
  });

  it('OpenRouter 剩余 = 总额 - 已用', async () => {
    const { http } = fakeHttp({
      body: { data: { total_credits: 25, total_usage: 10 } },
    });
    const report = await adapter('openrouter-balance').query(
      ctx('https://openrouter.ai/api/v1'),
      http,
    );
    expect(report.amounts[0]).toMatchObject({ total: '15', used: '10', unit: 'USD' });
  });

  it('Novita 按 0.0001 USD 单位换算', async () => {
    const { http } = fakeHttp({ body: { availableBalance: 123456 } });
    const report = await adapter('novita-balance').query(
      ctx('https://api.novita.ai/v3'),
      http,
    );
    expect(report.amounts[0]?.total).toBe('12.3456');
  });

  it('Xiaomi MiMo 可用余额 = total_available - frozen', async () => {
    const { http } = fakeHttp({
      body: {
        balance_infos: [
          { currency: 'CNY', total_available: '100', frozen_balance: '5' },
        ],
      },
    });
    const report = await adapter('mimo-balance').query(
      ctx('https://api.xiaomimimo.com/v1'),
      http,
    );
    expect(report.amounts[0]?.total).toBe('95');
  });

  it('智谱余额使用 availableBalance 且不加 Bearer', async () => {
    const fake = fakeHttp({ body: { success: true, data: { availableBalance: 88 } } });
    const report = await adapter('zhipu-balance').query(
      ctx('https://open.bigmodel.cn/api/paas/v4'),
      fake.http,
    );
    expect(fake.requests[0]?.headers.authorization).toBe('sk-test');
    expect(report.amounts[0]).toMatchObject({ unit: 'CNY', total: '88' });
  });

  it('Moonshot 按域名区分币种', async () => {
    const cn = fakeHttp({ body: { data: { available_balance: 49.5 } } });
    const cnReport = await adapter('moonshot-cn-balance').query(
      ctx('https://api.moonshot.cn/v1'),
      cn.http,
    );
    expect(cnReport.amounts[0]?.unit).toBe('CNY');
    const global = fakeHttp({ body: { data: { available_balance: 49.5 } } });
    const globalReport = await adapter('moonshot-global-balance').query(
      ctx('https://api.moonshot.ai/v1'),
      global.http,
    );
    expect(globalReport.amounts[0]?.unit).toBe('USD');
  });

  it('鉴权失败与限流映射稳定原因', async () => {
    const unauthorized = fakeHttp({ status: 401, body: {} });
    await expect(
      adapter('deepseek-balance').query(ctx('https://api.deepseek.com'), unauthorized.http),
    ).rejects.toMatchObject({ reason: 'unauthorized' });
    const limited = fakeHttp({ status: 429, body: {} });
    await expect(
      adapter('deepseek-balance').query(ctx('https://api.deepseek.com'), limited.http),
    ).rejects.toBeInstanceOf(UsageFailure);
  });

  it('缺少字段返回 malformed_response', async () => {
    const { http } = fakeHttp({ body: { balance_infos: [] } });
    await expect(
      adapter('deepseek-balance').query(ctx('https://api.deepseek.com'), http),
    ).rejects.toMatchObject({ reason: 'malformed_response' });
  });
});
