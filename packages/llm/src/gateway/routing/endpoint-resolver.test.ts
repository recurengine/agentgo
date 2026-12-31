import { describe, expect, it } from 'vitest';
import { normalizeCustomProvider, type CatalogProvider, type ProviderModel } from '../../model/index.js';
import { resolveEndpoint, upstreamUrlFor } from './endpoint-resolver.js';

const capabilities = {
  toolCalling: true,
  vision: false,
  reasoning: false,
  contextWindow: 128_000,
  effortLevels: ['low', 'medium', 'high'] as const,
};

function model(bindings: ProviderModel['bindings']): ProviderModel {
  return {
    modelId: 'model-1',
    upstreamModelId: 'upstream-default',
    capabilities: { ...capabilities, effortLevels: [...capabilities.effortLevels] },
    bindings,
  };
}

function provider(
  endpoints: CatalogProvider['endpoints'],
  providerModel: ProviderModel = model([]),
): CatalogProvider {
  const custom = normalizeCustomProvider({
    providerId: 'custom-1',
    name: 'Custom',
    keyRef: 'key-1',
    endpoints,
    models: [providerModel],
  });
  return { ...custom, kind: 'custom' };
}

const hasCredential = (): boolean => true;

describe('[model-gateway/endpoint-resolution] 端点解析', () => {
  it('同协议优先直通', () => {
    const p = provider(
      [{ protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' }],
    );
    const resolved = resolveEndpoint({
      provider: p,
      model: p.models[0]!,
      inboundProtocol: 'anthropic_messages',
      hasCredential,
    });
    expect(resolved).toMatchObject({
      mode: 'passthrough',
      protocolPair: 'anthropic_messages->anthropic_messages',
      endpointProtocol: 'anthropic_messages',
      upstreamModelId: 'upstream-default',
    });
    expect(upstreamUrlFor(resolved, '/v1/messages')).toBe(
      'https://api.example.com/anthropic/v1/messages',
    );
  });

  it('Anthropic 入站只有 Chat 端点时选择转换', () => {
    const p = provider(
      [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' }],
    );
    const resolved = resolveEndpoint({
      provider: p,
      model: p.models[0]!,
      inboundProtocol: 'anthropic_messages',
      hasCredential,
    });
    expect(resolved).toMatchObject({
      mode: 'translated',
      outboundProtocol: 'openai_chat',
      protocolPair: 'anthropic_messages->openai_chat',
    });
  });

  it('Responses 入站同族 Chat 优先于 Anthropic', () => {
    const p = provider(
      [
        { protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' },
        { protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' },
      ],
      model([{ protocol: 'anthropic_messages' }, { protocol: 'openai_chat' }]),
    );
    const resolved = resolveEndpoint({
      provider: p,
      model: p.models[0]!,
      inboundProtocol: 'openai_responses',
      hasCredential,
    });
    expect(resolved.protocolPair).toBe('openai_responses->openai_chat');
  });

  it('无交集时 provider_endpoint_missing', () => {
    const p = provider(
      [{ protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' }],
      model([{ protocol: 'openai_chat' }]),
    );
    expect(() =>
      resolveEndpoint({
        provider: p,
        model: p.models[0]!,
        inboundProtocol: 'anthropic_messages',
        hasCredential,
      }),
    ).toThrowError(expect.objectContaining({ code: 'provider_endpoint_missing' }));
  });

  it('P0 未实现的协议对返回 gateway_protocol_unsupported', () => {
    const p = provider(
      [{ protocol: 'openai_responses', baseUrl: 'https://api.example.com/v1' }],
    );
    expect(() =>
      resolveEndpoint({
        provider: p,
        model: p.models[0]!,
        inboundProtocol: 'anthropic_messages',
        hasCredential,
      }),
    ).toThrowError(expect.objectContaining({ code: 'gateway_protocol_unsupported' }));
  });

  it('无认证端点无需凭据即可解析', () => {
    const custom = normalizeCustomProvider({
      providerId: 'local',
      name: 'Local',
      endpoints: [
        { protocol: 'openai_chat', baseUrl: 'http://localhost:11434/v1', authStyle: 'none' },
      ],
      models: [model([])],
    });
    const p: CatalogProvider = { ...custom, kind: 'custom' };
    const resolved = resolveEndpoint({
      provider: p,
      model: p.models[0]!,
      inboundProtocol: 'openai_chat',
      hasCredential: () => false,
    });
    expect(resolved).toMatchObject({ mode: 'passthrough', authStyle: 'none', keyRef: null });
  });

  it('同协议凭据缺失 fail-closed', () => {
    const p = provider(
      [{ protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' }],
    );
    expect(() =>
      resolveEndpoint({
        provider: p,
        model: p.models[0]!,
        inboundProtocol: 'anthropic_messages',
        hasCredential: () => false,
      }),
    ).toThrowError(expect.objectContaining({ code: 'credential_missing' }));
  });
});

describe('[custom-providers/base-url-join] base URL 拼接', () => {
  it('OpenAI Chat 追加 /chat/completions', () => {
    const p = provider([{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1/' }]);
    const resolved = resolveEndpoint({
      provider: p,
      model: p.models[0]!,
      inboundProtocol: 'anthropic_messages',
      hasCredential,
    });
    expect(upstreamUrlFor(resolved, '/v1/messages')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
  });

  it('端点查询参数与 Gemini alt=sse 合并', () => {
    const p = provider(
      [{ protocol: 'gemini_generate_content', baseUrl: 'https://api.example.com' }],
    );
    const resolved = resolveEndpoint({
      provider: p,
      model: p.models[0]!,
      inboundProtocol: 'gemini_generate_content',
      hasCredential,
    });
    const withQuery = { ...resolved, query: { 'api-version': '2024-10-21', alt: 'json' } };
    expect(upstreamUrlFor(withQuery, '/v1beta/models/model-1:streamGenerateContent')).toBe(
      'https://api.example.com/v1beta/models/upstream-default:streamGenerateContent?alt=json&api-version=2024-10-21',
    );
  });

  it('Anthropic count_tokens 追加固定路径', () => {
    const p = provider(
      [{ protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' }],
    );
    const resolved = resolveEndpoint({
      provider: p,
      model: p.models[0]!,
      inboundProtocol: 'anthropic_messages',
      hasCredential,
    });
    expect(upstreamUrlFor(resolved, '/v1/messages/count_tokens')).toBe(
      'https://api.example.com/anthropic/v1/messages/count_tokens',
    );
  });
});
