import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLED_PRESET_CATALOG } from '@agentgo/llm/presets';
import { openDatabaseAt, SettingsRepository } from '../../store/index.js';
import { ProviderUsageRecipeCatalog } from './recipe-catalog.js';
import type { UsageRecipe } from '@agentgo/llm/usage';

const databases: ReturnType<typeof openDatabaseAt>[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function bundledRecipe(id: string): UsageRecipe {
  const found = (BUNDLED_PRESET_CATALOG.usageRecipes ?? []).find((item) => item.recipeId === id);
  if (found === undefined) throw new Error(`missing bundled recipe ${id}`);
  return found;
}

function entry(recipe: UsageRecipe): {
  recipeId: string;
  schemaVersion: number;
  label: string;
  definitionJson: string;
} {
  return {
    recipeId: recipe.recipeId,
    schemaVersion: recipe.schemaVersion,
    label: recipe.label,
    definitionJson: JSON.stringify(recipe),
  };
}

function setup(load?: () => Promise<{ version: string; entries: readonly unknown[] }>) {
  const db = openDatabaseAt(':memory:');
  databases.push(db);
  const settings = new SettingsRepository(db);
  let current = 1_000_000;
  const catalog = new ProviderUsageRecipeCatalog({
    settings,
    now: () => current,
    ttl: 60_000,
    ...(load === undefined ? {} : { load }),
  });
  return {
    db,
    settings,
    catalog,
    advance(ms: number) {
      current += ms;
    },
    make(loadImpl?: typeof load) {
      return new ProviderUsageRecipeCatalog({
        settings,
        now: () => current,
        ttl: 60_000,
        ...(loadImpl === undefined ? {} : { load: loadImpl }),
      });
    },
  };
}

describe('[provider-usage/recipe-catalog-fallback] 规则目录缓存与兜底', () => {
  it('拉取成功按 TTL 缓存并持久化版本', async () => {
    const recipe = bundledRecipe('deepseek-balance');
    let calls = 0;
    const ctx = setup(async () => {
      calls += 1;
      return { version: 'v1', entries: [entry(recipe)] };
    });
    const first = await ctx.catalog.get();
    expect(first.version).toBe('v1');
    expect(first.recipes.map((item) => item.recipeId)).toEqual(['deepseek-balance']);
    expect(calls).toBe(1);
    await ctx.catalog.get();
    expect(calls).toBe(1);

    ctx.advance(60_001);
    const second = await ctx.catalog.get();
    expect(second.version).toBe('v1');
    expect(calls).toBe(2);
  });

  it('服务端失败回退上次缓存，重启后回退持久化缓存', async () => {
    const recipe = bundledRecipe('deepseek-balance');
    const ctx = setup(async () => ({ version: 'v2', entries: [entry(recipe)] }));
    await ctx.catalog.get();
    ctx.advance(60_001);

    const failing = ctx.make(async () => {
      throw new Error('server unreachable');
    });
    const cached = await failing.get();
    expect(cached.version).toBe('v2');
    expect(cached.recipes.map((item) => item.recipeId)).toEqual(['deepseek-balance']);

    const restarted = ctx.make(async () => {
      throw new Error('server unreachable');
    });
    const persisted = await restarted.get();
    expect(persisted.version).toBe('v2');
    expect(persisted.recipes.map((item) => item.recipeId)).toEqual(['deepseek-balance']);
  });

  it('无缓存且服务端无效时回退内置规则', async () => {
    const ctx = setup(async () => ({
      version: 'v3',
      entries: [{ recipeId: 'future', schemaVersion: 99, label: 'Future', definitionJson: '{}' }],
    }));
    const result = await ctx.catalog.get();
    expect(result.version).toBe('');
    expect(result.recipes.some((item) => item.recipeId === 'deepseek-balance')).toBe(true);
    expect(result.recipes.some((item) => item.recipeId === 'future')).toBe(false);
  });

  it('忽略未知版本与非法规则，保留有效规则', async () => {
    const recipe = bundledRecipe('deepseek-balance');
    const ctx = setup(async () => ({
      version: 'v4',
      entries: [
        { recipeId: 'future', schemaVersion: 2, label: 'Future', definitionJson: '{}' },
        { recipeId: 'broken', schemaVersion: 1, label: 'Broken', definitionJson: '{' },
        entry(recipe),
      ],
    }));
    const result = await ctx.catalog.get();
    expect(result.version).toBe('v4');
    expect(result.recipes.map((item) => item.recipeId)).toEqual(['deepseek-balance']);
  });

  it('切换服务器后不复用上一服务器的内存或持久化规则', async () => {
    const db = openDatabaseAt(':memory:');
    databases.push(db);
    const settings = new SettingsRepository(db);
    const serverOnly: UsageRecipe = {
      ...bundledRecipe('deepseek-balance'),
      recipeId: 'server-only-recipe',
      label: 'Server Only',
    };
    let serverUrl = 'https://server-a.example';
    const current = 1_000_000;
    const catalog = new ProviderUsageRecipeCatalog({
      settings,
      serverUrl: () => serverUrl,
      now: () => current,
      ttl: 60_000,
      load: async () => {
        if (serverUrl !== 'https://server-a.example') throw new Error('server unreachable');
        return { version: 'va', entries: [entry(serverOnly)] };
      },
    });
    const fromA = await catalog.get();
    expect(fromA.version).toBe('va');
    expect(fromA.recipes.map((item) => item.recipeId)).toEqual(['server-only-recipe']);

    serverUrl = 'https://server-b.example';
    const fromB = await catalog.get();
    expect(fromB.version).toBe('');
    expect(fromB.recipes.some((item) => item.recipeId === 'server-only-recipe')).toBe(false);

    const restartedB = new ProviderUsageRecipeCatalog({
      settings,
      serverUrl: () => serverUrl,
      now: () => current,
      ttl: 60_000,
      load: async () => {
        throw new Error('server unreachable');
      },
    });
    const persistedB = await restartedB.get();
    expect(persistedB.version).toBe('');
    expect(persistedB.recipes.some((item) => item.recipeId === 'server-only-recipe')).toBe(false);

    serverUrl = 'https://server-a.example';
    const backToA = new ProviderUsageRecipeCatalog({
      settings,
      serverUrl: () => serverUrl,
      now: () => current,
      ttl: 60_000,
      load: async () => {
        throw new Error('server unreachable');
      },
    });
    const persistedA = await backToA.get();
    expect(persistedA.version).toBe('va');
    expect(persistedA.recipes.map((item) => item.recipeId)).toEqual(['server-only-recipe']);
  });
});
