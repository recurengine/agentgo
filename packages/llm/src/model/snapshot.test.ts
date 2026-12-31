import { describe, expect, it } from 'vitest';
import { agentProfile, normalizeCustomProvider } from './catalog.js';
import { ModelUnavailableError, resolveTurnSnapshot } from './snapshot.js';
import type { CatalogProvider, CustomProvider, DesiredModel, ProviderModel } from './types.js';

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
    bindings: [{ protocol: 'anthropic_messages', upstreamModelId: 'upstream-anthropic' }],
    ...overrides,
  };
}

function provider(overrides: Partial<CustomProvider> = {}): CatalogProvider {
  const custom = normalizeCustomProvider({
    providerId: 'custom-1',
    name: 'Custom',
    keyRef: 'key-1',
    endpoints: [{ protocol: 'anthropic_messages', baseUrl: 'https://api.example.com/anthropic' }],
    models: [model()],
    ...overrides,
  });
  return { ...custom, kind: 'custom' };
}

const desired: DesiredModel = {
  modelRef: { providerId: 'custom-1', modelId: 'model-1' },
  effort: 'high',
  source: 'user',
  updatedAt: 1,
};

describe('[model-switching/turn-snapshot] TurnSnapshot 冻结', () => {
  it('快照包含 gateway 解析出的协议与上游模型 ID', () => {
    const resolved = resolveTurnSnapshot({
      turnId: 'turn-1',
      desired,
      catalog: [provider()],
      agent: agentProfile('claude', 'anthropic_messages'),
      hasCredential: () => true,
    });
    expect(resolved.snapshot).toMatchObject({
      turnId: 'turn-1',
      modelRef: desired.modelRef,
      effort: 'high',
      route: 'gateway',
      resolvedProtocol: 'anthropic_messages',
      resolvedUpstreamModelId: 'upstream-anthropic',
    });
    expect(resolved.adjustedEffort).toBe(false);
  });

  it('本轮 override 优先于 desired', () => {
    const catalog = [
      provider({
        models: [
          model({ modelId: 'model-1' }),
          model({ modelId: 'model-2', upstreamModelId: 'upstream-2' }),
        ],
      }),
    ];
    const resolved = resolveTurnSnapshot({
      turnId: 'turn-2',
      desired,
      override: { modelRef: { providerId: 'custom-1', modelId: 'model-2' } },
      catalog,
      agent: agentProfile('claude', 'anthropic_messages'),
      hasCredential: () => true,
    });
    expect(resolved.snapshot.modelRef.modelId).toBe('model-2');
  });
});

describe('[model-switching/effort-nearest-lower] effort 就近向下', () => {
  it('high 不被支持时选择 medium 并标记调整', () => {
    const catalog = [
      provider({
        models: [
          model({
            capabilities: { ...capabilities, effortLevels: ['low', 'medium'] },
          }),
        ],
      }),
    ];
    const resolved = resolveTurnSnapshot({
      turnId: 'turn-3',
      desired,
      catalog,
      agent: agentProfile('claude', 'anthropic_messages'),
      hasCredential: () => true,
    });
    expect(resolved.snapshot.effort).toBe('medium');
    expect(resolved.adjustedEffort).toBe(true);
  });

  it('ultra 在仅支持低/中/高时就近降级为 high，支持时保留 ultra', () => {
    const baseCatalog = [provider()];
    const clamped = resolveTurnSnapshot({
      turnId: 'turn-ultra-1',
      desired: { ...desired, effort: 'ultra' },
      catalog: baseCatalog,
      agent: agentProfile('claude', 'anthropic_messages'),
      hasCredential: () => true,
    });
    expect(clamped.snapshot.effort).toBe('high');
    expect(clamped.adjustedEffort).toBe(true);

    const ultraCatalog = [
      provider({
        models: [
          model({
            capabilities: {
              ...capabilities,
              effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
            },
          }),
        ],
      }),
    ];
    const kept = resolveTurnSnapshot({
      turnId: 'turn-ultra-2',
      desired: { ...desired, effort: 'ultra' },
      catalog: ultraCatalog,
      agent: agentProfile('claude', 'anthropic_messages'),
      hasCredential: () => true,
    });
    expect(kept.snapshot.effort).toBe('ultra');
    expect(kept.adjustedEffort).toBe(false);
  });

  it('本轮 override effort 也受模型能力约束', () => {
    const catalog = [
      provider({
        models: [
          model({ capabilities: { ...capabilities, effortLevels: ['low'] } }),
        ],
      }),
    ];
    const resolved = resolveTurnSnapshot({
      turnId: 'turn-4',
      desired: { ...desired, effort: 'low' },
      override: { effort: 'high' },
      catalog,
      agent: agentProfile('claude', 'anthropic_messages'),
      hasCredential: () => true,
    });
    expect(resolved.snapshot.effort).toBe('low');
    expect(resolved.adjustedEffort).toBe(true);
  });
});

describe('[model-switching/no-silent-fallback] 不可用不静默切换', () => {
  it('模型不可用时抛错而不是换模型', () => {
    const catalog = [provider()];
    expect(() =>
      resolveTurnSnapshot({
        turnId: 'turn-5',
        desired,
        catalog,
        agent: agentProfile('claude', 'anthropic_messages'),
        hasCredential: () => false,
      }),
    ).toThrow(ModelUnavailableError);
  });

  it('未知模型返回 model_retired', () => {
    try {
      resolveTurnSnapshot({
        turnId: 'turn-6',
        desired: { ...desired, modelRef: { providerId: 'missing', modelId: 'x' } },
        catalog: [provider()],
        agent: agentProfile('claude', 'anthropic_messages'),
        hasCredential: () => true,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(ModelUnavailableError);
      expect((error as ModelUnavailableError).availability.reasons).toContain('model_retired');
    }
  });
});
