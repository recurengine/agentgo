import type { UsageAdapter } from '../types.js';
import { executeUsageRecipe } from './executor.js';
import { CUSTOM_USAGE_ADAPTER_ID, type CustomUsageRecipe, type UsageRecipe } from './types.js';

export function customRecipeToUsageRecipe(
  recipe: CustomUsageRecipe,
  recipeId: string,
): UsageRecipe {
  return {
    ...recipe,
    recipeId,
    match: [{ presetIds: [recipeId] }],
  };
}

export function createCustomRecipeAdapter(
  recipe: CustomUsageRecipe,
  providerId: string,
): UsageAdapter {
  const full = customRecipeToUsageRecipe(recipe, `custom-${providerId}`);
  return {
    id: CUSTOM_USAGE_ADAPTER_ID,
    label: recipe.label,
    usesBaseUrl: true,
    query: (ctx, http) => executeUsageRecipe(full, ctx, http),
  };
}
