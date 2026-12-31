import { describe, expect, it } from 'vitest';
import { computeAvailability } from './availability.js';
import { agentProfile, normalizeCustomProvider } from './catalog.js';
import type { CatalogProvider, CustomProvider, ProviderModel } from './types.js';

const capabilities = {
  toolCalling: true,
  vision: false,
  reasoning: false,
  contextWindow: 128_000,
  effortLevels: ['low', 'medium', 'high'] as const,
};

function model(overrides: Partial<ProviderModel> = {}): ProviderModel {
  return {
    modelId: 'model-1',
    upstreamModelId: 'upstream-1',
    capabilities: { ...capabilities, effortLevels: [...capabilities.effortLevels] },
    bindings: [],
    ...overrides,
  };
}

function custom(overrides: Partial<CustomProvider> = {}): CatalogProvider {
  const provider = normalizeCustomProvider({
    providerId: 'custom-1',
    name: 'Custom',
    keyRef: 'key-1',
    endpoints: [{ protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' }],
    models: [model()],
    ...overrides,
  });
  return { ...provider, kind: 'custom' };
}

const hasKey = (): boolean => true;

describe('[model-switching/availability-per-agent] 可用性', () => {
  it('内置 fake 模型 route=native 且可用', () => {
    const builtin: CatalogProvider = {
      providerId: 'fake',
      name: 'Fake',
      kind: 'builtin',
      endpoints: [],
      models: [model({ modelId: 'fake-model-a', upstreamModelId: 'fake-model-a' })],
    };
    const availability = computeAvailability({
      agent: agentProfile('fake-agent', 'anthropic_messages'),
      provider: builtin,
      model: builtin.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({ state: 'available', route: 'native', credentialSource: 'none' });
  });

  it('同协议端点直通，无转换 warning', () => {
    const provider = custom();
    const availability = computeAvailability({
      agent: agentProfile('fake-agent', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({
      state: 'available',
      route: 'gateway',
      endpointProtocol: 'anthropic_messages',
      protocolPair: 'anthropic_messages->anthropic_messages',
      warnings: [],
    });
  });

  it('仅 OpenAI Chat 端点时 Anthropic 入站走转换', () => {
    const provider = custom({
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' }],
    });
    const availability = computeAvailability({
      agent: agentProfile('fake-agent', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({
      state: 'available',
      route: 'gateway',
      endpointProtocol: 'openai_chat',
      protocolPair: 'anthropic_messages->openai_chat',
      warnings: ['protocol_translated'],
    });
  });

  it('Responses 入站优先同族 Chat，其次 Anthropic', () => {
    const provider = custom({
      endpoints: [
        { protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' },
        { protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' },
      ],
      models: [
        model({
          bindings: [
            { protocol: 'anthropic_messages' },
            { protocol: 'openai_chat' },
          ],
        }),
      ],
    });
    const availability = computeAvailability({
      agent: agentProfile('codex', 'openai_responses'),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability.endpointProtocol).toBe('openai_chat');
    expect(availability.protocolPair).toBe('openai_responses->openai_chat');
  });

  it('Responses 入站只有 Anthropic 端点时走 Responses→Anthropic', () => {
    const provider = custom();
    const availability = computeAvailability({
      agent: agentProfile('codex', 'openai_responses'),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({
      state: 'available',
      endpointProtocol: 'anthropic_messages',
      protocolPair: 'openai_responses->anthropic_messages',
    });
  });

  it('Anthropic 入站只有 Responses 端点时 P0 不支持', () => {
    const provider = custom({
      endpoints: [{ protocol: 'openai_responses', baseUrl: 'https://api.example.com/v1' }],
    });
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability.state).toBe('unavailable');
    expect(availability.reasons).toContain('gateway_protocol_unsupported');
  });

  it('模型绑定与端点无交集时 provider_endpoint_missing', () => {
    const provider = custom({
      models: [model({ bindings: [{ protocol: 'openai_chat' }] })],
    });
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability.reasons).toContain('provider_endpoint_missing');
  });

  it('凭据缺失时不可用', () => {
    const provider = custom();
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: () => false,
    });
    expect(availability.state).toBe('unavailable');
    expect(availability.reasons).toContain('credential_missing');
  });

  it('无认证端点无需凭据且 credentialSource=none', () => {
    const provider = custom({
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1', authStyle: 'none' }],
    });
    delete provider.keyRef;
    const availability = computeAvailability({
      agent: agentProfile('fake-agent', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: () => false,
    });
    expect(availability).toMatchObject({
      state: 'available',
      route: 'gateway',
      credentialSource: 'none',
      endpointProtocol: 'openai_chat',
    });
  });

  it('需要鉴权的自定义 Header 端点缺少 Key 时不可用', () => {
    const provider = custom({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com/v1',
          authStyle: 'header',
          authHeader: 'api-key',
        },
      ],
    });
    delete provider.keyRef;
    const availability = computeAvailability({
      agent: agentProfile('fake-agent', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: () => false,
    });
    expect(availability).toMatchObject({
      state: 'unavailable',
      reasons: ['credential_missing'],
    });
  });

  it('转换目标缺少 tool calling 时不可用', () => {
    const provider = custom({
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' }],
      models: [
        model({
          capabilities: { ...capabilities, effortLevels: ['low'], toolCalling: false },
        }),
      ],
    });
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability.reasons).toContain('model_no_tool_calling');
  });

  it('转换端点全部缺少凭据时 credential_missing', () => {
    const provider = custom({
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' }],
    });
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: () => false,
    });
    expect(availability.reasons).toContain('credential_missing');
  });

  it('编码 Agent 要求 tool calling', () => {
    const provider = custom({
      models: [model({ capabilities: { ...capabilities, effortLevels: ['low'], toolCalling: false } })],
    });
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages'),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability.reasons).toContain('model_no_tool_calling');
  });
});

describe('[custom-providers/effective-route] 双端点直通', () => {
  it('Anthropic + Responses 双端点下两个 Agent 都直通', () => {
    const provider = custom({
      endpoints: [
        { protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' },
        { protocol: 'openai_responses', baseUrl: 'https://api.example.com/v1' },
      ],
      models: [
        model({
          bindings: [
            { protocol: 'anthropic_messages' },
            { protocol: 'openai_responses' },
          ],
        }),
      ],
    });
    const providerModel = provider.models[0]!;
    const claude = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages'),
      provider,
      model: providerModel,
      hasCredential: hasKey,
    });
    const codex = computeAvailability({
      agent: agentProfile('codex', 'openai_responses'),
      provider,
      model: providerModel,
      hasCredential: hasKey,
    });
    expect(claude).toMatchObject({
      route: 'gateway',
      endpointProtocol: 'anthropic_messages',
      warnings: [],
    });
    expect(codex).toMatchObject({
      route: 'gateway',
      endpointProtocol: 'openai_responses',
      warnings: [],
    });
  });
});

describe('[model-switching/gateway-unsupported] 网关不支持', () => {
  it('不支持 gateway 路由时自定义提供商不可用', () => {
    const provider = custom();
    const availability = computeAvailability({
      agent: agentProfile('fake-agent', 'anthropic_messages', { gatewayRouting: false }),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({
      state: 'unavailable',
      reasons: ['gateway_unsupported'],
      route: 'gateway',
    });
  });

  it('native 路由不受 gateway 能力影响', () => {
    const builtin: CatalogProvider = {
      providerId: 'anthropic',
      name: 'Anthropic',
      kind: 'builtin',
      endpoints: [],
      models: [model({ modelId: 'default', upstreamModelId: 'default' })],
    };
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages', { gatewayRouting: false }),
      provider: builtin,
      model: builtin.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({ state: 'available', route: 'native' });
  });
});

describe('[model-switching/native-auth-gate] 官方登录态门禁', () => {
  function builtin(): CatalogProvider {
    return {
      providerId: 'anthropic',
      name: 'Anthropic',
      kind: 'builtin',
      endpoints: [],
      models: [
        model({ modelId: 'default', upstreamModelId: 'default' }),
        model({ modelId: 'claude-opus', upstreamModelId: 'claude-opus' }),
      ],
    };
  }

  it('未登录时官方模型不可用且保持 native 路由', () => {
    const provider = builtin();
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages', {
        nativeAuth: 'unauthenticated',
      }),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({
      state: 'unavailable',
      reasons: ['agent_not_authenticated'],
      route: 'native',
      credentialSource: 'none',
    });
  });

  it('无法确定登录态时保持可用', () => {
    const provider = builtin();
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages', { nativeAuth: 'unknown' }),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({ state: 'available', route: 'native' });
  });

  it('已登录时官方模型可用', () => {
    const provider = builtin();
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages', {
        nativeAuth: 'authenticated',
      }),
      provider,
      model: provider.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({
      state: 'available',
      route: 'native',
      credentialSource: 'none',
    });
  });
});

describe('[model-switching/native-model-scope] native 模型范围', () => {
  it('ACP 仅 default 模型 native 可用', () => {
    const provider: CatalogProvider = {
      providerId: 'gemini',
      name: 'Google Gemini',
      kind: 'builtin',
      endpoints: [],
      models: [
        model({ modelId: 'default', upstreamModelId: 'default' }),
        model({ modelId: 'gemini-other', upstreamModelId: 'gemini-other' }),
      ],
    };
    const agent = agentProfile('gemini', 'gemini_generate_content', {
      nativeAuth: 'authenticated',
      nativeModelIds: ['default'],
    });
    expect(
      computeAvailability({
        agent,
        provider,
        model: provider.models[0]!,
        hasCredential: hasKey,
      }),
    ).toMatchObject({ state: 'available', route: 'native' });
    expect(
      computeAvailability({
        agent,
        provider,
        model: provider.models[1]!,
        hasCredential: hasKey,
      }),
    ).toMatchObject({
      state: 'unavailable',
      reasons: ['agent_no_model_switch'],
      route: 'native',
    });
  });
});

describe('[model-switching/gateway-unsupported] 网关能力', () => {
  it('不支持 gateway 路由时 fail-closed', () => {
    const provider = custom();
    const modelRef = provider.models[0]!;
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages', { gatewayRouting: false }),
      provider,
      model: modelRef,
      hasCredential: hasKey,
    });
    expect(availability.state).toBe('unavailable');
    expect(availability.reasons).toContain('gateway_unsupported');
  });
});

describe('[model-switching/cross-agent-builtin-unavailable] 跨 Agent 内置供应商', () => {
  const openai: CatalogProvider = {
    providerId: 'openai',
    name: 'OpenAI',
    kind: 'builtin',
    endpoints: [],
    models: [model({ modelId: 'gpt-6.2-sol', upstreamModelId: 'gpt-6.2-sol' })],
  };

  it('非当前 Agent 官方的内置模型不可用且保持 native', () => {
    const availability = computeAvailability({
      agent: agentProfile('claude', 'anthropic_messages', {
        officialProviderId: 'anthropic',
        nativeAuth: 'authenticated',
      }),
      provider: openai,
      model: openai.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({
      state: 'unavailable',
      reasons: ['agent_no_model_switch'],
      route: 'native',
      credentialSource: 'none',
    });
  });

  it('无官方映射的调用方保持可用', () => {
    const availability = computeAvailability({
      agent: agentProfile('plain-agent', 'anthropic_messages'),
      provider: openai,
      model: openai.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({ state: 'available', route: 'native' });
  });
});

describe('[model-switching/cross-agent-builtin-official-unchanged] 官方内置模型', () => {
  it('当前 Agent 的官方内置模型不受跨 Agent 约束影响', () => {
    const openai: CatalogProvider = {
      providerId: 'openai',
      name: 'OpenAI',
      kind: 'builtin',
      endpoints: [],
      models: [model({ modelId: 'gpt-6.2-sol', upstreamModelId: 'gpt-6.2-sol' })],
    };
    const availability = computeAvailability({
      agent: agentProfile('codex', 'openai_responses', {
        officialProviderId: 'openai',
        nativeAuth: 'authenticated',
      }),
      provider: openai,
      model: openai.models[0]!,
      hasCredential: hasKey,
    });
    expect(availability).toMatchObject({
      state: 'available',
      route: 'native',
      credentialSource: 'none',
    });
  });
});
