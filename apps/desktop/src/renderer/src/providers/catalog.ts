import {
  BUNDLED_PRESET_CATALOG,
  validatePresetCatalog,
  type PresetCatalog,
  type PresetEndpoint,
  type PresetRegion,
  type ProviderCategory,
  type ProviderPreset,
} from '@agentgo/llm/presets';
import type { EffortLevel, ProviderModel } from '@agentgo/llm/model';
import { isProtocol } from '@agentgo/llm/model';
import type {
  GetProviderPresetsReply,
  ProviderPreset as ProtoProviderPreset,
} from '@agentgo/proto/server';

export type CatalogSource = 'server' | 'cache' | 'bundled';

export interface LoadedPresetCatalog {
  catalog: PresetCatalog;
  source: CatalogSource;
  version?: string;
}

interface CatalogCacheEntry {
  serverUrl: string;
  version: string;
  presets: ProviderPreset[];
}

export const PROVIDER_CATALOG_CACHE_KEY = 'agentgo.desktop.providerCatalog';

const CATEGORIES = new Set<ProviderCategory>([
  'official',
  'cn_official',
  'aggregator',
  'third_party',
  'cloud_provider',
  'local',
]);

const AUTH_STYLES = new Set(['x-api-key', 'bearer', 'x-goog-api-key', 'header', 'none']);
const EFFORT_LEVELS = new Set([
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
]);

const DEFAULT_CAPABILITIES: ProviderModel['capabilities'] = {
  toolCalling: true,
  vision: false,
  reasoning: false,
  contextWindow: 128_000,
  effortLevels: ['low', 'medium', 'high'],
};

function isCategory(value: string): value is ProviderCategory {
  return CATEGORIES.has(value as ProviderCategory);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toEndpoint(value: ProtoProviderPreset['regions'][number]['endpoints'][number]): PresetEndpoint | null {
  if (!isProtocol(value.protocol)) return null;
  if (value.authStyle.length > 0 && !AUTH_STYLES.has(value.authStyle)) return null;
  let extraBody: Record<string, unknown> | undefined;
  if ((value.extraBodyJson ?? '').length > 0) {
    try {
      const parsed: unknown = JSON.parse(value.extraBodyJson);
      if (!isPlainRecord(parsed)) return null;
      extraBody = parsed;
    } catch {
      return null;
    }
  }
  const headers = { ...(value.headers ?? {}) };
  const query = { ...(value.query ?? {}) };
  return {
    protocol: value.protocol,
    baseUrl: value.baseUrl,
    ...(value.authStyle.length === 0
      ? {}
      : { authStyle: value.authStyle as NonNullable<PresetEndpoint['authStyle']> }),
    ...((value.authHeader ?? '').length === 0 ? {} : { authHeader: value.authHeader }),
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    ...(Object.keys(query).length === 0 ? {} : { query }),
    ...(extraBody === undefined ? {} : { extraBody }),
    ...(value.allowLoopback === true ? { allowLoopback: true } : {}),
  };
}

function toRegion(value: ProtoProviderPreset['regions'][number]): PresetRegion | null {
  const endpoints: PresetEndpoint[] = [];
  for (const endpoint of value.endpoints) {
    const parsed = toEndpoint(endpoint);
    if (parsed === null) return null;
    endpoints.push(parsed);
  }
  if (value.regionId.length === 0 || value.name.length === 0 || endpoints.length === 0) {
    return null;
  }
  return { regionId: value.regionId, name: value.name, endpoints };
}

function toModel(value: ProtoProviderPreset['models'][number]): ProviderModel | null {
  if (value.modelId.length === 0) return null;
  const capabilities = value.capabilities;
  const effortLevels: EffortLevel[] =
    capabilities === undefined
      ? [...DEFAULT_CAPABILITIES.effortLevels]
      : capabilities.effortLevels.filter((level): level is EffortLevel =>
          EFFORT_LEVELS.has(level),
        );
  if (effortLevels.length === 0) return null;
  const bindings: ProviderModel['bindings'] = [];
  for (const binding of value.bindings) {
    if (!isProtocol(binding.protocol)) return null;
    bindings.push({
      protocol: binding.protocol,
      ...(binding.upstreamModelId.length === 0
        ? {}
        : { upstreamModelId: binding.upstreamModelId }),
    });
  }
  if (bindings.length === 0) return null;
  return {
    modelId: value.modelId,
    upstreamModelId:
      value.upstreamModelId.length === 0 ? value.modelId : value.upstreamModelId,
    capabilities: {
      toolCalling: capabilities?.toolCalling ?? DEFAULT_CAPABILITIES.toolCalling,
      vision: capabilities?.vision ?? DEFAULT_CAPABILITIES.vision,
      reasoning: capabilities?.reasoning ?? DEFAULT_CAPABILITIES.reasoning,
      contextWindow:
        capabilities === undefined
          ? DEFAULT_CAPABILITIES.contextWindow
          : Number(capabilities.contextWindow),
      effortLevels,
    },
    bindings,
  };
}

function toPreset(value: ProtoProviderPreset): ProviderPreset | null {
  if (
    value.presetId.length === 0 ||
    value.name.length === 0 ||
    !isCategory(value.category)
  ) {
    return null;
  }
  const regions: PresetRegion[] = [];
  for (const region of value.regions) {
    const parsed = toRegion(region);
    if (parsed === null) return null;
    regions.push(parsed);
  }
  const models: ProviderModel[] = [];
  for (const model of value.models) {
    const parsed = toModel(model);
    if (parsed === null) return null;
    models.push(parsed);
  }
  return {
    presetId: value.presetId,
    name: value.name,
    category: value.category,
    ...(value.familyId.length === 0 ? {} : { familyId: value.familyId }),
    ...(value.familyName.length === 0 ? {} : { familyName: value.familyName }),
    ...(value.variantLabel.length === 0 ? {} : { variantLabel: value.variantLabel }),
    ...(value.websiteUrl.length === 0 ? {} : { websiteUrl: value.websiteUrl }),
    ...(value.apiKeyUrl.length === 0 ? {} : { apiKeyUrl: value.apiKeyUrl }),
    keywords: [...value.keywords],
    regions,
    models,
    ...(value.defaultModelId === undefined || value.defaultModelId.length === 0
      ? {}
      : { defaultModelId: value.defaultModelId }),
    ...(value.defaultEffort !== undefined &&
    value.defaultEffort.length > 0 &&
    EFFORT_LEVELS.has(value.defaultEffort)
      ? { defaultEffort: value.defaultEffort as NonNullable<ProviderPreset['defaultEffort']> }
      : {}),
  };
}

export function fromProtoCatalog(reply: GetProviderPresetsReply): PresetCatalog | null {
  const presets: ProviderPreset[] = [];
  for (const preset of reply.presets) {
    const parsed = toPreset(preset);
    if (parsed === null) return null;
    presets.push(parsed);
  }
  if (presets.length === 0) return null;
  const catalog: PresetCatalog = {
    presets,
    ...(reply.version.length === 0 ? {} : { version: reply.version }),
  };
  return validatePresetCatalog(catalog).length === 0 ? catalog : null;
}

function readCache(
  storage: Pick<Storage, 'getItem'>,
  serverUrl: string,
): CatalogCacheEntry | null {
  try {
    const raw = storage.getItem(PROVIDER_CATALOG_CACHE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<CatalogCacheEntry>;
    if (
      parsed.serverUrl !== serverUrl ||
      typeof parsed.version !== 'string' ||
      !Array.isArray(parsed.presets)
    ) {
      return null;
    }
    const catalog: PresetCatalog = { presets: parsed.presets, version: parsed.version };
    return validatePresetCatalog(catalog).length === 0
      ? { serverUrl, version: parsed.version, presets: parsed.presets }
      : null;
  } catch {
    return null;
  }
}

function writeCache(
  storage: Pick<Storage, 'setItem'>,
  serverUrl: string,
  version: string,
  presets: readonly ProviderPreset[],
): void {
  try {
    const entry: CatalogCacheEntry = { serverUrl, version, presets: [...presets] };
    storage.setItem(PROVIDER_CATALOG_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // Cache failures must not block adding providers.
  }
}

export interface LoadProviderCatalogOptions {
  fetchCatalog: (() => Promise<GetProviderPresetsReply>) | null;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  serverUrl: string;
  bundled?: PresetCatalog;
}

export async function loadProviderCatalog(
  options: LoadProviderCatalogOptions,
): Promise<LoadedPresetCatalog> {
  if (options.fetchCatalog !== null) {
    try {
      const reply = await options.fetchCatalog();
      const catalog = fromProtoCatalog(reply);
      if (catalog !== null) {
        writeCache(options.storage, options.serverUrl, reply.version, catalog.presets);
        return {
          catalog,
          source: 'server',
          ...(reply.version.length === 0 ? {} : { version: reply.version }),
        };
      }
    } catch {
      // Fall through to cache/bundled.
    }
  }
  const cached = readCache(options.storage, options.serverUrl);
  if (cached !== null) {
    return {
      catalog: { presets: cached.presets, version: cached.version },
      source: 'cache',
      version: cached.version,
    };
  }
  return {
    catalog: options.bundled ?? BUNDLED_PRESET_CATALOG,
    source: 'bundled',
  };
}
