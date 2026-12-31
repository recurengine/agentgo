import { describe, expect, it } from 'vitest';
import { BUNDLED_PRESET_CATALOG, findPreset } from './catalog.js';
import { instantiatePreset } from './instantiate.js';
import type { ProviderPreset } from './types.js';

function bundled(presetId: string): ProviderPreset {
  const preset = findPreset(BUNDLED_PRESET_CATALOG.presets, presetId);
  if (preset === null) throw new Error(`missing bundled preset ${presetId}`);
  return preset;
}

describe('[custom-providers/create-from-preset] 预设展开', () => {
  it('多地区预设按地区自动填充各协议端点与默认模型', () => {
    const instance = instantiatePreset(bundled('kimi'), 'global');
    expect(instance.presetId).toBe('kimi');
    expect(instance.regionId).toBe('global');
    expect(instance.category).toBe('cn_official');
    expect(instance.name).toBe('Kimi 月之暗面（国际）');
    expect(instance.endpoints).toHaveLength(2);
    expect(instance.endpoints).toEqual(
      expect.arrayContaining([
        { protocol: 'anthropic_messages', baseUrl: 'https://api.moonshot.ai/anthropic' },
        { protocol: 'openai_chat', baseUrl: 'https://api.moonshot.ai/v1' },
      ]),
    );
    expect(instance.models).toHaveLength(3);
    for (const model of instance.models) {
      expect(model.bindings.map((binding) => binding.protocol).sort()).toEqual([
        'anthropic_messages',
        'openai_chat',
      ]);
    }
  });

  it('单地区预设无需显式地区，默认名称为预设名', () => {
    const instance = instantiatePreset(bundled('anthropic'));
    expect(instance.regionId).toBe('global');
    expect(instance.name).toBe('Anthropic');
  });

  it('用户可覆盖显示名称', () => {
    const instance = instantiatePreset(bundled('kimi'), 'cn', { name: '  我的 Kimi  ' });
    expect(instance.name).toBe('我的 Kimi');
  });
});

describe('[custom-providers/custom-name] 模型选择与绑定补齐', () => {
  it('用户新增模型默认绑定全部端点协议', () => {
    const instance = instantiatePreset(bundled('kimi'), 'cn', {
      models: ['kimi-k2', 'my-private-model'],
    });
    expect(instance.models.map((model) => model.modelId)).toEqual([
      'kimi-k2',
      'my-private-model',
    ]);
    const custom = instance.models[1];
    expect(custom?.upstreamModelId).toBe('my-private-model');
    expect(custom?.bindings).toEqual([
      { protocol: 'anthropic_messages', upstreamModelId: 'my-private-model' },
      { protocol: 'openai_chat', upstreamModelId: 'my-private-model' },
    ]);
  });

  it('只保留所选模型与地区内可用绑定', () => {
    const preset: ProviderPreset = {
      presetId: 'mixed',
      name: 'Mixed',
      category: 'third_party',
      keywords: [],
      regions: [
        {
          regionId: 'default',
          name: '默认',
          endpoints: [
            { protocol: 'anthropic_messages', baseUrl: 'https://api.example.com' },
            { protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' },
          ],
        },
      ],
      models: [
        {
          modelId: 'anthropic-only',
          upstreamModelId: 'anthropic-only',
          capabilities: {
            toolCalling: true,
            vision: false,
            reasoning: false,
            contextWindow: 128_000,
            effortLevels: ['low', 'medium', 'high'],
          },
          bindings: [{ protocol: 'anthropic_messages' }],
        },
      ],
    };
    const instance = instantiatePreset(preset, 'default', { models: ['anthropic-only'] });
    expect(instance.models[0]?.bindings).toEqual([{ protocol: 'anthropic_messages' }]);
  });
});

describe('[custom-providers/create-from-preset] 地区校验', () => {
  it('多地区未选择地区或地区未知时拒绝展开', () => {
    expect(() => instantiatePreset(bundled('kimi'))).toThrow(/requires an explicit region/);
    expect(() => instantiatePreset(bundled('kimi'), 'mars')).toThrow(/unknown region mars/);
  });
});

describe('[custom-providers/endpoint-request-customization] 预设端点字段实例化', () => {
  it('把鉴权与请求定制字段复制到供应商端点', () => {
    const preset: ProviderPreset = {
      presetId: 'custom-endpoint',
      name: 'Custom Endpoint',
      category: 'third_party',
      keywords: [],
      regions: [
        {
          regionId: 'default',
          name: '默认',
          endpoints: [
            {
              protocol: 'openai_chat',
              baseUrl: 'https://api.example.com/v1/',
              authStyle: 'header',
              authHeader: 'api-key',
              headers: { 'X-Tenant': 'demo' },
              query: { 'api-version': '2024-10-21' },
              extraBody: { temperature: 0.2 },
              allowLoopback: true,
            },
          ],
        },
      ],
      models: [
        {
          modelId: 'demo-model',
          upstreamModelId: 'demo-model',
          capabilities: {
            toolCalling: true,
            vision: false,
            reasoning: false,
            contextWindow: 128_000,
            effortLevels: ['low', 'medium', 'high'],
          },
          bindings: [{ protocol: 'openai_chat' }],
        },
      ],
    };
    const instance = instantiatePreset(preset, 'default');
    expect(instance.endpoints).toEqual([
      {
        protocol: 'openai_chat',
        baseUrl: 'https://api.example.com/v1',
        authStyle: 'header',
        authHeader: 'api-key',
        headers: { 'X-Tenant': 'demo' },
        query: { 'api-version': '2024-10-21' },
        extraBody: { temperature: 0.2 },
        allowLoopback: true,
      },
    ]);
  });
});

describe('[custom-providers/create-from-preset] 预设默认值随实例返回', () => {
  it('返回所选模型内的预设默认模型与思考强度', () => {
    const instance = instantiatePreset(bundled('kimi'), 'global');
    expect(instance.defaultModelId).toBe('kimi-k3.1-pro');
    expect(instance.defaultEffort).toBe('medium');
  });

  it('用户移除默认模型时不返回默认值', () => {
    const instance = instantiatePreset(bundled('kimi'), 'global', {
      models: ['kimi-k3'],
    });
    expect(instance.defaultModelId).toBeUndefined();
    expect(instance.defaultEffort).toBeUndefined();
  });
});
