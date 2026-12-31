import { isUsageRecipe } from './validate.js';
import { USAGE_RECIPE_SCHEMA_VERSION, type UsageRecipe } from './types.js';

export interface ParsedUsageRecipeCatalog {
  recipes: UsageRecipe[];
  skipped: number;
}

/** 解析单条目录规则；未知 schemaVersion 或非法规则返回 null（忽略而非报错）。 */
export function parseUsageRecipeEntry(entry: unknown): UsageRecipe | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  if (record.schemaVersion !== USAGE_RECIPE_SCHEMA_VERSION) return null;
  if (typeof record.definitionJson !== 'string' || record.definitionJson.length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(record.definitionJson);
  } catch {
    return null;
  }
  if (!isUsageRecipe(parsed)) return null;
  if (parsed.schemaVersion !== record.schemaVersion) return null;
  if (typeof record.recipeId === 'string' && record.recipeId.length > 0) {
    if (parsed.recipeId !== record.recipeId) return null;
  }
  if (typeof record.label === 'string' && record.label.length > 0) {
    if (parsed.label !== record.label) return null;
  }
  return parsed;
}

/** 解析目录下发的规则列表；不支持的版本与非法/重复规则被跳过。 */
export function parseUsageRecipeCatalog(entries: readonly unknown[]): ParsedUsageRecipeCatalog {
  const recipes: UsageRecipe[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const entry of entries) {
    const recipe = parseUsageRecipeEntry(entry);
    if (recipe === null || seen.has(recipe.recipeId)) {
      skipped += 1;
      continue;
    }
    seen.add(recipe.recipeId);
    recipes.push(recipe);
  }
  return { recipes, skipped };
}
