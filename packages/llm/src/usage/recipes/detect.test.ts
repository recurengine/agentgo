import { describe, expect, it } from 'vitest';
import { BUNDLED_PRESET_CATALOG } from '../../presets/catalog.js';
import { detectUsageAdapter } from '../detect.js';
import { detectUsageRecipe, recipeAdapterOptions } from './detect.js';
import type { UsageRecipe } from './types.js';
import { validateUsageRecipe } from './validate.js';

const recipes = BUNDLED_PRESET_CATALOG.usageRecipes ?? [];

function synthetic(recipeId: string, match: UsageRecipe['match']): UsageRecipe {
  return {
    recipeId,
    schemaVersion: 1,
    label: recipeId,
    match,
    request: { method: 'GET', path: '/balance', auth: 'bearer' },
    extract: {
      amounts: [
        {
          id: { const: 'balance' },
          label: { const: '余额' },
          unit: { const: 'USD' },
          total: { path: 'balance' },
        },
      ],
    },
  };
}

describe('[provider-usage/recipe-detect] 用量规则识别', () => {
  it('预设/套餐规则优先于 host/path 规则', () => {
    const presetRecipe = synthetic('preset-rule', [
      { presetIds: ['acme'], hostPatterns: ['api.acme.test'] },
    ]);
    const hostRecipe = synthetic('host-rule', [{ hostPatterns: ['api.acme.test'] }]);
    const list = [hostRecipe, presetRecipe];
    for (const item of list) expect(validateUsageRecipe(item)).toEqual([]);
    expect(
      detectUsageRecipe(list, { presetId: 'acme', baseUrl: 'https://api.acme.test/v1' })
        ?.recipeId,
    ).toBe('preset-rule');
    expect(
      detectUsageRecipe(list, { baseUrl: 'https://api.acme.test/v1' })?.recipeId,
    ).toBe('host-rule');
    expect(
      detectUsageRecipe(list, { presetId: 'acme', baseUrl: 'https://other.test/v1' }),
    ).toBeNull();
  });

  it('按内置目录识别预设与 host/path', () => {
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
      })?.recipeId,
    ).toBe('deepseek-balance');
    expect(
      detectUsageRecipe(recipes, { baseUrl: 'https://api.deepseek.com/v1' })?.recipeId,
    ).toBe('deepseek-balance');
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'kimi-coding',
        baseUrl: 'https://api.kimi.ai/coding',
      })?.recipeId,
    ).toBe('kimi-coding');
    expect(
      detectUsageRecipe(recipes, {
        baseUrl: 'https://api.kimi.com/coding/v1',
      })?.recipeId,
    ).toBe('kimi-coding');
    expect(
      detectUsageRecipe(recipes, { baseUrl: 'https://api.kimi.com/v1' }),
    ).toBeNull();
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'siliconflow',
        baseUrl: 'https://api.siliconflow.com/v1',
      })?.recipeId,
    ).toBe('siliconflow-global-balance');
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'deepseek',
        baseUrl: 'https://mirror.example.com',
      }),
    ).toBeNull();
    expect(
      recipeAdapterOptions(recipes).some(
        (item) => item.id === 'deepseek-balance' && item.label === 'DeepSeek 余额',
      ),
    ).toBe(true);
  });
});

describe('[provider-usage/recipe-complex-native] 复杂适配器保留原生', () => {
  it('智谱、MiniMax、OpenCode、火山等仍由原生适配器识别', () => {
    const cases: Array<[string, string]> = [
      ['https://open.bigmodel.cn/api/paas/v4', 'zhipu-plan'],
      ['https://api.minimax.cn/v1', 'minimax-cn-plan'],
      ['https://api.minimax.io/v1', 'minimax-global-plan'],
      ['https://zenmux.ai/api/v1', 'zenmux-plan'],
      ['https://opencode.ai/inference/go/openai/v1', 'opencode-go'],
      ['https://api.commandcode.ai/provider/v1', 'command-code-plan'],
      ['https://ark.cn-beijing.volces.com/api/coding', 'volcengine-plan'],
      ['https://api.stepfun.ai/v1', 'stepfun-balance'],
    ];
    for (const [baseUrl, nativeId] of cases) {
      expect(detectUsageRecipe(recipes, { baseUrl }), baseUrl).toBeNull();
      expect(detectUsageAdapter({ baseUrl })?.adapterId, baseUrl).toBe(nativeId);
    }
  });
});

describe('[provider-usage/mimo-recipe-detection] MiMo 按量与 Token Plan 规则识别', () => {
  it('按预设优先与主机回退识别 MiMo 余额与 Token Plan', () => {
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'mimo',
        baseUrl: 'https://api.xiaomimimo.com/v1',
      })?.recipeId,
    ).toBe('mimo-balance');
    expect(
      detectUsageRecipe(recipes, { baseUrl: 'https://api.xiaomimimo.com/v1' })?.recipeId,
    ).toBe('mimo-balance');
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'mimo-token-plan',
        baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
      })?.recipeId,
    ).toBe('mimo-token-plan');
    for (const cluster of ['cn', 'sgp', 'ams']) {
      expect(
        detectUsageRecipe(recipes, {
          baseUrl: `https://token-plan-${cluster}.xiaomimimo.com/v1`,
        })?.recipeId,
        cluster,
      ).toBe('mimo-token-plan');
    }
  });
});

describe('[provider-usage/ollama-cloud-recipe-detection] Ollama Cloud 预设与主机规则识别', () => {
  it('按预设优先与主机回退识别 Ollama Cloud 规则', () => {
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'ollama-cloud',
        baseUrl: 'https://ollama.com',
      })?.recipeId,
    ).toBe('ollama-cloud');
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'ollama-cloud',
        baseUrl: 'https://ollama.com/v1',
      })?.recipeId,
    ).toBe('ollama-cloud');
    expect(
      detectUsageRecipe(recipes, { baseUrl: 'https://ollama.com/v1' })?.recipeId,
    ).toBe('ollama-cloud');
    expect(
      detectUsageRecipe(recipes, {
        presetId: 'ollama',
        baseUrl: 'http://localhost:11434',
      }),
    ).toBeNull();
  });
});
