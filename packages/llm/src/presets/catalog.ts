import {
  EFFORT_LEVELS,
  isProtocol,
  validateEndpointSettings,
  type Protocol,
} from '../model/index.js';
import rawCatalog from './data/provider-presets.json';
import { validateUsageRecipes } from '../usage/recipes/validate.js';
import { USAGE_RECIPE_SCHEMA_VERSION } from '../usage/recipes/types.js';
import type {
  PresetCatalog,
  PresetDefaults,
  PresetRegion,
  ProviderCategory,
  ProviderPreset,
} from './types.js';

export const CATEGORY_ORDER: readonly ProviderCategory[] = [
  'official',
  'cn_official',
  'aggregator',
  'third_party',
  'cloud_provider',
  'local',
];

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isCategory(value: string): value is ProviderCategory {
  return CATEGORY_ORDER.includes(value as ProviderCategory);
}

function endpointProtocols(preset: ProviderPreset): Set<Protocol> {
  const protocols = new Set<Protocol>();
  for (const region of preset.regions) {
    for (const endpoint of region.endpoints) protocols.add(endpoint.protocol);
  }
  return protocols;
}

export function validatePresetCatalog(catalog: PresetCatalog): string[] {
  const errors: string[] = [];
  if (!Array.isArray(catalog.presets) || catalog.presets.length === 0) {
    return ['preset catalog must contain at least one preset'];
  }
  const seenPresets = new Set<string>();
  const familyCategories = new Map<string, ProviderCategory>();
  const familyVariants = new Map<string, Set<string>>();
  const familyMembers = new Map<string, number>();
  for (const preset of catalog.presets) {
    if (preset.familyId !== undefined) {
      const familyId = preset.familyId.trim();
      if (familyId.length === 0) {
        errors.push(`preset ${preset.presetId || '<empty>'}: familyId must not be empty`);
      } else {
        familyMembers.set(familyId, (familyMembers.get(familyId) ?? 0) + 1);
        const existingCategory = familyCategories.get(familyId);
        if (existingCategory !== undefined && existingCategory !== preset.category) {
          errors.push(
            `preset ${preset.presetId || '<empty>'}: family ${familyId} mixes categories`,
          );
        } else {
          familyCategories.set(familyId, preset.category);
        }
        if (preset.variantLabel !== undefined) {
          const label = preset.variantLabel.trim();
          if (label.length === 0) {
            errors.push(`preset ${preset.presetId || '<empty>'}: variantLabel must not be empty`);
          } else {
            const labels = familyVariants.get(familyId) ?? new Set<string>();
            if (labels.has(label)) {
              errors.push(
                `preset ${preset.presetId || '<empty>'}: duplicate variantLabel ${label} in family ${familyId}`,
              );
            }
            labels.add(label);
            familyVariants.set(familyId, labels);
          }
        }
      }
    }
  }
  for (const [familyId, count] of familyMembers) {
    if (count > 1) {
      for (const preset of catalog.presets) {
        if (preset.familyId?.trim() !== familyId) continue;
        if (preset.variantLabel === undefined || preset.variantLabel.trim().length === 0) {
          errors.push(
            `preset ${preset.presetId || '<empty>'}: multi-variant family ${familyId} requires variantLabel`,
          );
        }
      }
    }
  }
  for (const preset of catalog.presets) {
    const prefix = `preset ${preset.presetId || '<empty>'}`;
    if (preset.presetId.trim().length === 0) errors.push(`${prefix}: presetId is required`);
    if (seenPresets.has(preset.presetId)) errors.push(`${prefix}: duplicate presetId`);
    seenPresets.add(preset.presetId);
    if (preset.name.trim().length === 0) errors.push(`${prefix}: name is required`);
    if (!isCategory(preset.category)) {
      errors.push(`${prefix}: unknown category ${String(preset.category)}`);
    }
    if (!Array.isArray(preset.keywords)) errors.push(`${prefix}: keywords must be an array`);
    if (preset.regions.length === 0) errors.push(`${prefix}: at least one region is required`);
    const seenRegions = new Set<string>();
    const allProtocols = new Set<Protocol>();
    for (const region of preset.regions) {
      const regionPrefix = `${prefix} region ${region.regionId || '<empty>'}`;
      if (region.regionId.trim().length === 0) errors.push(`${regionPrefix}: regionId is required`);
      if (seenRegions.has(region.regionId)) errors.push(`${regionPrefix}: duplicate regionId`);
      seenRegions.add(region.regionId);
      if (region.name.trim().length === 0) errors.push(`${regionPrefix}: name is required`);
      if (region.endpoints.length === 0) {
        errors.push(`${regionPrefix}: at least one endpoint is required`);
      }
      const seenProtocols = new Set<string>();
      for (const endpoint of region.endpoints) {
        const endpointPrefix = `${regionPrefix} endpoint ${String(endpoint.protocol)}`;
        if (!isProtocol(endpoint.protocol)) {
          errors.push(`${endpointPrefix}: unknown protocol`);
          continue;
        }
        if (seenProtocols.has(endpoint.protocol)) {
          errors.push(`${endpointPrefix}: duplicate protocol`);
        }
        seenProtocols.add(endpoint.protocol);
        allProtocols.add(endpoint.protocol);
        if (!isHttpUrl(endpoint.baseUrl)) {
          errors.push(`${endpointPrefix}: baseUrl must be an http(s) URL`);
        }
        errors.push(...validateEndpointSettings(endpoint, endpointPrefix));
      }
    }
    if (preset.models.length === 0) errors.push(`${prefix}: at least one model is required`);
    const seenModels = new Set<string>();
    for (const model of preset.models) {
      const modelPrefix = `${prefix} model ${model.modelId || '<empty>'}`;
      if (model.modelId.trim().length === 0) errors.push(`${modelPrefix}: modelId is required`);
      if (seenModels.has(model.modelId)) errors.push(`${modelPrefix}: duplicate modelId`);
      seenModels.add(model.modelId);
      if (model.capabilities.contextWindow <= 0) {
        errors.push(`${modelPrefix}: contextWindow must be positive`);
      }
      if (model.capabilities.effortLevels.length === 0) {
        errors.push(`${modelPrefix}: effortLevels must not be empty`);
      }
      for (const binding of model.bindings) {
        if (!isProtocol(binding.protocol)) {
          errors.push(`${modelPrefix}: unknown binding protocol ${String(binding.protocol)}`);
          continue;
        }
        if (!allProtocols.has(binding.protocol)) {
          errors.push(`${modelPrefix}: binding protocol ${binding.protocol} has no endpoint`);
        }
      }
    }
    const defaultModel =
      preset.defaultModelId === undefined
        ? undefined
        : preset.models.find((model) => model.modelId === preset.defaultModelId);
    if (preset.defaultModelId !== undefined && defaultModel === undefined) {
      errors.push(`${prefix}: defaultModelId ${preset.defaultModelId} is not a model in this preset`);
    }
    if (preset.defaultEffort !== undefined) {
      if (!EFFORT_LEVELS.includes(preset.defaultEffort)) {
        errors.push(`${prefix}: unknown defaultEffort ${String(preset.defaultEffort)}`);
      } else {
        const effortModel = defaultModel ?? preset.models[0];
        if (
          effortModel !== undefined &&
          !effortModel.capabilities.effortLevels.includes(preset.defaultEffort)
        ) {
          errors.push(
            `${prefix}: defaultEffort ${preset.defaultEffort} is not supported by model ${effortModel.modelId}`,
          );
        }
      }
    }
  }
  const recipeEntries = Array.isArray(catalog.usageRecipes) ? catalog.usageRecipes : [];
  const supportedRecipes = recipeEntries.filter(
    (recipe) =>
      !(
        typeof recipe === 'object' &&
        recipe !== null &&
        typeof (recipe as { schemaVersion?: unknown }).schemaVersion === 'number' &&
        (recipe as { schemaVersion: number }).schemaVersion !== USAGE_RECIPE_SCHEMA_VERSION
      ),
  );
  if (catalog.usageRecipes !== undefined && !Array.isArray(catalog.usageRecipes)) {
    errors.push('usageRecipes must be an array');
  }
  const recipeErrors = validateUsageRecipes(supportedRecipes, 'usage recipe');
  errors.push(...recipeErrors);
  for (const recipe of supportedRecipes) {
    if (typeof recipe !== 'object' || recipe === null) continue;
    const match = (recipe as { match?: unknown }).match;
    if (!Array.isArray(match)) continue;
    for (const clause of match) {
      if (typeof clause !== 'object' || clause === null) continue;
      const presetIds = (clause as { presetIds?: unknown }).presetIds;
      if (!Array.isArray(presetIds)) continue;
      for (const presetId of presetIds) {
        if (typeof presetId === 'string' && !seenPresets.has(presetId)) {
          errors.push(
            `usage recipe ${(recipe as { recipeId?: string }).recipeId ?? '<empty>'}: presetId ${presetId} does not exist`,
          );
        }
      }
    }
  }
  return errors;
}

const bundled = rawCatalog as unknown as PresetCatalog;
const bundledErrors = validatePresetCatalog(bundled);
if (bundledErrors.length > 0) {
  throw new Error(`invalid bundled provider preset catalog: ${bundledErrors.join('; ')}`);
}

export const BUNDLED_PRESET_CATALOG: PresetCatalog = {
  presets: bundled.presets,
  ...(bundled.usageRecipes === undefined ? {} : { usageRecipes: bundled.usageRecipes }),
};

/** 返回预设声明的有效默认值；无效或未配置的字段省略，由调用方回退。 */
export function presetDefaults(preset: ProviderPreset): PresetDefaults {
  const model =
    preset.defaultModelId === undefined
      ? undefined
      : preset.models.find((candidate) => candidate.modelId === preset.defaultModelId);
  const modelId = model?.modelId;
  const effort =
    model !== undefined &&
    preset.defaultEffort !== undefined &&
    model.capabilities.effortLevels.includes(preset.defaultEffort)
      ? preset.defaultEffort
      : undefined;
  return {
    ...(modelId === undefined ? {} : { modelId }),
    ...(effort === undefined ? {} : { effort }),
  };
}

export function findPreset(
  presets: readonly ProviderPreset[],
  presetId: string,
): ProviderPreset | null {
  return presets.find((preset) => preset.presetId === presetId) ?? null;
}

export function searchPresets(
  presets: readonly ProviderPreset[],
  query: string,
): ProviderPreset[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return [...presets];
  return presets.filter((preset) => {
    const haystack = [
      preset.name,
      preset.presetId,
      preset.familyName ?? '',
      preset.variantLabel ?? '',
      ...preset.keywords,
      preset.websiteUrl ?? '',
      preset.apiKeyUrl ?? '',
      ...preset.regions.map((region) => region.name),
    ];
    return haystack.some((value) => value.toLowerCase().includes(normalized));
  });
}

export function presetRegion(
  preset: ProviderPreset,
  regionId?: string,
): PresetRegion | null {
  if (regionId !== undefined) {
    return preset.regions.find((region) => region.regionId === regionId) ?? null;
  }
  return preset.regions.length === 1 ? preset.regions[0] ?? null : null;
}

export function defaultRegionId(preset: ProviderPreset): string {
  return preset.regions[0]?.regionId ?? '';
}

export { endpointProtocols };
