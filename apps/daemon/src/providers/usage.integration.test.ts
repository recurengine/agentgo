import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import { openDatabaseAt, SettingsRepository } from '../store/index.js';
import { ProviderService } from './service.js';
import { ProviderOAuthService } from './oauth.js';
import { ProviderUsageService, type UsageRecipeCatalogLike } from './usage/service.js';
import { ProviderUsageRecipeCatalog } from './usage/recipe-catalog.js';
import { usageTemplateById, type CustomUsageRecipe, type UsageRecipe } from '@agentgo/llm/usage';

const databases: ReturnType<typeof openDatabaseAt>[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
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

async function setup(options: {
  baseUrl?: string;
  responses: Array<{ status?: number; body: unknown }>;
  presetId?: string | null;
  name?: string;
  recipeCatalog?: UsageRecipeCatalogLike;
}) {
  const db = openDatabaseAt(':memory:');
  databases.push(db);
  const vault = new MemoryVault();
  let current = 1_000_000;
  const now = (): number => current;
  const providers = new ProviderService(db, vault, now);
  const presetId = options.presetId === undefined ? 'deepseek' : options.presetId;
  const provider = await providers.upsert({
    name: options.name ?? 'DeepSeek',
    apiKey: 'sk-secret-provider',
    ...(presetId === null ? {} : { presetId }),
    category: 'cn_official',
    endpoints: [
      { protocol: 'openai_chat', baseUrl: options.baseUrl ?? 'https://api.deepseek.com' },
    ],
    models: [{ modelId: 'deepseek-flash' }],
  });
  const fake = fakeFetch(options.responses);
  const settings = new SettingsRepository(db);
  const service = new ProviderUsageService({
    providers,
    settings,
    vault,
    fetch: fake.fetch,
    now: () => current,
    ...(options.recipeCatalog === undefined ? {} : { recipeCatalog: options.recipeCatalog }),
  });
  return {
    db,
    vault,
    providers,
    provider,
    service,
    fetch: fake.fetch,
    calls: fake.calls,
    advance(ms: number) {
      current += ms;
    },
  };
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

describe('[provider-usage/cache-refresh] 供应商余量缓存与刷新', () => {
  it('60s 内复用缓存，过期与 refresh 重新请求', async () => {
    const ctx = await setup({
      responses: [{ body: deepSeekBody }, { body: deepSeekBody }],
    });
    const first = await ctx.service.get(ctx.provider.providerId);
    expect(first.usage.state).toBe('available');
    expect(first.usage.amounts[0]?.total).toBe('110.00');
    expect(ctx.calls).toHaveLength(1);

    ctx.advance(30_000);
    await ctx.service.get(ctx.provider.providerId);
    expect(ctx.calls).toHaveLength(1);

    ctx.advance(31_000);
    await ctx.service.get(ctx.provider.providerId);
    expect(ctx.calls).toHaveLength(2);

    await ctx.service.get(ctx.provider.providerId, true);
    expect(ctx.calls).toHaveLength(3);
  });

  it('并发查询只发一次上游请求', async () => {
    const ctx = await setup({ responses: [{ body: deepSeekBody }] });
    await Promise.all([
      ctx.service.get(ctx.provider.providerId),
      ctx.service.get(ctx.provider.providerId),
    ]);
    expect(ctx.calls).toHaveLength(1);
  });

  it('list 返回已添加供应商的状态', async () => {
    const ctx = await setup({ responses: [{ body: deepSeekBody }] });
    const entries = await ctx.service.list();
    expect(entries.map((item) => item.ref.id)).toEqual([ctx.provider.providerId]);
    expect(entries[0]?.usage.state).toBe('available');
  });
});

describe('[provider-usage/last-good] 刷新失败保留上次成功值', () => {
  it('上游失败时返回 stale 与失败原因', async () => {
    const ctx = await setup({
      responses: [
        { body: deepSeekBody },
        { status: 500, body: {} },
      ],
    });
    await ctx.service.get(ctx.provider.providerId);
    ctx.advance(120_000);
    const stale = await ctx.service.get(ctx.provider.providerId);
    expect(stale.stale).toBe(true);
    expect(stale.staleReason).toBe('upstream_error');
    expect(stale.usage.state).toBe('available');
    expect(stale.usage.amounts[0]?.total).toBe('110.00');
  });

  it('无历史成功值时返回 unavailable', async () => {
    const ctx = await setup({ responses: [{ status: 401, body: {} }] });
    const result = await ctx.service.get(ctx.provider.providerId);
    expect(result.stale).toBe(false);
    expect(result.usage).toMatchObject({ state: 'unavailable', reason: 'unauthorized' });
  });
});

describe('[provider-usage/unsupported] 未识别与停用', () => {
  it('未知域名不请求上游', async () => {
    const ctx = await setup({
      baseUrl: 'https://relay.example.com/v1',
      responses: [],
    });
    const result = await ctx.service.get(ctx.provider.providerId);
    expect(result.usage).toMatchObject({ state: 'unsupported', reason: 'unsupported_provider' });
    expect(ctx.calls).toHaveLength(0);
  });

  it('配置停用后不请求且返回 disabled', async () => {
    const ctx = await setup({ responses: [] });
    await ctx.service.setConfig({
      providerId: ctx.provider.providerId,
      enabled: false,
      adapter: '',
      baseUrl: '',
      variant: '',
      organizationId: '',
      projectId: '',
      accessKeyId: '',
      secretAccessKey: '',
      clearExtraCredentials: false,
    });
    const result = await ctx.service.get(ctx.provider.providerId);
    expect(result.usage).toMatchObject({ state: 'unsupported', reason: 'disabled' });
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('[provider-usage/usage-config] 用量查询配置', () => {
  it('保存额外凭据只暴露已配置标记', async () => {
    const ctx = await setup({ responses: [] });
    const saved = await ctx.service.setConfig({
      providerId: ctx.provider.providerId,
      enabled: true,
      adapter: 'volcengine-plan',
      baseUrl: '',
      variant: '',
      organizationId: '',
      projectId: '',
      accessKeyId: 'AKID',
      secretAccessKey: 'SECRET',
      clearExtraCredentials: false,
    });
    expect(saved.hasExtraCredentials).toBe(true);
    expect(saved.detectedAdapter).toBe('deepseek-balance');
    expect(JSON.stringify(saved)).not.toContain('SECRET');
    expect(JSON.stringify(saved)).not.toContain('AKID');

    const cleared = await ctx.service.setConfig({
      providerId: ctx.provider.providerId,
      enabled: true,
      adapter: 'volcengine-plan',
      baseUrl: '',
      variant: '',
      organizationId: '',
      projectId: '',
      accessKeyId: '',
      secretAccessKey: '',
      clearExtraCredentials: true,
    });
    expect(cleared.hasExtraCredentials).toBe(false);
  });

  it('配置跨服务实例持久化，删除供应商清理配置', async () => {
    const ctx = await setup({ responses: [] });
    await ctx.service.setConfig({
      providerId: ctx.provider.providerId,
      enabled: true,
      adapter: 'deepseek-balance',
      baseUrl: '',
      variant: '',
      organizationId: '',
      projectId: '',
      accessKeyId: '',
      secretAccessKey: '',
      clearExtraCredentials: false,
    });
    const second = new ProviderUsageService({
      providers: ctx.providers,
      settings: new SettingsRepository(ctx.db),
      vault: ctx.vault,
      fetch: ctx.fetch,
    });
    expect((await second.getConfig(ctx.provider.providerId)).adapter).toBe('deepseek-balance');

    await second.removeProvider(ctx.provider.providerId);
    expect((await second.getConfig(ctx.provider.providerId)).adapter).toBe('');
  });

  it('智谱团队版要求组织与项目', async () => {
    const ctx = await setup({ responses: [] });
    await expect(
      ctx.service.setConfig({
        providerId: ctx.provider.providerId,
        enabled: true,
        adapter: 'zhipu-team-plan',
        baseUrl: '',
        variant: 'team',
        organizationId: '',
        projectId: '',
        accessKeyId: '',
        secretAccessKey: '',
        clearExtraCredentials: false,
      }),
    ).rejects.toMatchObject({ code: 'invalid_argument' });
  });
});

describe('[provider-usage/security] 凭据与 SSRF', () => {
  it('缺少 Key 时不请求上游', async () => {
    const ctx = await setup({ responses: [] });
    await ctx.vault.delete(ctx.provider.keyRef ?? '');
    const result = await ctx.service.get(ctx.provider.providerId);
    expect(result.usage).toMatchObject({ state: 'unavailable', reason: 'credential_missing' });
    expect(ctx.calls).toHaveLength(0);
  });

  it('loopback 用量地址被拒绝', async () => {
    const ctx = await setup({ responses: [], baseUrl: 'https://api.deepseek.com' });
    await ctx.service.setConfig({
      providerId: ctx.provider.providerId,
      enabled: true,
      adapter: 'deepseek-balance',
      baseUrl: 'http://127.0.0.1:9',
      variant: '',
      organizationId: '',
      projectId: '',
      accessKeyId: '',
      secretAccessKey: '',
      clearExtraCredentials: false,
    });
    const result = await ctx.service.get(ctx.provider.providerId);
    expect(result.usage.state).toBe('unavailable');
    expect(ctx.calls).toHaveLength(0);
  });

  it('错误响应体不进入结果', async () => {
    const ctx = await setup({
      responses: [{ status: 500, body: { secret: 'upstream-body-sentinel' } }],
    });
    const result = await ctx.service.get(ctx.provider.providerId);
    expect(JSON.stringify(result)).not.toContain('upstream-body-sentinel');
    expect(JSON.stringify(result)).not.toContain('sk-secret-provider');
  });
});


const acmeRecipe: UsageRecipe = {
  recipeId: 'acme-balance',
  schemaVersion: 1,
  label: 'Acme 余额',
  match: [
    { presetIds: ['acme'], hostPatterns: ['api.acme.test'] },
    { hostPatterns: ['api.acme.test'] },
  ],
  request: { method: 'GET', path: '/v1/balance', auth: 'bearer' },
  extract: {
    amounts: [
      {
        id: { const: 'balance' },
        label: { const: '余额' },
        unit: { const: 'CNY' },
        total: { path: 'balance' },
      },
    ],
  },
};

describe('[provider-usage/recipe-cache] 规则查询缓存与刷新', () => {
  it('新预设规则可查询并遵守缓存、并发去重、刷新与 stale', async () => {
    const catalog: UsageRecipeCatalogLike = {
      get: async () => ({ recipes: [acmeRecipe], version: 'server-v1' }),
    };
    const ctx = await setup({
      baseUrl: 'https://api.acme.test/v1',
      presetId: 'acme',
      name: 'Acme',
      recipeCatalog: catalog,
      responses: [
        { body: { balance: '12.50' } },
        { body: { balance: '9' } },
        { body: { balance: '7' } },
        { status: 500, body: {} },
      ],
    });
    const config = await ctx.service.getConfig(ctx.provider.providerId);
    expect(config.detectedAdapter).toBe('acme-balance');
    expect(config.adapters.some((item) => item.id === 'acme-balance')).toBe(true);

    const first = await ctx.service.get(ctx.provider.providerId);
    expect(first.usage.amounts[0]?.total).toBe('12.50');
    expect(ctx.calls[0]?.url).toBe('https://api.acme.test/v1/balance');
    expect(
      (ctx.calls[0]?.init?.headers as Record<string, string> | undefined)?.authorization,
    ).toBe('Bearer sk-secret-provider');
    expect(ctx.calls).toHaveLength(1);

    ctx.advance(30_000);
    await ctx.service.get(ctx.provider.providerId);
    expect(ctx.calls).toHaveLength(1);

    ctx.advance(31_000);
    await Promise.all([
      ctx.service.get(ctx.provider.providerId),
      ctx.service.get(ctx.provider.providerId),
    ]);
    expect(ctx.calls).toHaveLength(2);

    await ctx.service.get(ctx.provider.providerId, true);
    expect(ctx.calls).toHaveLength(3);

    ctx.advance(120_000);
    const stale = await ctx.service.get(ctx.provider.providerId);
    expect(stale.stale).toBe(true);
    expect(stale.staleReason).toBe('upstream_error');
    expect(stale.usage.amounts[0]?.total).toBe('7');
    expect(ctx.calls).toHaveLength(4);

    const saved = await ctx.service.setConfig({
      providerId: ctx.provider.providerId,
      enabled: true,
      adapter: 'acme-balance',
      baseUrl: '',
      variant: '',
      organizationId: '',
      projectId: '',
      accessKeyId: '',
      secretAccessKey: '',
      clearExtraCredentials: false,
    });
    expect(saved.adapter).toBe('acme-balance');
  });
});

describe('[provider-usage/recipe-unknown-version] 未知版本规则被忽略', () => {
  it('不支持的 schemaVersion 不报错且返回 unsupported', async () => {
    const db = openDatabaseAt(':memory:');
    databases.push(db);
    const recipeCatalog = new ProviderUsageRecipeCatalog({
      settings: new SettingsRepository(db),
      load: async () => ({
        version: 'v-future',
        entries: [
          {
            recipeId: 'acme-balance',
            schemaVersion: 2,
            label: 'Acme 余额',
            definitionJson: JSON.stringify({ ...acmeRecipe, schemaVersion: 2 }),
          },
        ],
      }),
    });
    const ctx = await setup({
      baseUrl: 'https://api.acme.test/v1',
      presetId: 'acme',
      name: 'Acme',
      recipeCatalog,
      responses: [],
    });
    const result = await ctx.service.get(ctx.provider.providerId);
    expect(result.usage).toMatchObject({ state: 'unsupported', reason: 'unsupported_provider' });
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('[provider-usage/recipe-complex-native] 复杂适配器保留原生', () => {
  it('智谱个人套餐仍走原生适配器', async () => {
    const ctx = await setup({
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      presetId: 'glm',
      name: '智谱 GLM',
      responses: [
        {
          body: {
            success: true,
            data: {
              level: 'Pro',
              limits: [
                { type: 'TOKENS_LIMIT', unit: 3, percentage: 30, nextResetTime: 1_796_000_000_000 },
              ],
            },
          },
        },
      ],
    });
    const config = await ctx.service.getConfig(ctx.provider.providerId);
    expect(config.detectedAdapter).toBe('zhipu-plan');
    const result = await ctx.service.get(ctx.provider.providerId);
    expect(result.usage.windows[0]?.usedPercent).toBe(30);
    expect(ctx.calls[0]?.url).toContain('/api/monitor/usage/quota/limit');
  });
});


function configInput(
  providerId: string,
  overrides: Partial<{
    enabled: boolean;
    adapter: string;
    baseUrl: string;
    variant: string;
    organizationId: string;
    projectId: string;
    accessKeyId: string;
    secretAccessKey: string;
    clearExtraCredentials: boolean;
    template: string;
    customRecipeJson: string;
  }> = {},
) {
  return {
    providerId,
    enabled: true,
    adapter: '',
    baseUrl: '',
    variant: '',
    organizationId: '',
    projectId: '',
    accessKeyId: '',
    secretAccessKey: '',
    clearExtraCredentials: false,
    template: '',
    customRecipeJson: '',
    ...overrides,
  };
}

function newApiRecipeJson(): string {
  const template = usageTemplateById('newapi');
  if (template === null) throw new Error('missing newapi template');
  return JSON.stringify(template.recipe);
}

const customBalanceRecipe: CustomUsageRecipe = {
  schemaVersion: 1,
  label: '自定义余额',
  request: { method: 'GET', path: '/custom/balance', auth: 'bearer' },
  extract: {
    amounts: [
      {
        id: { const: 'balance' },
        label: { const: '余额' },
        unit: { const: 'CNY' },
        total: { path: 'wallet.amount' },
      },
    ],
  },
};

describe('[provider-usage/custom-template-save] 模板与自定义规则配置', () => {
  it('保存模板、回显模板列表，清空后恢复自动识别', async () => {
    const ctx = await setup({
      baseUrl: 'https://relay.example.com/v1',
      presetId: null,
      name: 'Relay',
      responses: [
        { body: { success: true, data: { quota: 1_000_000, used_quota: 500_000 } } },
      ],
    });
    const saved = await ctx.service.setConfig(
      configInput(ctx.provider.providerId, {
        template: 'newapi',
        customRecipeJson: newApiRecipeJson(),
      }),
    );
    expect(saved.template).toBe('newapi');
    expect(saved.customRecipeJson).toBe(newApiRecipeJson());
    expect(saved.templates.map((item) => item.id)).toEqual([
      'generic-balance',
      'newapi',
      'sub2api',
      'custom',
    ]);
    expect(saved.detectedAdapter).toBe('custom-usage');
    expect(saved.adapters.some((item) => item.id === 'custom-usage')).toBe(true);

    const config = await ctx.service.getConfig(ctx.provider.providerId);
    expect(config.template).toBe('newapi');
    expect(config.customRecipeJson).toBe(newApiRecipeJson());

    const result = await ctx.service.get(ctx.provider.providerId, true);
    expect(result.usage.amounts[0]).toMatchObject({ total: '2', used: '1', unit: 'USD' });
    expect(ctx.calls[0]?.url).toBe('https://relay.example.com/api/usage/token/');

    const cleared = await ctx.service.setConfig(
      configInput(ctx.provider.providerId, { template: '', customRecipeJson: '' }),
    );
    expect(cleared.template).toBe('');
    expect(cleared.customRecipeJson).toBe('');
    expect(cleared.detectedAdapter).toBe('');
    const unsupported = await ctx.service.get(ctx.provider.providerId, true);
    expect(unsupported.usage).toMatchObject({
      state: 'unsupported',
      reason: 'unsupported_provider',
    });
    expect(ctx.calls).toHaveLength(1);
  });
});

describe('[provider-usage/custom-template-execute] 自定义规则查询', () => {
  it('自定义规则覆盖自动识别，手动适配器优先，配置变更失效缓存', async () => {
    const ctx = await setup({
      responses: [
        { body: { wallet: { amount: '7' } } },
        { body: { wallet: { amount: '8' } } },
        { body: deepSeekBody },
      ],
    });
    const recipeJson = JSON.stringify(customBalanceRecipe);
    await ctx.service.setConfig(
      configInput(ctx.provider.providerId, {
        template: 'custom',
        customRecipeJson: recipeJson,
      }),
    );
    const first = await ctx.service.get(ctx.provider.providerId);
    expect(first.usage.amounts[0]?.total).toBe('7');
    expect(ctx.calls[0]?.url).toBe('https://api.deepseek.com/custom/balance');

    await ctx.service.setConfig(
      configInput(ctx.provider.providerId, {
        template: 'custom',
        customRecipeJson: JSON.stringify({
          ...customBalanceRecipe,
          request: { method: 'GET', path: '/custom/balance-v2', auth: 'bearer' },
        }),
      }),
    );
    const second = await ctx.service.get(ctx.provider.providerId);
    expect(second.usage.amounts[0]?.total).toBe('8');
    expect(ctx.calls[1]?.url).toBe('https://api.deepseek.com/custom/balance-v2');

    await ctx.service.setConfig(
      configInput(ctx.provider.providerId, {
        adapter: 'deepseek-balance',
        template: 'custom',
        customRecipeJson: recipeJson,
      }),
    );
    const manual = await ctx.service.get(ctx.provider.providerId, true);
    expect(manual.usage.amounts[0]?.total).toBe('110.00');
    expect(ctx.calls[2]?.url).toBe('https://api.deepseek.com/user/balance');
  });
});

describe('[provider-usage/custom-template-no-auth] 免鉴权供应商自定义规则', () => {
  it('authStyle=none 且无 Key 时执行 auth:none 的自定义规则', async () => {
    const db = openDatabaseAt(':memory:');
    databases.push(db);
    const vault = new MemoryVault();
    const providers = new ProviderService(db, vault, () => 1_000_000);
    const provider = await providers.upsert({
      name: 'Local Relay',
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://relay.example.com/v1',
          authStyle: 'none',
        },
      ],
      models: [{ modelId: 'local-model' }],
    });
    expect(provider.keyRef).toBeUndefined();
    const fake = fakeFetch([{ body: { wallet: { amount: '4' } } }]);
    const service = new ProviderUsageService({
      providers,
      settings: new SettingsRepository(db),
      vault,
      fetch: fake.fetch,
    });
    await service.setConfig(
      configInput(provider.providerId, {
        template: 'custom',
        customRecipeJson: JSON.stringify({
          ...customBalanceRecipe,
          request: { method: 'GET', path: '/usage', auth: 'none' },
        }),
      }),
    );
    const result = await service.get(provider.providerId);
    expect(result.usage.state).toBe('available');
    expect(result.usage.amounts[0]?.total).toBe('4');
    expect(fake.calls).toHaveLength(1);
    expect(
      (fake.calls[0]?.init?.headers as Record<string, string> | undefined)?.authorization,
    ).toBeUndefined();
  });
});

describe('[provider-usage/oauth-credential] OAuth 供应商余量查询', () => {
  it('使用解析并刷新后的访问令牌，而不是 vault 中的 OAuth 原始记录', async () => {
    const db = openDatabaseAt(':memory:');
    databases.push(db);
    const vault = new MemoryVault();
    const now = 10_000_000;
    const credentialRef = await vault.put(
      JSON.stringify({
        kind: 'oauth',
        provider: 'xai-oauth',
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        expiresAt: now - 1_000,
        tokenUrl: 'https://auth.x.ai/oauth2/token',
        clientId: 'client-1',
      }),
    );
    const providers = new ProviderService(db, vault, () => now);
    const provider = await providers.upsert({
      name: 'xAI OAuth',
      credentialRef,
      presetId: 'xai-oauth',
      category: 'official',
      endpoints: [
        { protocol: 'openai_chat', baseUrl: 'https://api.x.ai/v1', authStyle: 'bearer' },
      ],
      models: [{ modelId: 'grok-4.7' }],
    });
    const usageFake = fakeFetch([{ body: { wallet: { amount: '3' } } }]);
    const oauthCalls: string[] = [];
    const oauthFetch = (async (input: string | URL | Request) => {
      oauthCalls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return new Response(
        JSON.stringify({
          access_token: 'resolved-access',
          refresh_token: 'resolved-refresh',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof globalThis.fetch;
    const oauth = new ProviderOAuthService(vault, { fetch: oauthFetch, now: () => now });
    const service = new ProviderUsageService({
      providers,
      settings: new SettingsRepository(db),
      vault,
      fetch: usageFake.fetch,
      now: () => now,
      resolveCredential: (ref) => oauth.resolveCredential(ref),
    });
    await service.setConfig(
      configInput(provider.providerId, {
        template: 'custom',
        customRecipeJson: JSON.stringify(customBalanceRecipe),
      }),
    );
    const result = await service.get(provider.providerId);
    expect(result.usage.state).toBe('available');
    expect(result.usage.amounts[0]?.total).toBe('3');
    expect(oauthCalls).toEqual(['https://auth.x.ai/oauth2/token']);
    expect(
      (usageFake.calls[0]?.init?.headers as Record<string, string> | undefined)?.authorization,
    ).toBe('Bearer resolved-access');
    expect(JSON.stringify(result)).not.toContain('resolved-access');
  });
});

describe('[provider-usage/custom-template-invalid] 非法自定义规则', () => {
  it('非法 JSON/规则被拒绝且旧配置保持', async () => {
    const ctx = await setup({
      baseUrl: 'https://relay.example.com/v1',
      presetId: null,
      name: 'Relay',
      responses: [],
    });
    await ctx.service.setConfig(
      configInput(ctx.provider.providerId, {
        template: 'newapi',
        customRecipeJson: newApiRecipeJson(),
      }),
    );
    const invalidPayloads = [
      '{',
      JSON.stringify({
        ...customBalanceRecipe,
        request: { method: 'GET', path: 'https://evil.example/x', auth: 'bearer' },
      }),
      JSON.stringify({
        ...customBalanceRecipe,
        request: {
          method: 'GET',
          path: '/v1/balance',
          auth: 'bearer',
          headers: { authorization: 'Bearer leak' },
        },
      }),
      JSON.stringify({ ...customBalanceRecipe, recipeId: 'forbidden' }),
    ];
    for (const payload of invalidPayloads) {
      await expect(
        ctx.service.setConfig(
          configInput(ctx.provider.providerId, {
            template: 'custom',
            customRecipeJson: payload,
          }),
        ),
      ).rejects.toMatchObject({ code: 'invalid_argument' });
    }
    await expect(
      ctx.service.setConfig(
        configInput(ctx.provider.providerId, { template: 'newapi', customRecipeJson: '' }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_argument' });
    await expect(
      ctx.service.setConfig(
        configInput(ctx.provider.providerId, {
          template: 'unknown-template',
          customRecipeJson: newApiRecipeJson(),
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_argument' });

    const kept = await ctx.service.getConfig(ctx.provider.providerId);
    expect(kept.template).toBe('newapi');
    expect(kept.customRecipeJson).toBe(newApiRecipeJson());
  });
});
