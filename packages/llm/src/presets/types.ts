import type {
  AuthStyle,
  EffortLevel,
  ProviderModel,
  Protocol,
} from '../model/index.js';
import type { UsageRecipe } from '../usage/recipes/types.js';

export type ProviderCategory =
  | 'official'
  | 'cn_official'
  | 'aggregator'
  | 'third_party'
  | 'cloud_provider'
  | 'local';

export interface PresetEndpoint {
  protocol: Protocol;
  baseUrl: string;
  authStyle?: AuthStyle;
  authHeader?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  allowLoopback?: boolean;
}

export interface PresetRegion {
  regionId: string;
  name: string;
  endpoints: PresetEndpoint[];
}

export interface ProviderPreset {
  presetId: string;
  name: string;
  category: ProviderCategory;
  /** 同一厂商共享的族标识；多个套餐预设合并展示时使用。 */
  familyId?: string;
  /** 族在界面上的展示名；缺省时调用方回退到族内预设名称。 */
  familyName?: string;
  /** 族内版本标签（按量 / Coding Plan / Token Plan 等）。 */
  variantLabel?: string;
  websiteUrl?: string;
  apiKeyUrl?: string;
  keywords: string[];
  regions: PresetRegion[];
  models: ProviderModel[];
  /** 选中该供应商时默认选中的模型；未配置时由调用方回退。 */
  defaultModelId?: string;
  /** 选中该供应商时默认使用的思考强度；未配置时沿用当前强度。 */
  defaultEffort?: EffortLevel;
}

export interface PresetDefaults {
  modelId?: string;
  effort?: EffortLevel;
}

export interface PresetCatalog {
  version?: string;
  presets: ProviderPreset[];
  /** 版本化声明式用量查询规则；与服务端目录共用版本与下发通道。 */
  usageRecipes?: UsageRecipe[];
}

export interface PresetModelInput {
  modelId: string;
  upstreamModelId?: string;
  capabilities?: Partial<ProviderModel['capabilities']>;
}

export interface InstantiatePresetOptions {
  name?: string;
  models?: readonly (string | PresetModelInput)[];
}

export interface InstantiatedPreset {
  presetId: string;
  regionId: string;
  category: ProviderCategory;
  name: string;
  endpoints: PresetEndpoint[];
  models: ProviderModel[];
  /** 所选模型仍包含预设默认模型时的默认模型与思考强度。 */
  defaultModelId?: string;
  defaultEffort?: EffortLevel;
}
