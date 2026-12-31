import { describe, expect, it } from 'vitest';
import type { GetProviderPresetsReply } from '@agentgo/proto/server';
import {
  PROVIDER_CATALOG_CACHE_KEY,
  fromProtoCatalog,
  loadProviderCatalog,
} from './catalog.js';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

function reply(overrides: { protocol?: string; version?: string } = {}): GetProviderPresetsReply {
  return {
    version: overrides.version ?? 'catalog-v1',
    presets: [
      {
        presetId: 'demo',
        name: 'Demo',
        category: 'official',
        familyId: '',
        familyName: '',
        variantLabel: '',
        websiteUrl: 'https://example.com',
        apiKeyUrl: '',
        keywords: ['demo'],
        regions: [
          {
            regionId: 'global',
            name: '默认',
            endpoints: [
              {
                protocol: overrides.protocol ?? 'anthropic_messages',
                baseUrl: 'https://api.example.com',
                authStyle: '',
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
              contextWindow: 128000n,
              effortLevels: ['low', 'medium', 'high'],
            },
            bindings: [
              { protocol: overrides.protocol ?? 'anthropic_messages', upstreamModelId: 'demo-model' },
            ],
          },
        ],
      },
    ],
  } as unknown as GetProviderPresetsReply;
}

describe('[provider-catalogs/presets-served-by-server] 桌面目录转换', () => {
  it('转换服务端目录并写入缓存', async () => {
    const storage = new MemoryStorage();
    const loaded = await loadProviderCatalog({
      fetchCatalog: async () => reply(),
      storage,
      serverUrl: 'http://127.0.0.1:8080',
    });
    expect(loaded.source).toBe('server');
    expect(loaded.version).toBe('catalog-v1');
    expect(loaded.catalog.presets[0]?.presetId).toBe('demo');
    expect(storage.getItem(PROVIDER_CATALOG_CACHE_KEY)).toContain('catalog-v1');
  });

  it('未知协议视为无效目录', () => {
    expect(fromProtoCatalog(reply({ protocol: 'unknown_protocol' }))).toBeNull();
  });

  it('[provider-catalogs/usage-recipes-served] 忽略目录规则字段，仍可添加供应商', () => {
    const withRecipes = reply() as unknown as Record<string, unknown>;
    withRecipes.usageRecipes = [
      {
        recipeId: 'deepseek-balance',
        schemaVersion: 1,
        label: 'DeepSeek 余额',
        definitionJson: '{"recipeId":"deepseek-balance","schemaVersion":1}',
      },
    ];
    const catalog = fromProtoCatalog(withRecipes as never);
    expect(catalog?.presets[0]?.presetId).toBe('demo');
  });

  it('解析预设族与版本标签，空值省略', () => {
    const base = reply();
    const preset = base.presets[0] as unknown as Record<string, unknown>;
    preset.familyId = 'demo';
    preset.familyName = 'Demo 厂商';
    preset.variantLabel = 'Coding Plan';
    const catalog = fromProtoCatalog(base);
    expect(catalog?.presets[0]).toMatchObject({
      familyId: 'demo',
      familyName: 'Demo 厂商',
      variantLabel: 'Coding Plan',
    });
    const empty = fromProtoCatalog(reply());
    expect(empty?.presets[0]?.familyId).toBeUndefined();
    expect(empty?.presets[0]?.variantLabel).toBeUndefined();
  });
});

describe('[provider-catalogs/bundled-fallback] 目录兜底', () => {
  it('服务端失败时先使用缓存', async () => {
    const storage = new MemoryStorage();
    await loadProviderCatalog({
      fetchCatalog: async () => reply(),
      storage,
      serverUrl: 'http://127.0.0.1:8080',
    });
    const loaded = await loadProviderCatalog({
      fetchCatalog: async () => {
        throw new Error('offline');
      },
      storage,
      serverUrl: 'http://127.0.0.1:8080',
    });
    expect(loaded.source).toBe('cache');
    expect(loaded.catalog.presets[0]?.presetId).toBe('demo');
  });

  it('服务端失败且无缓存时使用内置目录', async () => {
    const loaded = await loadProviderCatalog({
      fetchCatalog: async () => {
        throw new Error('offline');
      },
      storage: new MemoryStorage(),
      serverUrl: 'http://127.0.0.1:8080',
    });
    expect(loaded.source).toBe('bundled');
    expect(loaded.catalog.presets.length).toBeGreaterThanOrEqual(30);
  });

  it('缓存属于其他服务端地址时不复用', async () => {
    const storage = new MemoryStorage();
    await loadProviderCatalog({
      fetchCatalog: async () => reply(),
      storage,
      serverUrl: 'http://server-a:8080',
    });
    const loaded = await loadProviderCatalog({
      fetchCatalog: async () => {
        throw new Error('offline');
      },
      storage,
      serverUrl: 'http://server-b:8080',
    });
    expect(loaded.source).toBe('bundled');
  });
});

describe('[provider-catalogs/preset-endpoint-customization] 预设端点请求定制字段解析', () => {
  it('解析 header 认证、headers、query、extraBody 与 allowLoopback', () => {
    const base = reply();
    const preset = base.presets[0] as unknown as {
      regions: Array<{ endpoints: Array<Record<string, unknown>> }>;
    };
    Object.assign(preset.regions[0]!.endpoints[0]!, {
      authStyle: 'header',
      authHeader: 'api-key',
      headers: { 'X-Tenant': 'demo' },
      query: { 'api-version': '2024-10-21' },
      extraBodyJson: '{"temperature":0.2}',
      allowLoopback: true,
    });
    const catalog = fromProtoCatalog(base);
    expect(catalog?.presets[0]?.regions[0]?.endpoints[0]).toEqual({
      protocol: 'anthropic_messages',
      baseUrl: 'https://api.example.com',
      authStyle: 'header',
      authHeader: 'api-key',
      headers: { 'X-Tenant': 'demo' },
      query: { 'api-version': '2024-10-21' },
      extraBody: { temperature: 0.2 },
      allowLoopback: true,
    });
  });

  it('非法 extraBodyJson 使目录无效', () => {
    const base = reply();
    const preset = base.presets[0] as unknown as {
      regions: Array<{ endpoints: Array<Record<string, unknown>> }>;
    };
    preset.regions[0]!.endpoints[0]!.extraBodyJson = 'not-json';
    expect(fromProtoCatalog(base)).toBeNull();
  });
});

describe('[provider-catalogs/preset-batch-two-local] 桌面端解析本地运行时预设', () => {
  it('接受 local 类别与无鉴权回环端点', () => {
    const base = reply();
    const preset = base.presets[0] as unknown as Record<string, unknown>;
    preset.category = 'local';
    const regions = preset.regions as Array<{ endpoints: Array<Record<string, unknown>> }>;
    Object.assign(regions[0]!.endpoints[0]!, {
      baseUrl: 'http://localhost:11434',
      authStyle: 'none',
      allowLoopback: true,
    });
    const catalog = fromProtoCatalog(base);
    expect(catalog?.presets[0]?.category).toBe('local');
    expect(catalog?.presets[0]?.regions[0]?.endpoints[0]).toMatchObject({
      baseUrl: 'http://localhost:11434',
      authStyle: 'none',
      allowLoopback: true,
    });
  });
});
