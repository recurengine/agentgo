import {
  mergeCapabilities,
  stripTrailingSlash,
  type ModelCapabilities,
  type Protocol,
  type ProviderModel,
} from '../model/index.js';
import { presetDefaults, presetRegion } from './catalog.js';
import type {
  InstantiatePresetOptions,
  InstantiatedPreset,
  PresetEndpoint,
  PresetRegion,
  ProviderPreset,
} from './types.js';

const DEFAULT_CAPABILITIES: ModelCapabilities = {
  toolCalling: true,
  vision: false,
  reasoning: false,
  contextWindow: 128_000,
  effortLevels: ['low', 'medium', 'high'],
};

export function suggestProviderName(
  preset: ProviderPreset,
  region: PresetRegion,
): string {
  return preset.regions.length > 1 ? `${preset.name}（${region.name}）` : preset.name;
}

function instantiateEndpoints(region: PresetRegion): PresetEndpoint[] {
  return region.endpoints.map((endpoint) => ({
    ...endpoint,
    baseUrl: stripTrailingSlash(endpoint.baseUrl),
  }));
}

function bindingsForProtocols(
  protocols: readonly Protocol[],
  upstreamModelId: string,
  capabilities?: Partial<ModelCapabilities>,
): ProviderModel['bindings'] {
  return protocols.map((protocol) => ({
    protocol,
    upstreamModelId,
    ...(capabilities === undefined ? {} : { capabilities }),
  }));
}

function instantiateModel(
  preset: ProviderPreset,
  protocols: readonly Protocol[],
  input: string | { modelId: string; upstreamModelId?: string; capabilities?: Partial<ModelCapabilities> },
): ProviderModel {
  const modelId = typeof input === 'string' ? input : input.modelId;
  const presetModel = preset.models.find((candidate) => candidate.modelId === modelId);
  if (presetModel !== undefined) {
    const upstreamModelId =
      typeof input === 'string'
        ? presetModel.upstreamModelId
        : input.upstreamModelId ?? presetModel.upstreamModelId;
    const bindings = presetModel.bindings
      .filter((binding) => protocols.includes(binding.protocol))
      .map((binding) => ({
        ...binding,
        ...(typeof input === 'string' || input.upstreamModelId === undefined
          ? {}
          : { upstreamModelId: input.upstreamModelId }),
      }));
    return {
      modelId,
      upstreamModelId,
      capabilities: mergeCapabilities(
        DEFAULT_CAPABILITIES,
        typeof input === 'string'
          ? presetModel.capabilities
          : { ...presetModel.capabilities, ...input.capabilities },
      ),
      bindings:
        bindings.length > 0
          ? bindings
          : bindingsForProtocols(protocols, upstreamModelId),
    };
  }
  const upstreamModelId =
    typeof input === 'string' ? input : input.upstreamModelId ?? input.modelId;
  const capabilities = mergeCapabilities(
    DEFAULT_CAPABILITIES,
    typeof input === 'string' ? undefined : input.capabilities,
  );
  return {
    modelId,
    upstreamModelId,
    capabilities,
    bindings: bindingsForProtocols(protocols, upstreamModelId),
  };
}

export function instantiatePreset(
  preset: ProviderPreset,
  regionId?: string,
  options: InstantiatePresetOptions = {},
): InstantiatedPreset {
  const region = presetRegion(preset, regionId);
  if (region === null) {
    throw new Error(
      regionId === undefined
        ? `preset ${preset.presetId} requires an explicit region`
        : `unknown region ${regionId} for preset ${preset.presetId}`,
    );
  }
  const endpoints = instantiateEndpoints(region);
  const protocols = endpoints.map((endpoint) => endpoint.protocol);
  const requested = options.models ?? preset.models.map((model) => model.modelId);
  const seen = new Set<string>();
  const models: ProviderModel[] = [];
  for (const input of requested) {
    const modelId = typeof input === 'string' ? input : input.modelId;
    if (modelId.trim().length === 0 || seen.has(modelId)) continue;
    seen.add(modelId);
    models.push(instantiateModel(preset, protocols, input));
  }
  const name = options.name?.trim();
  const defaults = presetDefaults(preset);
  const defaultModel =
    defaults.modelId === undefined
      ? undefined
      : models.find((model) => model.modelId === defaults.modelId);
  const defaultEffort =
    defaultModel !== undefined &&
    defaults.effort !== undefined &&
    defaultModel.capabilities.effortLevels.includes(defaults.effort)
      ? defaults.effort
      : undefined;
  return {
    presetId: preset.presetId,
    regionId: region.regionId,
    category: preset.category,
    name: name !== undefined && name.length > 0 ? name : suggestProviderName(preset, region),
    endpoints,
    models,
    ...(defaultModel === undefined ? {} : { defaultModelId: defaultModel.modelId }),
    ...(defaultEffort === undefined ? {} : { defaultEffort }),
  };
}
