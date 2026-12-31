import type { UsageReason } from '../types.js';

export const USAGE_RECIPE_SCHEMA_VERSION = 1;
export const USAGE_RECIPE_MAX_BYTES = 32 * 1024;

export type UsageRecipeAuth =
  | 'bearer'
  | 'raw'
  | 'x-api-key'
  | 'x-goog-api-key'
  | 'header'
  | 'none';

export const USAGE_RECIPE_AUTH_STYLES: readonly UsageRecipeAuth[] = [
  'bearer',
  'raw',
  'x-api-key',
  'x-goog-api-key',
  'header',
  'none',
];

export interface UsageRecipeMatchClause {
  presetIds?: string[];
  hostPatterns?: string[];
  pathPrefixes?: string[];
}

export interface UsageRecipeRequest {
  method: 'GET' | 'POST';
  path: string;
  auth: UsageRecipeAuth;
  authHeader?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
}

export interface UsageRecipeSelect {
  path?: string;
  where?: { path: string; equals: string | number | boolean };
  pick?: 'first' | 'all';
  fallbackRoot?: boolean;
}

export type UsageRecipeExpr =
  | { path: string }
  | { const: number }
  | { add: [UsageRecipeExpr, UsageRecipeExpr] }
  | { sub: [UsageRecipeExpr, UsageRecipeExpr] }
  | { mul: [UsageRecipeExpr, UsageRecipeExpr] }
  | { div: [UsageRecipeExpr, UsageRecipeExpr] }
  | { coalesce: UsageRecipeExpr[] };

export type UsageRecipeText =
  | { const: string }
  | { path: string; fallback?: string; lower?: boolean };

export type UsageRecipeCondition =
  | { path: string; exists: boolean }
  | { path: string; equals: string | number | boolean }
  | { path: string; notEquals: string | number | boolean }
  | { path: string; gt: number }
  | { path: string; gte: number }
  | { path: string; lt: number }
  | { path: string; lte: number }
  | { all: UsageRecipeCondition[] }
  | { any: UsageRecipeCondition[] }
  | { not: UsageRecipeCondition };

export interface UsageRecipeAmount {
  select?: UsageRecipeSelect;
  when?: UsageRecipeCondition;
  id: UsageRecipeText;
  label: UsageRecipeText;
  unit: UsageRecipeText;
  total?: UsageRecipeExpr;
  granted?: UsageRecipeExpr;
  toppedUp?: UsageRecipeExpr;
  used?: UsageRecipeExpr;
  preferPositive?: boolean;
}

export interface UsageRecipeWindow {
  id: string;
  label: string;
  select?: UsageRecipeSelect;
  when?: UsageRecipeCondition;
  usedPercent: UsageRecipeExpr;
  resetsAt?: UsageRecipeExpr;
  rateLimitedWhen?: UsageRecipeCondition;
}

export interface UsageRecipeCheck {
  when: UsageRecipeCondition;
  fail: UsageReason;
}

export interface UsageRecipeExtract {
  emptyReason?: UsageReason;
  amounts?: UsageRecipeAmount[];
  windows?: UsageRecipeWindow[];
  planName?: UsageRecipeText;
}

export interface UsageRecipe {
  recipeId: string;
  schemaVersion: number;
  label: string;
  match: UsageRecipeMatchClause[];
  request: UsageRecipeRequest;
  checks?: UsageRecipeCheck[];
  extract: UsageRecipeExtract;
}

/** 用户自定义用量规则：不含 recipeId 与 match，由 Daemon 在保存时绑定到供应商。 */
export type CustomUsageRecipe = Omit<UsageRecipe, 'recipeId' | 'match'>;

/** 自定义模板规则的固定适配器 ID。 */
export const CUSTOM_USAGE_ADAPTER_ID = 'custom-usage';

/** 目录传输层的规则条目；definitionJson 为完整规则声明。 */
export interface UsageRecipeEntry {
  recipeId: string;
  schemaVersion: number;
  label: string;
  definitionJson: string;
}

export const USAGE_RECIPE_FAILURE_REASONS: readonly UsageReason[] = [
  'credential_missing',
  'credential_expired',
  'not_subscribed',
  'unauthorized',
  'forbidden',
  'rate_limited',
  'upstream_error',
  'malformed_response',
  'unreachable',
  'timeout',
  'unsupported_provider',
];
