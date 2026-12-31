import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import {
  AvailabilityState,
  CredentialSource,
  DaemonErrorCode,
  EffortLevel,
  Protocol,
  ProviderOauthStatus,
  ProviderUsageKind,
  ProviderUsageState,
  Route,
} from '@agentgo/proto/daemon';
import { usageTemplateById } from '@agentgo/llm/usage';
import { daemonBusinessCode } from '../testing/errors.js';
import { expectDaemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'bigint' ? item.toString() : item,
  );
}

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon('happy');
  daemons.push(instance);
  return instance;
}

function modelInput() {
  return {
    modelId: 'model-1',
    upstreamModelId: 'upstream-1',
    capabilities: {
      toolCalling: true,
      vision: false,
      reasoning: false,
      contextWindow: 128_000n,
      effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
    },
    bindings: [{ protocol: Protocol.ANTHROPIC_MESSAGES, upstreamModelId: 'upstream-anthropic' }],
  };
}

describe('[custom-providers/create] 自定义提供商 CRUD', () => {
  it('创建后可在列表/详情/模型中看到，且不返回明文 Key', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Custom',
      apiKey: 'sk-provider-secret',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://api.example.com/anthropic/',
        },
      ],
      models: [modelInput()],
    });
    const provider = created.provider;
    expect(provider).toBeDefined();
    if (provider === undefined) return;
    expect(provider.providerId.length).toBeGreaterThan(0);
    expect(provider.keyRef.length).toBeGreaterThan(0);
    expect(provider.endpoints[0]?.baseUrl).toBe('https://api.example.com/anthropic');
    expect(provider.endpoints[0]?.apiKey).toBe('');
    expect(serialize(provider)).not.toContain('sk-provider-secret');

    const listed = await testDaemon.client.listProviders({});
    expect(listed.providers.map((item) => item.providerId)).toContain(provider.providerId);
    const listedProvider = listed.providers.find((item) => item.providerId === provider.providerId);
    expect(listedProvider?.keyRef).toBe(provider.keyRef);
    expect(serialize(listedProvider)).not.toContain('sk-provider-secret');

    const models = await testDaemon.client.listModels({ agentId: 'fake-gateway-agent' });
    const custom = models.models.find(
      (item) => item.model?.providerId === provider.providerId,
    );
    expect(custom).toBeDefined();
    expect(custom?.state).toBe(AvailabilityState.AVAILABLE);
    expect(custom?.route).toBe(Route.GATEWAY);
    expect(custom?.endpointProtocol).toBe(Protocol.ANTHROPIC_MESSAGES);
    expect(custom?.protocolPair).toBe(
      'anthropic_messages->anthropic_messages',
    );
    expect(custom?.credentialSource).toBe(CredentialSource.API_KEY);
  });

  it('[custom-providers/endpoint-key] 端点级 Key 覆盖默认 Key，且不以明文返回', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Custom',
      apiKey: 'sk-provider-secret',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://api.example.com/anthropic',
          apiKey: 'sk-endpoint-secret',
        },
      ],
      models: [modelInput()],
    });
    const provider = created.provider;
    expect(provider).toBeDefined();
    if (provider === undefined) return;
    expect(provider.endpoints[0]?.keyRef.length).toBeGreaterThan(0);
    expect(serialize(provider)).not.toContain('sk-endpoint-secret');
    const stored = await testDaemon.vault.get(provider.endpoints[0]?.keyRef ?? '');
    expect(stored).toBe('sk-endpoint-secret');
  });

  it('重复协议在保存时被拒绝', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Custom',
      apiKey: 'sk-provider-secret',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://api.example.com/anthropic',
        },
      ],
      models: [modelInput()],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;
    let error: unknown;
    try {
      await testDaemon.client.upsertCustomProvider({
        providerId,
        name: 'Custom',
        endpoints: [
          {
            protocol: Protocol.ANTHROPIC_MESSAGES,
            baseUrl: 'https://api.example.com/a',
          },
          {
            protocol: Protocol.ANTHROPIC_MESSAGES,
            baseUrl: 'https://api.example.com/b',
          },
        ],
        models: [modelInput()],
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.INVALID_ARGUMENT);
  });

  it('ListProviders 只返回已添加供应商，ListModels 包含当前 Agent 官方模型', async () => {
    const testDaemon = await daemon();
    const before = await testDaemon.client.listProviders({});
    expect(before.providers).toEqual([]);
    const nativeModels = await testDaemon.client.listModels({ agentId: 'fake-agent' });
    expect(
      nativeModels.models.some(
        (item) =>
          item.model?.providerId === 'fake' && item.model.modelId === 'fake-model-a',
      ),
    ).toBe(true);
    expect(
      nativeModels.models.some((item) => item.model?.providerId === 'anthropic'),
    ).toBe(false);

    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Custom',
      apiKey: 'sk-provider-secret',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://api.example.com/anthropic',
        },
      ],
      models: [modelInput()],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;
    const listed = await testDaemon.client.listProviders({});
    expect(listed.providers.map((item) => item.providerId)).toEqual([providerId]);
  });

  it('ListModels 只返回当前 Agent 官方供应商与已添加供应商', async () => {
    const testDaemon = await daemon();
    const cases: Array<[string, string]> = [
      ['claude', 'anthropic'],
      ['codex', 'openai'],
      ['gemini', 'gemini'],
      ['qwen', 'qwen'],
      ['kimi', 'kimi'],
      ['opencode', 'openai'],
      ['deepseek', 'deepseek'],
      ['fake-agent', 'fake'],
    ];
    for (const [agentId, providerId] of cases) {
      const response = await testDaemon.client.listModels({ agentId });
      const providerIds = new Set(response.models.map((item) => item.model?.providerId));
      expect(providerIds).toEqual(new Set([providerId]));
      const official = response.models.find((item) => item.model?.providerId === providerId);
      expect(official?.providerOfficial).toBe(true);
      expect(official?.providerName.length).toBeGreaterThan(0);
    }

    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Custom',
      apiKey: 'sk-provider-secret',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://api.example.com/anthropic',
        },
      ],
      models: [modelInput()],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;

    const claude = await testDaemon.client.listModels({ agentId: 'claude' });
    expect(new Set(claude.models.map((item) => item.model?.providerId))).toEqual(
      new Set(['anthropic', providerId]),
    );
    const custom = claude.models.find((item) => item.model?.providerId === providerId);
    expect(custom?.providerOfficial).toBe(false);
    expect(custom?.providerName).toBe('Custom');

    const qwen = await testDaemon.client.listModels({ agentId: 'qwen' });
    expect(qwen.models.some((item) => item.model?.providerId === providerId)).toBe(true);
    expect(qwen.models.some((item) => item.model?.providerId === 'anthropic')).toBe(false);
    expect(qwen.models.some((item) => item.model?.providerId === 'fake')).toBe(false);
  });

  it('内置官方供应商一律 native 直连', async () => {
    const testDaemon = await daemon();
    for (const agentId of ['claude', 'codex', 'gemini', 'qwen', 'kimi', 'opencode', 'deepseek']) {
      const response = await testDaemon.client.listModels({ agentId });
      const official = response.models.filter((item) => item.providerOfficial === true);
      expect(official.length).toBeGreaterThan(0);
      expect(
        official.every(
          (item) =>
            item.route === Route.NATIVE &&
            item.endpointProtocol === Protocol.UNSPECIFIED,
        ),
      ).toBe(true);
    }
  });

  it('官方预设添加项保持 gateway 路由', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'DeepSeek',
      apiKey: 'sk-deepseek-secret',
      presetId: 'deepseek',
      category: 'cn_official',
      endpoints: [
        {
          protocol: Protocol.OPENAI_CHAT,
          baseUrl: 'https://api.deepseek.com/v1',
        },
      ],
      models: [
        {
          ...modelInput(),
          bindings: [
            { protocol: Protocol.OPENAI_CHAT, upstreamModelId: 'upstream-chat' },
          ],
        },
      ],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;

    const models = await testDaemon.client.listModels({ agentId: 'deepseek' });
    const added = models.models.find((item) => item.model?.providerId === providerId);
    expect(added?.providerOfficial).toBe(false);
    expect(added?.route).toBe(Route.GATEWAY);
    const official = models.models.find((item) => item.model?.providerId === 'deepseek');
    expect(official?.providerOfficial).toBe(true);
    expect(official?.route).toBe(Route.NATIVE);
  });

  it('拒绝占用内置 providerId', async () => {
    const testDaemon = await daemon();
    let error: unknown;
    try {
      await testDaemon.client.upsertCustomProvider({
        providerId: 'anthropic',
        name: 'Anthropic Relay',
        apiKey: 'sk-relay-secret',
        endpoints: [
          {
            protocol: Protocol.ANTHROPIC_MESSAGES,
            baseUrl: 'https://relay.example.com/anthropic',
          },
        ],
        models: [modelInput()],
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.INVALID_ARGUMENT);
    expect((error as ConnectError).message).toContain('reserved for builtin provider');
  });

  it('DeepSeek Harness 的 openai_chat 提供商同协议直通', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'DeepSeek Gateway',
      apiKey: 'sk-deepseek-secret',
      endpoints: [
        {
          protocol: Protocol.OPENAI_CHAT,
          baseUrl: 'https://api.example.com/v1',
        },
      ],
      models: [
        {
          modelId: 'deepseek-flash',
          upstreamModelId: 'deepseek-flash',
          capabilities: {
            toolCalling: true,
            vision: false,
            reasoning: true,
            contextWindow: 128_000n,
            effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
          },
          bindings: [
            { protocol: Protocol.OPENAI_CHAT, upstreamModelId: 'deepseek-flash' },
          ],
        },
      ],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;

    const models = await testDaemon.client.listModels({ agentId: 'deepseek' });
    const custom = models.models.find((item) => item.model?.providerId === providerId);
    expect(custom?.state).toBe(AvailabilityState.AVAILABLE);
    expect(custom?.route).toBe(Route.GATEWAY);
    expect(custom?.endpointProtocol).toBe(Protocol.OPENAI_CHAT);
    expect(custom?.protocolPair).toBe('openai_chat->openai_chat');
  });

  it('保留预设来源元数据，改名不改变标识与密钥引用', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Kimi CN',
      apiKey: 'sk-kimi-secret',
      presetId: 'kimi',
      regionId: 'cn',
      category: 'cn_official',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://api.moonshot.cn/anthropic',
        },
        {
          protocol: Protocol.OPENAI_CHAT,
          baseUrl: 'https://api.moonshot.cn/v1',
        },
      ],
      models: [
        {
          ...modelInput(),
          bindings: [
            { protocol: Protocol.ANTHROPIC_MESSAGES, upstreamModelId: 'kimi-k2' },
            { protocol: Protocol.OPENAI_CHAT, upstreamModelId: 'kimi-k2' },
          ],
        },
      ],
    });
    const provider = created.provider;
    expect(provider).toBeDefined();
    if (provider === undefined) return;
    expect(provider.presetId).toBe('kimi');
    expect(provider.regionId).toBe('cn');
    expect(provider.category).toBe('cn_official');

    const renamed = await testDaemon.client.upsertCustomProvider({
      providerId: provider.providerId,
      name: 'Renamed Kimi',
      endpoints: provider.endpoints.map((endpoint) => ({
        protocol: endpoint.protocol,
        baseUrl: endpoint.baseUrl,
        authStyle: endpoint.authStyle,
      })),
      models: provider.models.map((model) => ({
        modelId: model.modelId,
        upstreamModelId: model.upstreamModelId,
        capabilities: model.capabilities,
        bindings: model.bindings,
      })),
    });
    expect(renamed.provider?.name).toBe('Renamed Kimi');
    expect(renamed.provider?.providerId).toBe(provider.providerId);
    expect(renamed.provider?.keyRef).toBe(provider.keyRef);
    expect(renamed.provider?.presetId).toBe('kimi');
    expect(renamed.provider?.regionId).toBe('cn');
    expect(renamed.provider?.category).toBe('cn_official');
    expect(renamed.provider?.endpoints).toHaveLength(2);
    expect(renamed.provider?.models).toHaveLength(1);
  });

  it('删除后详情不可用且模型消失', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Custom',
      apiKey: 'sk-provider-secret',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://api.example.com/anthropic',
        },
      ],
      models: [modelInput()],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;
    await testDaemon.client.deleteCustomProvider({ providerId });
    const listed = await testDaemon.client.listProviders({});
    expect(listed.providers.some((item) => item.providerId === providerId)).toBe(false);
    const models = await testDaemon.client.listModels({ agentId: 'fake-agent' });
    expect(models.models.some((item) => item.model?.providerId === providerId)).toBe(false);
  });
});

function deepSeekFetch(): {
  fetch: typeof globalThis.fetch;
  calls: ReturnType<typeof vi.fn>;
} {
  const calls = vi.fn(async () => {
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          balance_infos: [
            {
              currency: 'CNY',
              total_balance: '110.00',
              granted_balance: '10.00',
              topped_up_balance: '100.00',
            },
          ],
        }),
    } as unknown as Response;
  });
  return { fetch: calls as unknown as typeof globalThis.fetch, calls };
}

describe('[provider-usage/usage-config] 余量 RPC 与配置', () => {
  it('查询已添加供应商余量、配置与密钥保护', async () => {
    const usage = deepSeekFetch();
    const testDaemon = await startTestDaemon({
      scenario: 'happy',
      usageFetch: usage.fetch,
    });
    daemons.push(testDaemon);
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'DeepSeek',
      apiKey: 'sk-usage-secret',
      presetId: 'deepseek',
      category: 'cn_official',
      endpoints: [
        { protocol: Protocol.OPENAI_CHAT, baseUrl: 'https://api.deepseek.com' },
      ],
      models: [
        {
          ...modelInput(),
          bindings: [{ protocol: Protocol.OPENAI_CHAT, upstreamModelId: 'upstream-1' }],
        },
      ],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;

    const listed = await testDaemon.client.listProviderUsages({});
    const entry = listed.entries.find((item) => item.ref?.id === providerId);
    expect(entry?.state).toBe(ProviderUsageState.AVAILABLE);
    expect(entry?.amounts[0]?.total).toBe('110.00');
    expect(serialize(listed)).not.toContain('sk-usage-secret');
    expect(usage.calls).toHaveBeenCalledTimes(1);

    const fetched = await testDaemon.client.getProviderUsage({
      target: { kind: ProviderUsageKind.ADDED_PROVIDER, id: providerId },
      refresh: true,
    });
    expect(fetched.usage?.state).toBe(ProviderUsageState.AVAILABLE);
    expect(usage.calls).toHaveBeenCalledTimes(2);

    const config = await testDaemon.client.getProviderUsageConfig({ providerId });
    expect(config.config?.enabled).toBe(true);
    expect(config.config?.detectedAdapter).toBe('deepseek-balance');
    expect(config.config?.adapters.some((item) => item.id === 'opencode-go')).toBe(true);

    const saved = await testDaemon.client.setProviderUsageConfig({
      providerId,
      enabled: true,
      adapter: 'deepseek-balance',
      baseUrl: '',
      variant: '',
      organizationId: '',
      projectId: '',
      accessKeyId: 'AKID',
      secretAccessKey: 'SECRET',
      clearExtraCredentials: false,
    });
    expect(saved.config?.hasExtraCredentials).toBe(true);
    expect(serialize(saved)).not.toContain('AKID');
    expect(serialize(saved)).not.toContain('SECRET');

    const cleared = await testDaemon.client.setProviderUsageConfig({
      providerId,
      enabled: true,
      adapter: 'deepseek-balance',
      baseUrl: '',
      variant: '',
      organizationId: '',
      projectId: '',
      accessKeyId: '',
      secretAccessKey: '',
      clearExtraCredentials: true,
    });
    expect(cleared.config?.hasExtraCredentials).toBe(false);

    const template = usageTemplateById('newapi');
    if (template === null) throw new Error('missing newapi template');
    const recipeJson = JSON.stringify(template.recipe);
    const withTemplate = await testDaemon.client.setProviderUsageConfig({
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
      template: 'newapi',
      customRecipeJson: recipeJson,
    });
    expect(withTemplate.config?.template).toBe('newapi');
    expect(withTemplate.config?.customRecipeJson).toBe(recipeJson);
    expect(withTemplate.config?.templates.some((item) => item.id === 'newapi')).toBe(true);
    const reread = await testDaemon.client.getProviderUsageConfig({ providerId });
    expect(reread.config?.template).toBe('newapi');
    expect(reread.config?.customRecipeJson).toBe(recipeJson);

    await testDaemon.client.deleteCustomProvider({ providerId });
    const recreated = await testDaemon.client.upsertCustomProvider({
      providerId,
      name: 'DeepSeek',
      apiKey: 'sk-usage-secret',
      presetId: 'deepseek',
      category: 'cn_official',
      endpoints: [
        { protocol: Protocol.OPENAI_CHAT, baseUrl: 'https://api.deepseek.com' },
      ],
      models: [
        {
          ...modelInput(),
          bindings: [{ protocol: Protocol.OPENAI_CHAT, upstreamModelId: 'upstream-1' }],
        },
      ],
    });
    expect(recreated.provider?.providerId).toBe(providerId);
    const afterDelete = await testDaemon.client.getProviderUsageConfig({ providerId });
    expect(afterDelete.config?.hasExtraCredentials).toBe(false);
    expect(afterDelete.config?.adapter).toBe('');
    expect(afterDelete.config?.template).toBe('');
    expect(afterDelete.config?.customRecipeJson).toBe('');
  });

  it('未识别供应商返回 unsupported 且不请求上游', async () => {
    const usage = deepSeekFetch();
    const testDaemon = await startTestDaemon({
      scenario: 'happy',
      usageFetch: usage.fetch,
    });
    daemons.push(testDaemon);
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Relay',
      apiKey: 'sk-relay-secret',
      endpoints: [
        { protocol: Protocol.OPENAI_CHAT, baseUrl: 'https://relay.example.com/v1' },
      ],
      models: [
        {
          ...modelInput(),
          bindings: [{ protocol: Protocol.OPENAI_CHAT, upstreamModelId: 'upstream-1' }],
        },
      ],
    });
    const providerId = created.provider?.providerId;
    if (providerId === undefined) return;
    const listed = await testDaemon.client.listProviderUsages({});
    const entry = listed.entries.find((item) => item.ref?.id === providerId);
    expect(entry?.state).toBe(ProviderUsageState.UNSUPPORTED);
    expect(usage.calls).not.toHaveBeenCalled();
  });

  it('未知供应商返回 not_found', async () => {
    const testDaemon = await daemon();
    await expectDaemonBusinessCode(
      testDaemon.client.getProviderUsageConfig({ providerId: 'missing' }),
      DaemonErrorCode.NOT_FOUND,
    );
  });
});

describe('[provider-usage/official-subscriptions] 官方订阅 RPC', () => {
  it('返回已安装 Agent 元数据与额度，且不泄漏 token', async () => {
    const osHome = '/home/usage-user';
    const usageFetch = vi.fn(async () => {
      return {
        status: 200,
        text: async () =>
          JSON.stringify({
            five_hour: { utilization: 30, resets_at: '2026-11-26T15:00:00Z' },
            seven_day: { utilization: 55, resets_at: '2026-11-30T00:00:00Z' },
          }),
      } as unknown as Response;
    }) as unknown as typeof globalThis.fetch;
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
      usageFetch,
    });
    daemons.push(testDaemon);

    const list = await testDaemon.client.listOfficialSubscriptions({});
    expect(list.subscriptions.map((item) => item.agentId)).toEqual(['claude']);
    expect(list.subscriptions[0]?.installed).toBe(true);
    expect(serialize(list)).not.toContain('token-sentinel');

    const usages = await testDaemon.client.listOfficialSubscriptionUsages({});
    expect(usages.entries[0]?.state).toBe(ProviderUsageState.AVAILABLE);
    expect(usages.entries[0]?.windows.map((item) => item.id)).toEqual([
      'five_hour',
      'seven_day',
    ]);
    expect(serialize(usages)).not.toContain('token-sentinel');

    const one = await testDaemon.client.getProviderUsage({
      target: { kind: ProviderUsageKind.OFFICIAL_SUBSCRIPTION, id: 'claude' },
      refresh: true,
    });
    expect(one.usage?.state).toBe(ProviderUsageState.AVAILABLE);
    expect(serialize(one)).not.toContain('token-sentinel');
  });

  it('未启用时不返回官方订阅', async () => {
    const testDaemon = await daemon();
    const list = await testDaemon.client.listOfficialSubscriptions({});
    expect(list.subscriptions).toHaveLength(0);
  });
});

describe('[custom-providers/create-from-plan-variant] 套餐版本创建', () => {
  it('只保存所选套餐端点与预设默认值', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: '火山方舟 Coding Plan',
      apiKey: 'sk-volc-coding',
      presetId: 'volcengine-coding-plan',
      regionId: 'cn',
      category: 'cn_official',
      defaultModelId: 'ark-code-latest',
      defaultEffort: EffortLevel.MEDIUM,
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
        },
      ],
      models: [
        {
          ...modelInput(),
          modelId: 'ark-code-latest',
          upstreamModelId: 'ark-code-latest',
          bindings: [
            { protocol: Protocol.ANTHROPIC_MESSAGES, upstreamModelId: 'ark-code-latest' },
          ],
        },
      ],
    });
    const provider = created.provider;
    expect(provider).toBeDefined();
    if (provider === undefined) return;
    expect(provider.presetId).toBe('volcengine-coding-plan');
    expect(provider.regionId).toBe('cn');
    expect(provider.defaultModelId).toBe('ark-code-latest');
    expect(provider.defaultEffort).toBe(EffortLevel.MEDIUM);
    expect(provider.endpoints.map((endpoint) => endpoint.baseUrl)).toEqual([
      'https://ark.cn-beijing.volces.com/api/coding',
    ]);

    const models = await testDaemon.client.listModels({ agentId: 'claude' });
    expect(
      models.providerDefaults.some(
        (item) =>
          item.providerId === provider.providerId &&
          item.modelId === 'ark-code-latest' &&
          item.defaultEffort === EffortLevel.MEDIUM,
      ),
    ).toBe(true);
  })

  it('非法默认模型或强度不写入供应商记录', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Demo',
      apiKey: 'sk-demo',
      defaultModelId: 'missing-model',
      defaultEffort: EffortLevel.HIGH,
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'https://api.example.com/anthropic',
        },
      ],
      models: [modelInput()],
    });
    expect(created.provider?.defaultModelId ?? '').toBe('');
    expect(created.provider?.defaultEffort ?? EffortLevel.UNSPECIFIED).toBe(
      EffortLevel.UNSPECIFIED,
    );
  })
})

describe('[custom-providers/endpoint-auth-none] 无认证端点与端点请求定制', () => {
  it('无认证端点无需 API Key 即可创建并可用', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Ollama Local',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'http://localhost:11434/anthropic',
          authStyle: 'none',
          allowLoopback: true,
        },
      ],
      models: [modelInput()],
    });
    const provider = created.provider;
    expect(provider).toBeDefined();
    if (provider === undefined) return;
    expect(provider.keyRef).toBe('');
    expect(provider.endpoints[0]?.authStyle).toBe('none');
    expect(provider.endpoints[0]?.allowLoopback).toBe(true);

    const models = await testDaemon.client.listModels({ agentId: 'fake-gateway-agent' });
    const custom = models.models.find(
      (item) => item.model?.providerId === provider.providerId,
    );
    expect(custom?.state).toBe(AvailabilityState.AVAILABLE);
    expect(custom?.credentialSource).toBe(CredentialSource.NONE);
  });

  it('[custom-providers/endpoint-request-customization] 保存并回显鉴权与请求定制字段', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.upsertCustomProvider({
      name: 'Azure Demo',
      apiKey: 'sk-azure-secret',
      endpoints: [
        {
          protocol: Protocol.OPENAI_CHAT,
          baseUrl: 'https://demo.openai.azure.com/openai/deployments/m1',
          authStyle: 'header',
          authHeader: 'api-key',
          headers: { 'X-Tenant': 'demo' },
          query: { 'api-version': '2024-10-21' },
          extraBodyJson: '{"temperature":0.2}',
          allowLoopback: true,
        },
      ],
      models: [
        {
          ...modelInput(),
          bindings: [{ protocol: Protocol.OPENAI_CHAT, upstreamModelId: 'upstream-1' }],
        },
      ],
    });
    const provider = created.provider;
    expect(provider).toBeDefined();
    if (provider === undefined) return;
    expect(serialize(provider)).not.toContain('sk-azure-secret');
    expect(provider.endpoints[0]).toMatchObject({
      authStyle: 'header',
      authHeader: 'api-key',
      allowLoopback: true,
      extraBodyJson: '{"temperature":0.2}',
    });
    expect(provider.endpoints[0]?.headers['X-Tenant']).toBe('demo');
    expect(provider.endpoints[0]?.query['api-version']).toBe('2024-10-21');

    const listed = await testDaemon.client.listProviders({});
    const listedProvider = listed.providers.find(
      (item) => item.providerId === provider.providerId,
    );
    expect(listedProvider?.endpoints[0]?.authHeader).toBe('api-key');
    expect(listedProvider?.endpoints[0]?.headers['X-Tenant']).toBe('demo');
  });

  it('非法 extraBodyJson 返回 invalid_argument', async () => {
    const testDaemon = await daemon();
    await expectDaemonBusinessCode(
      testDaemon.client.upsertCustomProvider({
        name: 'Bad Extra Body',
        apiKey: 'sk-test',
        endpoints: [
          {
            protocol: Protocol.OPENAI_CHAT,
            baseUrl: 'https://api.example.com/v1',
            extraBodyJson: 'not-json',
          },
        ],
        models: [modelInput()],
      }),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
  });
});


describe('[custom-providers/provider-oauth-credential-ref] OAuth 凭据引用', () => {
  it('通过 RPC 完成设备码登录并通过 credentialRef 保存供应商', async () => {
    const oauthFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://github.com/login/device/code') {
        return new Response(
          JSON.stringify({
            device_code: 'device-code-1',
            user_code: 'ABCD-EFGH',
            verification_uri: 'https://github.com/login/device',
            expires_in: 900,
            interval: 5,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://github.com/login/oauth/access_token') {
        return new Response(
          JSON.stringify({
            access_token: 'gho-token-sentinel',
            refresh_token: 'gho-refresh-sentinel',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`unexpected OAuth URL ${url}`);
    }) as unknown as typeof globalThis.fetch;
    const testDaemon = await startTestDaemon({ scenario: 'happy', oauthFetch });
    daemons.push(testDaemon);

    const started = await testDaemon.client.startProviderOAuth({ presetId: 'github-copilot' });
    expect(started.userCode).toBe('ABCD-EFGH');
    expect(started.verificationUri).toBe('https://github.com/login/device');
    const polled = await testDaemon.client.pollProviderOAuth({ loginId: started.loginId });
    expect(polled.status).toBe(ProviderOauthStatus.AUTHORIZED);
    const credentialRef = polled.credentialRef;
    expect(credentialRef.length).toBeGreaterThan(0);
    expect(serialize(polled)).not.toContain('gho-token-sentinel');

    const created = await testDaemon.client.upsertCustomProvider({
      name: 'GitHub Copilot',
      credentialRef,
      presetId: 'github-copilot',
      regionId: 'global',
      category: 'third_party',
      endpoints: [
        {
          protocol: Protocol.OPENAI_CHAT,
          baseUrl: 'https://api.githubcopilot.com',
          authStyle: 'bearer',
        },
      ],
      models: [
        {
          modelId: 'claude-sonnet-5',
          upstreamModelId: 'claude-sonnet-5',
          capabilities: {
            toolCalling: true,
            vision: true,
            reasoning: true,
            contextWindow: 200000n,
            effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
          },
          bindings: [{ protocol: Protocol.OPENAI_CHAT, upstreamModelId: 'claude-sonnet-5' }],
        },
      ],
    });
    const provider = created.provider;
    expect(provider).toBeDefined();
    if (provider === undefined) return;
    expect(provider.keyRef).toBe(credentialRef);
    expect(provider.keyRef).not.toContain('gho-token-sentinel');
    expect(serialize(created)).not.toContain('gho-token-sentinel');

    const stored = JSON.parse((await testDaemon.vault.get(credentialRef)) ?? '{}') as Record<string, unknown>;
    expect(stored).toMatchObject({
      kind: 'oauth',
      provider: 'github-copilot',
      accessToken: 'gho-token-sentinel',
      refreshToken: 'gho-refresh-sentinel',
    });

    const models = await testDaemon.client.listModels({ agentId: 'claude' });
    const custom = models.models.find((item) => item.model?.providerId === provider.providerId);
    expect(custom?.state).toBe(AvailabilityState.AVAILABLE);
    expect(custom?.credentialSource).toBe(CredentialSource.API_KEY);
  });

  it('不存在的 credentialRef 被拒绝', async () => {
    const testDaemon = await daemon();
    await expectDaemonBusinessCode(
      testDaemon.client.upsertCustomProvider({
        name: 'GitHub Copilot',
        credentialRef: 'missing-credential-ref',
        endpoints: [
          {
            protocol: Protocol.OPENAI_CHAT,
            baseUrl: 'https://api.githubcopilot.com',
          },
        ],
        models: [modelInput()],
      }),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
  });
});
