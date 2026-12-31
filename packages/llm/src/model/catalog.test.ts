import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PROVIDERS,
  DEFAULT_MODEL_REF,
  effectiveCapabilities,
  effectiveUpstreamModelId,
  findModel,
  joinEndpointUrl,
  agentProfile,
  mergeCatalog,
  isProtocolPairSupported,
  nearestLowerEffort,
  normalizeCustomProvider,
  validateCustomProvider,
} from './catalog.js';
import type { CustomProvider } from './types.js';

function provider(overrides: Partial<CustomProvider> = {}): CustomProvider {
  return {
    providerId: 'custom-1',
    name: 'Custom',
    keyRef: 'key-1',
    endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1/' }],
    models: [
      {
        modelId: 'model-1',
        upstreamModelId: 'upstream-1',
        capabilities: {
          toolCalling: true,
          vision: false,
          reasoning: false,
          contextWindow: 128_000,
          effortLevels: ['low', 'medium', 'high'],
        },
        bindings: [],
      },
    ],
    ...overrides,
  };
}

describe('[model-switching/model-ref] ModelRef 与目录', () => {
  it('内置 fake 提供商提供默认模型', () => {
    const catalog = mergeCatalog([]);
    expect(findModel(catalog, DEFAULT_MODEL_REF)?.model.modelId).toBe('fake-model-a');
    expect(BUILTIN_PROVIDERS[0]?.providerId).toBe('fake');
  });

  it('内置 native providers 提供 default 模型', () => {
    const catalog = mergeCatalog([]);
    expect(
      findModel(catalog, { providerId: 'anthropic', modelId: 'default' })?.provider.providerId,
    ).toBe('anthropic');
    expect(
      findModel(catalog, { providerId: 'openai', modelId: 'default' })?.model.capabilities
        .toolCalling,
    ).toBe(true);
  });

  it('[model-switching/legacy-default-resolves] default 为 hidden 且保留具体模型', () => {
    const catalog = mergeCatalog([]);
    const openai = catalog.find((provider) => provider.providerId === 'openai');
    const anthropic = catalog.find((provider) => provider.providerId === 'anthropic');
    expect(openai?.models.find((model) => model.modelId === 'default')?.hidden).toBe(true);
    expect(anthropic?.models.find((model) => model.modelId === 'default')?.hidden).toBe(true);
    expect(
      openai?.models.filter((model) => model.hidden !== true).length,
    ).toBeGreaterThan(5);
    expect(
      findModel(catalog, { providerId: 'openai', modelId: 'gpt-6.2-sol' }),
    ).not.toBeNull();
  });

  it('同一 ModelRef 在不同 Agent 下可解析到不同 binding', () => {
    const custom = normalizeCustomProvider(
      provider({
        endpoints: [
          { protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' },
          { protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' },
        ],
        models: [
          {
            modelId: 'model-1',
            upstreamModelId: 'upstream-default',
            capabilities: {
              toolCalling: true,
              vision: false,
              reasoning: false,
              contextWindow: 128_000,
              effortLevels: ['low', 'medium', 'high'],
            },
            bindings: [
              { protocol: 'anthropic_messages', upstreamModelId: 'upstream-anthropic' },
              { protocol: 'openai_chat', upstreamModelId: 'upstream-chat' },
            ],
          },
        ],
      }),
    );
    const model = custom.models[0];
    expect(model).toBeDefined();
    if (model === undefined) return;
    expect(effectiveUpstreamModelId(model, 'anthropic_messages')).toBe('upstream-anthropic');
    expect(effectiveUpstreamModelId(model, 'openai_chat')).toBe('upstream-chat');
    expect(effectiveCapabilities(model, 'openai_chat').toolCalling).toBe(true);
  });
});

describe('[custom-providers/protocol-binding] 协议绑定', () => {
  it('单端点无绑定时隐式绑定该协议', () => {
    const normalized = normalizeCustomProvider(provider());
    expect(normalized.models[0]?.bindings).toEqual([{ protocol: 'openai_chat' }]);
  });

  it('端点 URL 按协议追加固定路径且不重复版本段', () => {
    expect(joinEndpointUrl('https://api.example.com/anthropic', 'anthropic_messages')).toBe(
      'https://api.example.com/anthropic/v1/messages',
    );
    expect(joinEndpointUrl('https://api.example.com/v1/', 'openai_chat')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
  });
});

describe('[custom-providers/endpoint-validation] 端点校验', () => {
  it('重复协议被拒绝', () => {
    const errors = validateCustomProvider(
      provider({
        endpoints: [
          { protocol: 'openai_chat', baseUrl: 'https://a.example.com' },
          { protocol: 'openai_chat', baseUrl: 'https://b.example.com' },
        ],
      }),
    );
    expect(errors.some((error) => error.includes('duplicate'))).toBe(true);
  });

  it('缺少 baseUrl、非 http(s) 或非法 URL 被拒绝', () => {
    for (const baseUrl of ['', 'ftp://example.com', 'not a url']) {
      const errors = validateCustomProvider(
        provider({ endpoints: [{ protocol: 'openai_chat', baseUrl }] }),
      );
      expect(errors.length).toBeGreaterThan(0);
    }
  });

  it('缺少名称、端点或鉴权端点缺少 Key 被拒绝', () => {
    expect(
      validateCustomProvider(provider({ name: '  ', keyRef: '', endpoints: [] })),
    ).toEqual(
      expect.arrayContaining([
        'provider name is required',
        'at least one endpoint is required',
      ]),
    );
    const missingKey = provider({
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' }],
    });
    delete missingKey.keyRef;
    expect(validateCustomProvider(missingKey)).toEqual(
      expect.arrayContaining(['endpoint openai_chat requires a credential']),
    );
  });

  it('nearestLowerEffort 在无更低级别时选择最近的可用级别', () => {
    expect(nearestLowerEffort('low', ['medium', 'high'])).toBe('medium');
    expect(nearestLowerEffort('high', ['low', 'medium'])).toBe('medium');
    expect(nearestLowerEffort('high', [])).toBe('high');
  });

  it('多端点时模型必须显式绑定', () => {
    const errors = validateCustomProvider(
      provider({
        endpoints: [
          { protocol: 'anthropic_messages', baseUrl: 'https://a.example.com' },
          { protocol: 'openai_chat', baseUrl: 'https://b.example.com' },
        ],
      }),
    );
    expect(errors.some((error) => error.includes('explicit protocol bindings'))).toBe(true);
  });

  it('绑定到未配置协议被拒绝', () => {
    const errors = validateCustomProvider(
      provider({
        models: [
          {
            modelId: 'm',
            upstreamModelId: 'u',
            capabilities: {
              toolCalling: true,
              vision: false,
              reasoning: false,
              contextWindow: 8_000,
              effortLevels: ['low'],
            },
            bindings: [{ protocol: 'anthropic_messages' }],
          },
        ],
      }),
    );
    expect(errors.some((error) => error.includes('unknown endpoint protocol'))).toBe(true);
  });
});

describe('[custom-providers/endpoint-auth-validation] 端点鉴权与请求定制校验', () => {
  it('[custom-providers/endpoint-key-optional] 允许无认证端点无 Key 并放行回环开关', () => {
    const keyless = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'http://localhost:11434/v1',
          authStyle: 'none',
          allowLoopback: true,
        },
      ],
    });
    delete keyless.keyRef;
    expect(validateCustomProvider(keyless)).toEqual([]);
  });

  it('接受自定义 Header、附加 headers/query/extraBody', () => {
    const custom = provider({
      endpoints: [
        {
          protocol: 'anthropic_messages',
          baseUrl: 'https://api.example.com',
          authStyle: 'header',
          authHeader: 'api-key',
          headers: { 'X-Tenant': 'demo' },
          query: { 'api-version': '2024-10-21' },
          extraBody: { temperature: 0.2, metadata: { source: 'endpoint' } },
        },
      ],
    });
    expect(validateCustomProvider(custom)).toEqual([]);
  });

  it('拒绝非法 authStyle、缺失或保留 authHeader', () => {
    const invalidStyle = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          authStyle: 'oauth' as never,
        },
      ],
    });
    expect(validateCustomProvider(invalidStyle)).toEqual(
      expect.arrayContaining([expect.stringContaining('unknown authStyle')]),
    );

    const missingHeader = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          authStyle: 'header',
        },
      ],
    });
    expect(validateCustomProvider(missingHeader)).toEqual(
      expect.arrayContaining([
        'endpoint openai_chat: authHeader is required for authStyle header',
      ]),
    );

    const reservedHeader = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          authStyle: 'header',
          authHeader: 'content-type',
        },
      ],
    });
    expect(validateCustomProvider(reservedHeader)).toEqual(
      expect.arrayContaining([expect.stringContaining('authHeader content-type is reserved')]),
    );

    const conflictingHeader = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          authStyle: 'header',
          authHeader: 'X-Relay-Key',
          headers: { 'x-relay-key': 'tenant' },
        },
      ],
    });
    expect(validateCustomProvider(conflictingHeader)).toEqual(
      expect.arrayContaining([expect.stringContaining('conflicts with authHeader')]),
    );

    const headerWithBearer = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          authStyle: 'bearer',
          authHeader: 'api-key',
        },
      ],
    });
    expect(validateCustomProvider(headerWithBearer)).toEqual(
      expect.arrayContaining([expect.stringContaining('authHeader is only allowed')]),
    );
  });

  it('拒绝保留或非法静态 headers、query 与非对象/保留字段 extraBody', () => {
    const badHeaders = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          headers: { Authorization: 'secret', 'Bad Header': 'x' },
        },
      ],
    });
    expect(validateCustomProvider(badHeaders)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('header Authorization is reserved'),
        expect.stringContaining('invalid header name'),
      ]),
    );

    const badQuery = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          query: { '': 'x' },
        },
      ],
    });
    expect(validateCustomProvider(badQuery)).toEqual(
      expect.arrayContaining([expect.stringContaining('invalid query parameter name')]),
    );

    const reservedBody = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          extraBody: { model: 'evil', stream: false, temperature: 0.2 },
        },
      ],
    });
    expect(validateCustomProvider(reservedBody)).toEqual(
      expect.arrayContaining([
        'endpoint openai_chat: extraBody field model is reserved',
        'endpoint openai_chat: extraBody field stream is reserved',
      ]),
    );

    const arrayBody = provider({
      endpoints: [
        {
          protocol: 'openai_chat',
          baseUrl: 'https://api.example.com',
          extraBody: [] as unknown as Record<string, unknown>,
        },
      ],
    });
    expect(validateCustomProvider(arrayBody)).toEqual(
      expect.arrayContaining(['endpoint openai_chat: extraBody must be a JSON object']),
    );
  });
});

describe('[provider-catalogs] 内置多厂商目录与 Gemini 协议', () => {
  it('包含九类厂商且内置官方模型走 native', async () => {
    const { computeAvailability } = await import('./availability.js');
    const catalog = mergeCatalog([]);
    const ids = catalog.map((provider) => provider.providerId);
    for (const id of ['anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'qwen', 'kimi', 'glm', 'minimax']) {
      expect(ids).toContain(id);
    }
    const gemini = catalog.find((provider) => provider.providerId === 'gemini');
    expect(gemini).toBeDefined();
    if (gemini === undefined) return;
    const availability = computeAvailability({
      agent: agentProfile('gemini', 'gemini_generate_content'),
      provider: gemini,
      model: gemini.models[0]!,
      hasCredential: () => false,
    });
    expect(availability).toMatchObject({
      state: 'available',
      route: 'native',
      credentialSource: 'none',
    });
    expect(isProtocolPairSupported('anthropic_messages', 'gemini_generate_content')).toBe(true);
    expect(isProtocolPairSupported('gemini_generate_content', 'openai_chat')).toBe(true);
  });

  it('内置 providerId 为保留标识', () => {
    const errors = validateCustomProvider(
      normalizeCustomProvider({
        ...provider({ endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' }] }),
        providerId: 'deepseek',
      }),
    );
    expect(errors.some((error) => error.includes('reserved for builtin provider'))).toBe(true);
  });
});
