import { afterEach, describe, expect, it } from 'vitest';
import type { MobileProviderUsage, MobileRequest } from '@agentgo/core/mobile';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(responses: Array<{ status?: number; body: unknown }>): {
  fetch: typeof globalThis.fetch;
  calls: Call[];
} {
  const queue = [...responses];
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = queue.shift();
    if (next === undefined) throw new Error(`unexpected fetch: ${String(url)}`);
    return {
      status: next.status ?? 200,
      text: async () =>
        typeof next.body === 'string' ? next.body : JSON.stringify(next.body),
    } as unknown as Response;
  }) as typeof globalThis.fetch;
  return { fetch: fetchImpl, calls };
}

function request(
  method: MobileRequest['method'],
  params: Record<string, unknown>,
): MobileRequest {
  return { kind: 'request', id: `req-${method}`, method, params };
}

const deepSeekBody = {
  balance_infos: [
    {
      currency: 'CNY',
      total_balance: '110.00',
      granted_balance: '10.00',
      topped_up_balance: '100.00',
    },
  ],
};

async function setup(options: {
  responses: Array<{ status?: number; body: unknown }>;
  presetId?: string;
  baseUrl?: string;
}) {
  const fake = fakeFetch(options.responses);
  const daemon = await startTestDaemon({ usageFetch: fake.fetch });
  daemons.push(daemon);
  const provider = await daemon.handle.manager.providers.upsert({
    name: 'DeepSeek',
    apiKey: 'sk-secret-provider',
    ...(options.presetId === undefined ? { presetId: 'deepseek' } : { presetId: options.presetId }),
    category: 'cn_official',
    endpoints: [
      {
        protocol: 'openai_chat',
        baseUrl: options.baseUrl ?? 'https://api.deepseek.com',
      },
    ],
    models: [{ modelId: 'deepseek-flash' }],
  });
  return { daemon, provider, calls: fake.calls };
}

describe('[mobile-remote-access/provider-usage-relay] 移动中继供应商余量', () => {
  it('list_usages 返回归一化余量且不含凭据', async () => {
    const ctx = await setup({ responses: [{ body: deepSeekBody }] });

    const result = (await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('list_usages', {}),
    )) as { entries: MobileProviderUsage[] };

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      ref: { kind: 'added_provider', id: ctx.provider.providerId },
      state: 'available',
      stale: false,
    });
    expect(result.entries[0]?.amounts[0]).toMatchObject({
      id: 'cny',
      unit: 'CNY',
      total: '110.00',
      granted: '10.00',
      toppedUp: '100.00',
    });
    expect(JSON.stringify(result)).not.toContain('sk-secret-provider');

    const providers = (await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('list_providers', {}),
    )) as { providers: Array<{ providerId: string }> };
    expect(providers.providers.map((item) => item.providerId)).toEqual([
      ctx.provider.providerId,
    ]);
  });

  it('get_provider_usage 复用缓存，refresh 绕过缓存', async () => {
    const ctx = await setup({
      responses: [{ body: deepSeekBody }, { body: deepSeekBody }],
    });

    const first = (await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('get_provider_usage', { providerId: ctx.provider.providerId }),
    )) as { usage: MobileProviderUsage };
    expect(first.usage.state).toBe('available');
    expect(ctx.calls).toHaveLength(1);

    await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('get_provider_usage', { providerId: ctx.provider.providerId }),
    );
    expect(ctx.calls).toHaveLength(1);

    const refreshed = (await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('get_provider_usage', {
        providerId: ctx.provider.providerId,
        refresh: true,
      }),
    )) as { usage: MobileProviderUsage };
    expect(refreshed.usage.state).toBe('available');
    expect(ctx.calls).toHaveLength(2);
  });

  it('未知供应商返回 not_found', async () => {
    const ctx = await setup({ responses: [] });
    await expect(
      ctx.daemon.handle.mobile.dispatch(
        'phone-1',
        request('get_provider_usage', { providerId: 'missing' }),
      ),
    ).rejects.toThrow();
  });

  it('未识别供应商返回 unsupported 且不发起上游请求', async () => {
    const ctx = await setup({
      responses: [],
      presetId: 'custom',
      baseUrl: 'https://relay.example.com/v1',
    });

    const result = (await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('list_usages', {}),
    )) as { entries: MobileProviderUsage[] };

    expect(result.entries[0]).toMatchObject({
      state: 'unsupported',
      reason: 'unsupported_provider',
    });
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('[mobile-remote-access/official-subscription-usage-relay] 移动中继官方订阅余量', () => {
  const claudeUsageBody = {
    five_hour: { utilization: 30, resets_at: '2026-11-26T15:00:00Z' },
    seven_day: { utilization: 55, resets_at: '2026-11-30T00:00:00Z' },
  };

  async function setupOfficial(responses: Array<{ status?: number; body: unknown }>) {
    const osHome = '/home/usage-user';
    const fake = fakeFetch(responses);
    const testDaemon = await startTestDaemon({
      scenario: 'happy',
      osHome,
      officialSubscriptionsEnabled: true,
      isAgentInstalled: (agentId) => agentId === 'claude',
      officialCredentialPorts: {
        platform: 'linux',
        now: () => Date.UTC(2026, 10, 26, 12, 0, 0),
        readFile: async (path) =>
          path === `${osHome}/.claude/.credentials.json`
            ? JSON.stringify({
                claudeAiOauth: {
                  accessToken: 'token-sentinel',
                  expiresAt: Date.UTC(2026, 10, 27, 12, 0, 0),
                },
              })
            : null,
        runSecurity: async () => ({ code: 44, stdout: '' }),
      },
      usageFetch: fake.fetch,
    });
    daemons.push(testDaemon);
    return { daemon: testDaemon, calls: fake.calls };
  }

  it('list_usages 返回官方订阅余量且不含凭据', async () => {
    const ctx = await setupOfficial([{ body: claudeUsageBody }]);

    const result = (await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('list_usages', {}),
    )) as { entries: MobileProviderUsage[] };

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      ref: { kind: 'official_subscription', id: 'claude' },
      state: 'available',
      stale: false,
    });
    expect(result.entries[0]?.windows.map((item) => item.id)).toEqual([
      'five_hour',
      'seven_day',
    ]);
    expect(JSON.stringify(result)).not.toContain('token-sentinel');
  });

  it('缓存结果，refresh 绕过缓存', async () => {
    const ctx = await setupOfficial([{ body: claudeUsageBody }, { body: claudeUsageBody }]);

    await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('list_usages', {}),
    );
    expect(ctx.calls).toHaveLength(1);

    await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('list_usages', {}),
    );
    expect(ctx.calls).toHaveLength(1);

    const refreshed = (await ctx.daemon.handle.mobile.dispatch(
      'phone-1',
      request('list_usages', { refresh: true }),
    )) as { entries: MobileProviderUsage[] };
    expect(refreshed.entries[0]?.state).toBe('available');
    expect(ctx.calls).toHaveLength(2);
  });

  it('服务未启用返回空条目', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);

    const result = await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('list_usages', {}),
    );
    expect(result).toEqual({ entries: [] });
  });
});

describe('[mobile-remote-access/provider-usage-relay] list_usages 合并两类目标', () => {
  it('[mobile-remote-access/official-subscription-usage-relay] 一次请求同时返回已添加供应商与官方订阅余量', async () => {
    const osHome = '/home/usage-user';
    const claudeUsageBody = {
      five_hour: { utilization: 30, resets_at: '2026-11-26T15:00:00Z' },
      seven_day: { utilization: 55, resets_at: '2026-11-30T00:00:00Z' },
    };
    const fetchImpl = (async (url: string | URL | Request) => {
      const text = String(url).includes('deepseek') ? deepSeekBody : claudeUsageBody;
      return {
        status: 200,
        text: async () => JSON.stringify(text),
      } as unknown as Response;
    }) as typeof globalThis.fetch;
    const testDaemon = await startTestDaemon({
      scenario: 'happy',
      osHome,
      officialSubscriptionsEnabled: true,
      isAgentInstalled: (agentId) => agentId === 'claude',
      officialCredentialPorts: {
        platform: 'linux',
        now: () => Date.UTC(2026, 10, 26, 12, 0, 0),
        readFile: async (path) =>
          path === `${osHome}/.claude/.credentials.json`
            ? JSON.stringify({
                claudeAiOauth: {
                  accessToken: 'token-sentinel',
                  expiresAt: Date.UTC(2026, 10, 27, 12, 0, 0),
                },
              })
            : null,
        runSecurity: async () => ({ code: 44, stdout: '' }),
      },
      usageFetch: fetchImpl,
    });
    daemons.push(testDaemon);
    const provider = await testDaemon.handle.manager.providers.upsert({
      name: 'DeepSeek',
      apiKey: 'sk-secret-provider',
      presetId: 'deepseek',
      category: 'cn_official',
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.deepseek.com' }],
      models: [{ modelId: 'deepseek-flash' }],
    });

    const result = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('list_usages', {}),
    )) as { entries: MobileProviderUsage[] };

    expect(result.entries).toHaveLength(2);
    expect(result.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: { kind: 'added_provider', id: provider.providerId },
          state: 'available',
        }),
        expect.objectContaining({
          ref: { kind: 'official_subscription', id: 'claude' },
          state: 'available',
        }),
      ]),
    );
    expect(JSON.stringify(result)).not.toContain('sk-secret-provider');
    expect(JSON.stringify(result)).not.toContain('token-sentinel');
  });
});
