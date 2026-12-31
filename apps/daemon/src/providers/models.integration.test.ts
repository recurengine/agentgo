import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import { BUNDLED_PRESET_CATALOG, findPreset } from '@agentgo/llm/presets';
import type { AgentModelCatalog } from '@agentgo/provider';
import { openDatabaseAt } from '../store/index.js';
import type { AgentModelProbe } from '../agents/models.js';
import { ProviderService, type AgentRouteContext } from './service.js';

const route: AgentRouteContext = { gatewayRouting: true, nativeAuth: 'unknown' };
const databases: ReturnType<typeof openDatabaseAt>[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function service(catalog: AgentModelCatalog): ProviderService {
  const db = openDatabaseAt(':memory:');
  databases.push(db);
  const modelProbe: AgentModelProbe = {
    modelsFor: async () => catalog,
    invalidate: () => undefined,
  };
  return new ProviderService(db, new MemoryVault(), () => 1, modelProbe);
}

const discovered: AgentModelCatalog = {
  models: [
    { modelId: 'gpt-a', contextWindow: 500_000, effortLevels: ['low', 'medium', 'high'] },
    { modelId: 'gpt-b', contextWindow: 272_000, effortLevels: ['low', 'medium', 'high'] },
  ],
  state: 'ready',
  defaultModelId: 'gpt-a',
};

describe('[provider-catalogs/official-catalog-from-cli] 官方目录覆盖', () => {
  it('ListModels 返回 CLI 发现的模型且不包含 default', async () => {
    const models = await service(discovered).listModels('codex', route);
    const openai = models.filter((item) => item.modelRef.providerId === 'openai');
    expect(openai.map((item) => item.modelRef.modelId)).toEqual(['gpt-a', 'gpt-b']);
    expect(openai.some((item) => item.modelRef.modelId === 'default')).toBe(false);
    expect(openai.every((item) => item.availability.state === 'available')).toBe(true);
  });

  it('未指定模型时解析为 CLI 的具体默认模型', async () => {
    const resolved = await service(discovered).resolveImplicitDefault('codex', route);
    expect(resolved.modelRef).toEqual({ providerId: 'openai', modelId: 'gpt-a' });
  });

  it('探测失败时回退静态快照且仍不展示 default', async () => {
    const models = await service({ models: [], state: 'error' }).listModels('codex', route);
    const ids = models
      .filter((item) => item.modelRef.providerId === 'openai')
      .map((item) => item.modelRef.modelId);
    expect(ids).toContain('gpt-6.2-sol');
    expect(ids).not.toContain('default');
  });

  it('隐藏的 default 仍可解析供旧会话使用', async () => {
    const providerService = service(discovered);
    const { availability } = await providerService.availabilityFor(
      'codex',
      { providerId: 'openai', modelId: 'default' },
      route,
    );
    expect(availability.state).toBe('available');
    expect(availability.route).toBe('native');
  });

  it('ACP 不可切换时仅当前模型可用并提示 agent_no_model_switch', async () => {
    const providerService = service({
      models: [{ modelId: 'model-a' }, { modelId: 'model-b' }],
      state: 'ready',
      defaultModelId: 'model-a',
      switchSupported: false,
    });
    const models = await providerService.listModels('gemini', route);
    const gemini = models.filter((item) => item.modelRef.providerId === 'gemini');
    expect(gemini.map((item) => item.modelRef.modelId)).toEqual(['model-a', 'model-b']);
    expect(gemini[0]?.availability.state).toBe('available');
    expect(gemini[1]?.availability.state).toBe('unavailable');
    expect(gemini[1]?.availability.reasons).toContain('agent_no_model_switch');
  });

  it('opencode 不继承 Codex 的 openai 目录，保留静态 default', async () => {
    const providerService = service(discovered);
    await providerService.listModels('codex', route);
    const models = await providerService.listModels('opencode', route);
    const openai = models.filter((item) => item.modelRef.providerId === 'openai');
    expect(openai.some((item) => item.modelRef.modelId === 'default')).toBe(true);
    expect(openai.some((item) => item.modelRef.modelId === 'gpt-a')).toBe(false);
    expect(
      openai.find((item) => item.modelRef.modelId === 'default')?.availability.state,
    ).toBe('available');
  });

  it('ACP 可切换时全部广告模型可用', async () => {
    const providerService = service({
      models: [{ modelId: 'model-a' }, { modelId: 'model-b' }],
      state: 'ready',
      defaultModelId: 'model-a',
      switchSupported: true,
    });
    const models = await providerService.listModels('gemini', route);
    const gemini = models.filter((item) => item.modelRef.providerId === 'gemini');
    expect(gemini.every((item) => item.availability.state === 'available')).toBe(true);
  });
});

describe('[provider-catalogs/provider-defaults] 供应商预设默认值', () => {
  it('模型支持时返回预设默认强度，不支持时省略', async () => {
    const providerService = service(discovered);
    const provider = await providerService.upsert({
      name: 'DeepSeek',
      apiKey: 'sk-test',
      presetId: 'deepseek',
      defaultModelId: 'deepseek-flash',
      defaultEffort: 'medium',
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.deepseek.com' }],
      models: [
        { modelId: 'deepseek-v4-pro' },
        {
          modelId: 'deepseek-flash',
          capabilities: { effortLevels: ['low'] },
        },
      ],
    });
    const defaults = await providerService.providerDefaults('codex');
    expect(defaults).toContainEqual({
      providerId: provider.providerId,
      modelId: 'deepseek-flash',
    });

    await providerService.upsert({
      providerId: provider.providerId,
      name: 'DeepSeek',
      presetId: 'deepseek',
      defaultModelId: 'deepseek-flash',
      defaultEffort: 'medium',
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.deepseek.com' }],
      models: [{ modelId: 'deepseek-flash' }],
    });
    const supported = await providerService.providerDefaults('codex');
    expect(supported).toContainEqual({
      providerId: provider.providerId,
      modelId: 'deepseek-flash',
      effort: 'medium',
    });
  });

  it('默认模型被移除后不返回该供应商默认值', async () => {
    const providerService = service(discovered);
    const provider = await providerService.upsert({
      name: 'DeepSeek',
      apiKey: 'sk-test',
      presetId: 'deepseek',
      defaultModelId: 'deepseek-v4-pro',
      defaultEffort: 'medium',
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.deepseek.com' }],
      models: [{ modelId: 'deepseek-v4-pro' }],
    });
    await providerService.upsert({
      providerId: provider.providerId,
      name: 'DeepSeek',
      presetId: 'deepseek',
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.deepseek.com' }],
      models: [{ modelId: 'deepseek-flash' }],
    });
    const defaults = await providerService.providerDefaults('codex');
    expect(defaults.some((item) => item.providerId === provider.providerId)).toBe(false);
  });
});

describe('[provider-catalogs/preset-default-persisted] 默认值随供应商记录持久化', () => {
  it('服务端独有预设的默认值无需内置目录即可返回', async () => {
    const providerService = service(discovered);
    const provider = await providerService.upsert({
      name: 'Server Only Plan',
      apiKey: 'sk-test',
      presetId: 'server-only-plan',
      defaultModelId: 'server-model-b',
      defaultEffort: 'high',
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.example.com/v1' }],
      models: [{ modelId: 'server-model-a' }, { modelId: 'server-model-b' }],
    });
    expect(findPreset(BUNDLED_PRESET_CATALOG.presets, 'server-only-plan')).toBeNull();
    const defaults = await providerService.providerDefaults('codex');
    expect(defaults).toContainEqual({
      providerId: provider.providerId,
      modelId: 'server-model-b',
      effort: 'high',
    });
  });
});

describe('[provider-catalogs/preset-default-not-retroactive] 服务端预设变化不影响已添加供应商', () => {
  it('修改内置预设默认值或更新供应商时未提交默认值都沿用已保存默认值', async () => {
    const providerService = service(discovered);
    const provider = await providerService.upsert({
      name: 'Kimi CN',
      apiKey: 'sk-kimi',
      presetId: 'kimi',
      defaultModelId: 'kimi-k3',
      defaultEffort: 'high',
      endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.moonshot.cn/v1' }],
      models: [{ modelId: 'kimi-k3' }, { modelId: 'kimi-k3.1-pro' }],
    });

    const kimi = findPreset(BUNDLED_PRESET_CATALOG.presets, 'kimi');
    expect(kimi).not.toBeNull();
    if (kimi === null) return;
    const originalModel = kimi.defaultModelId;
    const originalEffort = kimi.defaultEffort;
    try {
      kimi.defaultModelId = 'kimi-k3.1-pro';
      kimi.defaultEffort = 'low';
      await providerService.upsert({
        providerId: provider.providerId,
        name: 'Kimi CN renamed',
        presetId: 'kimi',
        endpoints: [{ protocol: 'openai_chat', baseUrl: 'https://api.moonshot.cn/v1' }],
        models: [{ modelId: 'kimi-k3' }, { modelId: 'kimi-k3.1-pro' }],
      });
      const defaults = await providerService.providerDefaults('codex');
      expect(defaults).toContainEqual({
        providerId: provider.providerId,
        modelId: 'kimi-k3',
        effort: 'high',
      });
    } finally {
      if (originalModel === undefined) delete kimi.defaultModelId;
      else kimi.defaultModelId = originalModel;
      if (originalEffort === undefined) delete kimi.defaultEffort;
      else kimi.defaultEffort = originalEffort;
    }
  });
});
