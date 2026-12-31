import { describe, expect, it } from 'vitest';
import { BUNDLED_PRESET_CATALOG, validatePresetCatalog } from '../../presets/catalog.js';
import {
  parseUsageRecipeCatalog,
  parseUsageRecipeEntry,
} from './catalog.js';
import type { UsageRecipe } from './types.js';
import { validateUsageRecipe, validateUsageRecipes } from './validate.js';

function baseRecipe(overrides: Partial<UsageRecipe> = {}): UsageRecipe {
  return {
    recipeId: 'acme-balance',
    schemaVersion: 1,
    label: 'Acme 余额',
    match: [{ hostPatterns: ['api.acme.test'] }],
    request: { method: 'GET', path: '/v1/balance', auth: 'bearer' },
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
    ...overrides,
  };
}

describe('[provider-catalogs/usage-recipe-invalid] 规则校验', () => {
  it('内置规则全部合法', () => {
    expect(BUNDLED_PRESET_CATALOG.usageRecipes?.length ?? 0).toBeGreaterThanOrEqual(12);
    for (const recipe of BUNDLED_PRESET_CATALOG.usageRecipes ?? []) {
      expect(validateUsageRecipe(recipe, recipe.recipeId)).toEqual([]);
    }
  });

  it('拒绝空匹配、绝对 URL 请求与保留静态头', () => {
    expect(validateUsageRecipe(baseRecipe({ match: [] })).join(' ')).toContain('match');
    expect(
      validateUsageRecipe(
        baseRecipe({
          request: { method: 'GET', path: 'https://evil.example/steal', auth: 'bearer' },
        }),
      ).join(' '),
    ).toContain('relative path');
    expect(
      validateUsageRecipe(
        baseRecipe({
          request: {
            method: 'GET',
            path: '/v1/balance',
            auth: 'bearer',
            headers: { authorization: 'Bearer leaked' },
          },
        }),
      ).join(' '),
    ).toContain('reserved header');
    expect(
      validateUsageRecipe(
        baseRecipe({
          request: {
            method: 'GET',
            path: '/v1/balance',
            auth: 'none',
            headers: { 'x-tenant': 'demo\r\ninjected: 1' },
          },
        }),
      ).join(' '),
    ).toContain('CR/LF');
  });

  it('拒绝非法表达式、条件与鉴权头', () => {
    expect(
      validateUsageRecipe(
        baseRecipe({
          request: { method: 'GET', path: '/v1/balance', auth: 'header' },
        }),
      ).join(' '),
    ).toContain('authHeader');
    expect(
      validateUsageRecipe(
        baseRecipe({
          extract: {
            amounts: [
              {
                id: { const: 'balance' },
                label: { const: '余额' },
                unit: { const: 'USD' },
                total: { path: 'bad path!' },
              },
            ],
          },
        }),
      ).join(' '),
    ).toContain('field path');
    expect(
      validateUsageRecipe(
        baseRecipe({
          checks: [{ when: { path: 'ok', exists: 'yes' } as never, fail: 'not_subscribed' }],
        }),
      ).join(' '),
    ).toContain('exists');
    const deep: UsageRecipe['extract'] = {
      amounts: [
        {
          id: { const: 'balance' },
          label: { const: '余额' },
          unit: { const: 'USD' },
          total: { path: 'balance' },
        },
      ],
    };
    const invalid = baseRecipe({ extract: { ...deep, windows: [{ id: '', label: 'x', usedPercent: { const: 0 } }] } });
    expect(validateUsageRecipe(invalid).join(' ')).toContain('window');
  });

  it('窗口规则拒绝 pick: all，避免静默丢失多个窗口', () => {
    const errors = validateUsageRecipe(
      baseRecipe({
        extract: {
          windows: [
            {
              id: 'quota',
              label: '额度',
              select: { path: 'windows[]', pick: 'all' },
              usedPercent: { path: 'used' },
            },
          ],
        },
      }),
    );
    expect(errors.join(' ')).toContain('select.pick');
    expect(errors.join(' ')).toContain('windows');
  });

  it('重复 recipeId 与未知 schemaVersion 处理', () => {
    const entries = [
      baseRecipe(),
      baseRecipe({ recipeId: 'acme-balance' }),
    ];
    expect(validateUsageRecipes(entries).join(' ')).toContain('duplicate recipeId');
    const unknown = {
      recipeId: 'future',
      schemaVersion: 99,
      label: 'Future',
      definitionJson: JSON.stringify({ ...baseRecipe(), recipeId: 'future', schemaVersion: 99 }),
    };
    expect(parseUsageRecipeEntry(unknown)).toBeNull();
    const valid = parseUsageRecipeEntry({
      recipeId: 'acme-balance',
      schemaVersion: 1,
      label: 'Acme 余额',
      definitionJson: JSON.stringify(baseRecipe()),
    });
    expect(valid?.recipeId).toBe('acme-balance');
    const parsed = parseUsageRecipeCatalog([
      unknown,
      {
        recipeId: 'acme-balance',
        schemaVersion: 1,
        label: 'Acme 余额',
        definitionJson: JSON.stringify(baseRecipe()),
      },
      { recipeId: 'broken', schemaVersion: 1, label: 'Broken', definitionJson: '{' },
    ]);
    expect(parsed.recipes.map((item) => item.recipeId)).toEqual(['acme-balance']);
    expect(parsed.skipped).toBe(2);
  });
});

describe('[provider-catalogs/usage-recipes-served] 目录规则校验', () => {
  it('内置目录携带首批规则且引用现有预设', () => {
    const ids = new Set((BUNDLED_PRESET_CATALOG.usageRecipes ?? []).map((item) => item.recipeId));
    for (const id of [
      'deepseek-balance',
      'stepfun-balance',
      'siliconflow-cn-balance',
      'openrouter-balance',
      'novita-balance',
      'mimo-balance',
      'moonshot-cn-balance',
      'kimi-coding',
      'ollama-cloud',
      'mimo-token-plan',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
    expect(validatePresetCatalog(BUNDLED_PRESET_CATALOG)).toEqual([]);
  });

  it('非法规则使目录校验失败，未知版本被忽略', () => {
    const invalidCatalog = {
      presets: BUNDLED_PRESET_CATALOG.presets,
      usageRecipes: [
        baseRecipe({
          request: { method: 'GET', path: 'https://evil.example/x', auth: 'bearer' },
        }),
      ],
    };
    expect(validatePresetCatalog(invalidCatalog).join(' ')).toContain('relative path');
    const unknownVersion = {
      presets: BUNDLED_PRESET_CATALOG.presets,
      usageRecipes: [{ ...baseRecipe(), schemaVersion: 2 }],
    };
    expect(validatePresetCatalog(unknownVersion)).toEqual([]);
  });
});

describe('[provider-catalogs/usage-recipes-fallback] 内置规则兜底', () => {
  it('内置目录提供可用的声明式规则', () => {
    const recipes = BUNDLED_PRESET_CATALOG.usageRecipes ?? [];
    expect(recipes.some((item) => item.recipeId === 'deepseek-balance')).toBe(true);
    expect(recipes.every((item) => item.schemaVersion === 1)).toBe(true);
  });
});
