import { hostIs, hostnameOf, pathOf } from '../helpers.js';
import type { UsageRecipe, UsageRecipeMatchClause } from './types.js';

export interface UsageRecipeDetectInput {
  presetId?: string;
  baseUrl: string;
}

function matchesClause(clause: UsageRecipeMatchClause, input: UsageRecipeDetectInput): boolean {
  if (clause.presetIds !== undefined) {
    if (input.presetId === undefined || !clause.presetIds.includes(input.presetId)) return false;
  }
  if (clause.hostPatterns !== undefined) {
    const host = hostnameOf(input.baseUrl);
    if (host.length === 0 || !hostIs(host, clause.hostPatterns)) return false;
  }
  if (clause.pathPrefixes !== undefined) {
    const path = pathOf(input.baseUrl);
    if (!clause.pathPrefixes.some((prefix) => path.startsWith(prefix.toLowerCase()))) {
      return false;
    }
  }
  return true;
}

/**
 * 规则识别：预设/套餐（presetIds）优先，其次 host/path，最后交回原生适配器。
 */
export function detectUsageRecipe(
  recipes: readonly UsageRecipe[],
  input: UsageRecipeDetectInput,
): UsageRecipe | null {
  for (const recipe of recipes) {
    if (
      recipe.match.some(
        (clause) => clause.presetIds !== undefined && matchesClause(clause, input),
      )
    ) {
      return recipe;
    }
  }
  for (const recipe of recipes) {
    if (
      recipe.match.some(
        (clause) => clause.presetIds === undefined && matchesClause(clause, input),
      )
    ) {
      return recipe;
    }
  }
  return null;
}

export function recipeAdapterOptions(
  recipes: readonly UsageRecipe[],
): Array<{ id: string; label: string }> {
  return recipes.map((recipe) => ({ id: recipe.recipeId, label: recipe.label }));
}
