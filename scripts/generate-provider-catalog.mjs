import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = resolve(root, 'packages/llm/src/presets/data/provider-presets.json');
const outputPath = resolve(
  root,
  'apps/server/internal/llm/data/catalog_gen.go',
);
const checkOnly = process.argv.includes('--check');

function fail(message) {
  console.error(`provider catalog: ${message}`);
  process.exit(1);
}

function goString(value) {
  return JSON.stringify(value);
}

function goStrings(values) {
  return `[]string{${values.map(goString).join(', ')}}`;
}

function goStringMap(values) {
  const entries = Object.entries(values ?? {}).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  if (entries.length === 0) return 'nil';
  return `map[string]string{${entries
    .map(([key, value]) => `${goString(key)}: ${goString(value)}`)
    .join(', ')}}`;
}

function emitEndpoint(endpoint, indent) {
  const extraBodyJson =
    endpoint.extraBody === undefined ? '' : JSON.stringify(endpoint.extraBody);
  return [
    `${indent}{`,
    `${indent}\tProtocol:      ${goString(endpoint.protocol)},`,
    `${indent}\tBaseURL:       ${goString(endpoint.baseUrl)},`,
    `${indent}\tAuthStyle:     ${goString(endpoint.authStyle ?? '')},`,
    `${indent}\tAuthHeader:    ${goString(endpoint.authHeader ?? '')},`,
    `${indent}\tHeaders:       ${goStringMap(endpoint.headers)},`,
    `${indent}\tQuery:         ${goStringMap(endpoint.query)},`,
    `${indent}\tExtraBodyJSON: ${goString(extraBodyJson)},`,
    `${indent}\tAllowLoopback: ${endpoint.allowLoopback === true},`,
    `${indent}},`,
  ].join('\n');
}

function emitRegion(region, indent) {
  const endpoints = region.endpoints
    .map((endpoint) => emitEndpoint(endpoint, `${indent}\t`))
    .join('\n');
  return [
    `${indent}{`,
    `${indent}\tRegionID: ${goString(region.regionId)},`,
    `${indent}\tName:     ${goString(region.name)},`,
    `${indent}\tEndpoints: []domain.Endpoint{`,
    endpoints,
    `${indent}\t},`,
    `${indent}},`,
  ].join('\n');
}

function emitCapabilities(capabilities, indent) {
  return [
    `${indent}domain.Capabilities{`,
    `${indent}\tToolCalling:   ${capabilities.toolCalling === true},`,
    `${indent}\tVision:        ${capabilities.vision === true},`,
    `${indent}\tReasoning:     ${capabilities.reasoning === true},`,
    `${indent}\tContextWindow: ${Number(capabilities.contextWindow)},`,
    `${indent}\tEffortLevels:  ${goStrings(capabilities.effortLevels ?? [])},`,
    `${indent}}`,
  ].join('\n');
}

function emitBinding(binding, indent) {
  return [
    `${indent}{`,
    `${indent}\tProtocol:        ${goString(binding.protocol)},`,
    `${indent}\tUpstreamModelID: ${goString(binding.upstreamModelId ?? '')},`,
    `${indent}},`,
  ].join('\n');
}

function emitModel(model, indent) {
  const bindings = model.bindings
    .map((binding) => emitBinding(binding, `${indent}\t`))
    .join('\n');
  return [
    `${indent}{`,
    `${indent}\tModelID:         ${goString(model.modelId)},`,
    `${indent}\tUpstreamModelID: ${goString(model.upstreamModelId ?? model.modelId)},`,
    `${indent}\tCapabilities:    ${emitCapabilities(model.capabilities, `${indent}\t`)},`,
    `${indent}\tBindings: []domain.Binding{`,
    bindings,
    `${indent}\t},`,
    `${indent}},`,
  ].join('\n');
}

function emitPreset(preset, indent) {
  const regions = preset.regions
    .map((region) => emitRegion(region, `${indent}\t`))
    .join('\n');
  const models = preset.models
    .map((model) => emitModel(model, `${indent}\t`))
    .join('\n');
  return [
    `${indent}{`,
    `${indent}\tPresetID:   ${goString(preset.presetId)},`,
    `${indent}\tName:       ${goString(preset.name)},`,
    `${indent}\tCategory:   ${goString(preset.category)},`,
    `${indent}\tWebsiteURL: ${goString(preset.websiteUrl ?? '')},`,
    `${indent}\tAPIKeyURL:  ${goString(preset.apiKeyUrl ?? '')},`,
    `${indent}\tKeywords:   ${goStrings(preset.keywords ?? [])},`,
    `${indent}\tRegions: []domain.Region{`,
    regions,
    `${indent}\t},`,
    `${indent}\tModels: []domain.Model{`,
    models,
    `${indent}\t},`,
    `${indent}\tDefaultModelID: ${goString(preset.defaultModelId ?? '')},`,
    `${indent}\tDefaultEffort:  ${goString(preset.defaultEffort ?? '')},`,
    `${indent}\tFamilyID:       ${goString(preset.familyId ?? '')},`,
    `${indent}\tFamilyName:     ${goString(preset.familyName ?? '')},`,
    `${indent}\tVariantLabel:   ${goString(preset.variantLabel ?? '')},`,
    `${indent}},`,
  ].join('\n');
}

function emitUsageRecipe(recipe, indent) {
  return [
    `${indent}{`,
    `${indent}\tRecipeID:       ${goString(recipe.recipeId)},`,
    `${indent}\tSchemaVersion:  ${Number(recipe.schemaVersion)},`,
    `${indent}\tLabel:          ${goString(recipe.label)},`,
    `${indent}\tDefinitionJSON: ${goString(JSON.stringify(recipe))},`,
    `${indent}},`,
  ].join('\n');
}

function validateUsageRecipeEntry(recipe, errors) {
  if (recipe === null || typeof recipe !== 'object' || Array.isArray(recipe)) {
    errors.push('every usage recipe must be an object');
    return;
  }
  if (typeof recipe.recipeId !== 'string' || recipe.recipeId.length === 0) {
    errors.push('every usage recipe needs a recipeId');
    return;
  }
  const prefix = `usage recipe ${recipe.recipeId}`;
  if (!Number.isInteger(recipe.schemaVersion)) {
    errors.push(`${prefix}: schemaVersion must be an integer`);
  }
  if (typeof recipe.label !== 'string' || recipe.label.length === 0) {
    errors.push(`${prefix}: label is required`);
  }
  if (!Array.isArray(recipe.match) || recipe.match.length === 0) {
    errors.push(`${prefix}: match must be a non-empty array`);
  }
  if (recipe.request === null || typeof recipe.request !== 'object' || Array.isArray(recipe.request)) {
    errors.push(`${prefix}: request is required`);
  } else {
    const requestPath = recipe.request.path;
    if (typeof requestPath !== 'string' || !requestPath.startsWith('/') || requestPath.startsWith('//')) {
      errors.push(`${prefix}: request.path must be a relative path`);
    }
  }
  if (recipe.extract === null || typeof recipe.extract !== 'object' || Array.isArray(recipe.extract)) {
    errors.push(`${prefix}: extract is required`);
  }
  if (JSON.stringify(recipe).length > 32 * 1024) {
    errors.push(`${prefix}: definition is too large`);
  }
}

function validate(catalog) {
  const errors = [];
  if (catalog === null || typeof catalog !== 'object' || !Array.isArray(catalog.presets)) {
    return ['presets must be an array'];
  }
  if (catalog.presets.length === 0) return ['presets must not be empty'];
  const seen = new Set();
  for (const preset of catalog.presets) {
    if (typeof preset?.presetId !== 'string' || preset.presetId.length === 0) {
      errors.push('every preset needs a presetId');
      continue;
    }
    if (seen.has(preset.presetId)) errors.push(`duplicate presetId: ${preset.presetId}`);
    seen.add(preset.presetId);
    if (typeof preset.name !== 'string' || preset.name.length === 0) {
      errors.push(`${preset.presetId}: name is required`);
    }
    if (!Array.isArray(preset.regions) || preset.regions.length === 0) {
      errors.push(`${preset.presetId}: at least one region is required`);
    }
    if (!Array.isArray(preset.models) || preset.models.length === 0) {
      errors.push(`${preset.presetId}: at least one model is required`);
    }
    const models = Array.isArray(preset.models) ? preset.models : [];
    const defaultModel =
      preset.defaultModelId === undefined
        ? undefined
        : models.find((model) => model?.modelId === preset.defaultModelId);
    if (preset.defaultModelId !== undefined && defaultModel === undefined) {
      errors.push(`${preset.presetId}: defaultModelId is not a model in this preset`);
    }
    if (preset.defaultEffort !== undefined) {
      const effortModel = defaultModel ?? models[0];
      if (!(effortModel?.capabilities?.effortLevels ?? []).includes(preset.defaultEffort)) {
        errors.push(`${preset.presetId}: defaultEffort is not supported by the default model`);
      }
    }
    for (const region of preset.regions ?? []) {
      if (!Array.isArray(region.endpoints) || region.endpoints.length === 0) {
        errors.push(`${preset.presetId}/${region.regionId}: at least one endpoint is required`);
        continue;
      }
      for (const endpoint of region.endpoints) {
        const prefix = `${preset.presetId}/${region.regionId}/${String(endpoint?.protocol)}`;
        const authStyle = endpoint?.authStyle;
        if (
          authStyle !== undefined &&
          !['x-api-key', 'bearer', 'x-goog-api-key', 'header', 'none'].includes(authStyle)
        ) {
          errors.push(`${prefix}: unknown authStyle ${String(authStyle)}`);
        }
        if (authStyle === 'header') {
          if (typeof endpoint.authHeader !== 'string' || endpoint.authHeader.trim().length === 0) {
            errors.push(`${prefix}: authHeader is required for authStyle header`);
          }
        } else if (endpoint?.authHeader !== undefined && endpoint.authHeader.length > 0) {
          errors.push(`${prefix}: authHeader is only allowed with authStyle header`);
        }
        for (const field of ['headers', 'query']) {
          const value = endpoint?.[field];
          if (value === undefined) continue;
          if (value === null || typeof value !== 'object' || Array.isArray(value)) {
            errors.push(`${prefix}: ${field} must be an object`);
            continue;
          }
          for (const [key, item] of Object.entries(value)) {
            if (typeof item !== 'string') {
              errors.push(`${prefix}: ${field}.${key} must be a string`);
            }
          }
        }
        if (
          endpoint?.extraBody !== undefined &&
          (endpoint.extraBody === null ||
            typeof endpoint.extraBody !== 'object' ||
            Array.isArray(endpoint.extraBody))
        ) {
          errors.push(`${prefix}: extraBody must be an object`);
        }
        if (
          endpoint?.allowLoopback !== undefined &&
          typeof endpoint.allowLoopback !== 'boolean'
        ) {
          errors.push(`${prefix}: allowLoopback must be a boolean`);
        }
      }
    }
  }
  if (catalog.usageRecipes !== undefined) {
    if (!Array.isArray(catalog.usageRecipes)) {
      errors.push('usageRecipes must be an array');
    } else {
      const seenRecipes = new Set();
      for (const recipe of catalog.usageRecipes) {
        validateUsageRecipeEntry(recipe, errors);
        if (typeof recipe?.recipeId === 'string') {
          if (seenRecipes.has(recipe.recipeId)) {
            errors.push(`duplicate usage recipeId: ${recipe.recipeId}`);
          }
          seenRecipes.add(recipe.recipeId);
        }
      }
    }
  }
  return errors;
}

const rawBuffer = readFileSync(sourcePath);
let catalog;
try {
  catalog = JSON.parse(rawBuffer.toString('utf8'));
} catch (error) {
  fail(`cannot parse ${sourcePath}: ${error instanceof Error ? error.message : error}`);
}
const errors = validate(catalog);
if (errors.length > 0) fail(errors.join('; '));

const version = createHash('sha256').update(rawBuffer).digest('hex');
const presets = catalog.presets
  .map((preset) => emitPreset(preset, '\t\t'))
  .join('\n');
const usageRecipes = (catalog.usageRecipes ?? [])
  .map((recipe) => emitUsageRecipe(recipe, '\t\t'))
  .join('\n');
const source = `// Code generated by scripts/generate-provider-catalog.mjs; DO NOT EDIT.
package data

import (
	"server/internal/llm/domain"
)

const Version = ${goString(version)}

var Catalog = domain.Catalog{
	Presets: []domain.Preset{
${presets}
	},
	UsageRecipes: []domain.UsageRecipe{
${usageRecipes}
	},
}
`;

let content;
try {
  content = execFileSync('gofmt', [], { input: source, encoding: 'utf8' });
} catch (error) {
  fail(`gofmt failed: ${error instanceof Error ? error.message : error}`);
}

if (checkOnly) {
  if (!existsSync(outputPath)) fail(`missing generated file: ${outputPath}`);
  const current = readFileSync(outputPath, 'utf8');
  if (current !== content) {
    fail(
      `generated file is stale; run pnpm generate:provider-catalog and commit ${outputPath}`,
    );
  }
  console.log(`provider catalog is up to date (${version})`);
} else {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, content);
  console.log(`generated ${outputPath} (${version})`);
}
