import { USAGE_RECIPE_FAILURE_REASONS, USAGE_RECIPE_MAX_BYTES } from './types.js';
import {
  USAGE_RECIPE_AUTH_STYLES,
  USAGE_RECIPE_SCHEMA_VERSION,
  type UsageRecipe,
  type UsageRecipeAuth,
} from './types.js';
import type { UsageReason } from '../types.js';

const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HOST_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
const PATH_SEGMENT = /^[A-Za-z0-9_-]+(?:\[\])?$/;
const RECIPE_ID = /^[a-z0-9][a-z0-9._-]*$/;

const RESERVED_STATIC_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'content-type',
  'accept',
  'accept-encoding',
  'proxy-connection',
  'te',
  'trailer',
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
  'cookie',
  'set-cookie',
]);

const RESERVED_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'content-type',
  'accept',
  'accept-encoding',
  'proxy-connection',
  'te',
  'trailer',
  'cookie',
  'set-cookie',
]);

const MAX_MATCH_CLAUSES = 8;
const MAX_HEADERS = 32;
const MAX_AMOUNTS = 16;
const MAX_WINDOWS = 16;
const MAX_CHECKS = 16;
const MAX_EXPR_DEPTH = 8;
const MAX_EXPR_NODES = 64;
const MAX_CONDITION_DEPTH = 8;
const MAX_CONDITION_NODES = 64;
const MAX_REQUEST_BODY_BYTES = 4096;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUnsafePathChars(path: string): boolean {
  for (let index = 0; index < path.length; index += 1) {
    const code = path.charCodeAt(index);
    const char = path[index];
    if (code <= 0x20 || code === 0x7f || char === '?' || char === '#') return true;
  }
  return false;
}

function isPrimitive(value: unknown): value is string | number | boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function checkKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  prefix: string,
  errors: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push(`${prefix}: unknown field ${key}`);
  }
}

export function isValidRecipePath(path: string): boolean {
  if (path.length === 0 || path.length > 256) return false;
  if (path === '') return false;
  if (path.startsWith('/')) return false;
  return path.split('.').every((segment) => PATH_SEGMENT.test(segment));
}

function validateCondition(
  value: unknown,
  prefix: string,
  errors: string[],
  state = { nodes: 0 },
  depth = 0,
): void {
  if (!isPlainObject(value)) {
    errors.push(`${prefix}: condition must be an object`);
    return;
  }
  state.nodes += 1;
  if (state.nodes > MAX_CONDITION_NODES) {
    errors.push(`${prefix}: too many condition nodes`);
    return;
  }
  if (depth > MAX_CONDITION_DEPTH) {
    errors.push(`${prefix}: condition nesting too deep`);
    return;
  }
  for (const group of ['all', 'any'] as const) {
    if (group in value) {
      checkKeys(value, [group], prefix, errors);
      const items = value[group];
      if (!Array.isArray(items) || items.length === 0) {
        errors.push(`${prefix}.${group}: must be a non-empty array`);
        return;
      }
      for (const [index, item] of items.entries()) {
        validateCondition(item, `${prefix}.${group}[${index}]`, errors, state, depth + 1);
      }
      return;
    }
  }
  if ('not' in value) {
    checkKeys(value, ['not'], prefix, errors);
    validateCondition(value.not, `${prefix}.not`, errors, state, depth + 1);
    return;
  }
  checkKeys(
    value,
    ['path', 'exists', 'equals', 'notEquals', 'gt', 'gte', 'lt', 'lte'],
    prefix,
    errors,
  );
  if (typeof value.path !== 'string' || !isValidRecipePath(value.path)) {
    errors.push(`${prefix}.path: must be a valid field path`);
  }
  const operators = ['exists', 'equals', 'notEquals', 'gt', 'gte', 'lt', 'lte'].filter(
    (key) => key in value,
  );
  if (operators.length !== 1) {
    errors.push(`${prefix}: condition needs exactly one operator`);
    return;
  }
  const operator = operators[0]!;
  if (operator === 'exists') {
    if (typeof value.exists !== 'boolean') {
      errors.push(`${prefix}.exists: must be a boolean`);
    }
    return;
  }
  if (['gt', 'gte', 'lt', 'lte'].includes(operator)) {
    if (typeof value[operator] !== 'number' || !Number.isFinite(value[operator])) {
      errors.push(`${prefix}.${operator}: must be a finite number`);
    }
    return;
  }
  if (!isPrimitive(value[operator])) {
    errors.push(`${prefix}.${operator}: must be a string, number or boolean`);
  }
}

function validateExpr(
  value: unknown,
  prefix: string,
  errors: string[],
  state = { nodes: 0 },
  depth = 0,
): void {
  if (!isPlainObject(value)) {
    errors.push(`${prefix}: expression must be an object`);
    return;
  }
  state.nodes += 1;
  if (state.nodes > MAX_EXPR_NODES) {
    errors.push(`${prefix}: too many expression nodes`);
    return;
  }
  if (depth > MAX_EXPR_DEPTH) {
    errors.push(`${prefix}: expression nesting too deep`);
    return;
  }
  if ('path' in value) {
    checkKeys(value, ['path'], prefix, errors);
    if (typeof value.path !== 'string' || !isValidRecipePath(value.path)) {
      errors.push(`${prefix}.path: must be a valid field path`);
    }
    return;
  }
  if ('const' in value) {
    checkKeys(value, ['const'], prefix, errors);
    if (typeof value.const !== 'number' || !Number.isFinite(value.const)) {
      errors.push(`${prefix}.const: must be a finite number`);
    }
    return;
  }
  for (const operator of ['add', 'sub', 'mul', 'div'] as const) {
    if (operator in value) {
      checkKeys(value, [operator], prefix, errors);
      const pair = value[operator];
      if (!Array.isArray(pair) || pair.length !== 2) {
        errors.push(`${prefix}.${operator}: must be a two-item array`);
        return;
      }
      validateExpr(pair[0], `${prefix}.${operator}[0]`, errors, state, depth + 1);
      validateExpr(pair[1], `${prefix}.${operator}[1]`, errors, state, depth + 1);
      return;
    }
  }
  if ('coalesce' in value) {
    checkKeys(value, ['coalesce'], prefix, errors);
    const items = value.coalesce;
    if (!Array.isArray(items) || items.length === 0) {
      errors.push(`${prefix}.coalesce: must be a non-empty array`);
      return;
    }
    for (const [index, item] of items.entries()) {
      validateExpr(item, `${prefix}.coalesce[${index}]`, errors, state, depth + 1);
    }
    return;
  }
  errors.push(`${prefix}: unknown expression`);
}

function validateText(value: unknown, prefix: string, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`${prefix}: text expression must be an object`);
    return;
  }
  if ('const' in value) {
    checkKeys(value, ['const'], prefix, errors);
    if (typeof value.const !== 'string' || value.const.length === 0) {
      errors.push(`${prefix}.const: must be a non-empty string`);
    }
    return;
  }
  checkKeys(value, ['path', 'fallback', 'lower'], prefix, errors);
  if (typeof value.path !== 'string' || !isValidRecipePath(value.path)) {
    errors.push(`${prefix}.path: must be a valid field path`);
  }
  if ('fallback' in value && typeof value.fallback !== 'string') {
    errors.push(`${prefix}.fallback: must be a string`);
  }
  if ('lower' in value && typeof value.lower !== 'boolean') {
    errors.push(`${prefix}.lower: must be a boolean`);
  }
}

function validateSelect(value: unknown, prefix: string, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`${prefix}: select must be an object`);
    return;
  }
  checkKeys(value, ['path', 'where', 'pick', 'fallbackRoot'], prefix, errors);
  if ('path' in value && (typeof value.path !== 'string' || !isValidRecipePath(value.path))) {
    errors.push(`${prefix}.path: must be a valid field path`);
  }
  if ('pick' in value && value.pick !== 'first' && value.pick !== 'all') {
    errors.push(`${prefix}.pick: must be first or all`);
  }
  if ('fallbackRoot' in value && typeof value.fallbackRoot !== 'boolean') {
    errors.push(`${prefix}.fallbackRoot: must be a boolean`);
  }
  if ('where' in value) {
    if (!isPlainObject(value.where)) {
      errors.push(`${prefix}.where: must be an object`);
    } else {
      checkKeys(value.where, ['path', 'equals'], `${prefix}.where`, errors);
      if (typeof value.where.path !== 'string' || !isValidRecipePath(value.where.path)) {
        errors.push(`${prefix}.where.path: must be a valid field path`);
      }
      if (!isPrimitive(value.where.equals)) {
        errors.push(`${prefix}.where.equals: must be a string, number or boolean`);
      }
    }
  }
}

function validateStringMap(
  value: unknown,
  prefix: string,
  errors: string[],
  options: { headers: boolean },
): void {
  if (!isPlainObject(value)) {
    errors.push(`${prefix}: must be an object`);
    return;
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_HEADERS) {
    errors.push(`${prefix}: too many entries`);
  }
  const seen = new Set<string>();
  for (const [key, item] of entries) {
    if (typeof item !== 'string') {
      errors.push(`${prefix}.${key}: must be a string`);
      continue;
    }
    if (options.headers) {
      if (!HEADER_TOKEN.test(key)) {
        errors.push(`${prefix}.${key}: invalid header name`);
        continue;
      }
      if (RESERVED_STATIC_HEADERS.has(key.toLowerCase())) {
        errors.push(`${prefix}.${key}: reserved header`);
      }
      if (/[\r\n]/.test(item)) {
        errors.push(`${prefix}.${key}: header value must not contain CR/LF`);
      }
      const lower = key.toLowerCase();
      if (seen.has(lower)) {
        errors.push(`${prefix}.${key}: duplicate header`);
      }
      seen.add(lower);
    } else if (key.length === 0 || /[\r\n]/.test(key) || /[\r\n]/.test(item)) {
      errors.push(`${prefix}: invalid query entry`);
    }
  }
}

function validateRecipeRequest(
  value: unknown,
  prefix: string,
  errors: string[],
): void {
  if (!isPlainObject(value)) {
    errors.push(`${prefix}: request must be an object`);
    return;
  }
  checkKeys(value, ['method', 'path', 'auth', 'authHeader', 'headers', 'query', 'body'], prefix, errors);
  if (value.method !== 'GET' && value.method !== 'POST') {
    errors.push(`${prefix}.method: must be GET or POST`);
  }
  if (
    typeof value.path !== 'string' ||
    value.path.length > 512 ||
    !value.path.startsWith('/') ||
    value.path.startsWith('//') ||
    value.path.includes('\\') ||
    hasUnsafePathChars(value.path)
  ) {
    errors.push(`${prefix}.path: must be a relative path starting with a single slash`);
  }
  if (
    typeof value.auth !== 'string' ||
    !USAGE_RECIPE_AUTH_STYLES.includes(value.auth as UsageRecipeAuth)
  ) {
    errors.push(`${prefix}.auth: unknown auth style`);
  }
  const auth = value.auth as UsageRecipeAuth;
  if (auth === 'header') {
    if (typeof value.authHeader !== 'string' || !HEADER_TOKEN.test(value.authHeader)) {
      errors.push(`${prefix}.authHeader: required valid header name for header auth`);
    } else if (RESERVED_AUTH_HEADERS.has(value.authHeader.toLowerCase())) {
      errors.push(`${prefix}.authHeader: reserved header`);
    }
  } else if (value.authHeader !== undefined) {
    errors.push(`${prefix}.authHeader: only allowed with header auth`);
  }
  if (value.headers !== undefined) {
    validateStringMap(value.headers, `${prefix}.headers`, errors, { headers: true });
  }
  if (value.query !== undefined) {
    validateStringMap(value.query, `${prefix}.query`, errors, { headers: false });
  }
  if (value.body !== undefined) {
    if (!isPlainObject(value.body)) {
      errors.push(`${prefix}.body: must be an object`);
    } else if (value.method !== 'POST') {
      errors.push(`${prefix}.body: only allowed for POST`);
    } else {
      const serialized = JSON.stringify(value.body);
      if (serialized === undefined || serialized.length > MAX_REQUEST_BODY_BYTES) {
        errors.push(`${prefix}.body: too large`);
      }
    }
  }
}

function validateMatch(
  value: unknown,
  prefix: string,
  errors: string[],
): void {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${prefix}: at least one match clause is required`);
    return;
  }
  if (value.length > MAX_MATCH_CLAUSES) {
    errors.push(`${prefix}: too many match clauses`);
  }
  for (const [index, raw] of value.entries()) {
    const clausePrefix = `${prefix}[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(`${clausePrefix}: match clause must be an object`);
      continue;
    }
    checkKeys(raw, ['presetIds', 'hostPatterns', 'pathPrefixes'], clausePrefix, errors);
    const hasPreset = Array.isArray(raw.presetIds) && raw.presetIds.length > 0;
    const hasHost = Array.isArray(raw.hostPatterns) && raw.hostPatterns.length > 0;
    const hasPath = Array.isArray(raw.pathPrefixes) && raw.pathPrefixes.length > 0;
    if (!hasPreset && !hasHost && !hasPath) {
      errors.push(`${clausePrefix}: must declare presetIds, hostPatterns or pathPrefixes`);
    }
    for (const field of ['presetIds', 'hostPatterns', 'pathPrefixes'] as const) {
      if (!(field in raw)) continue;
      const list = raw[field];
      if (!Array.isArray(list) || list.length === 0) {
        errors.push(`${clausePrefix}.${field}: must be a non-empty array`);
        continue;
      }
      for (const item of list) {
        if (typeof item !== 'string' || item.length === 0) {
          errors.push(`${clausePrefix}.${field}: entries must be non-empty strings`);
          continue;
        }
        if (field === 'hostPatterns' && !HOST_PATTERN.test(item)) {
          errors.push(`${clausePrefix}.hostPatterns: invalid host ${item}`);
        }
        if (
          field === 'pathPrefixes' &&
          (!item.startsWith('/') || item.length > 256 || /[\s?#]/.test(item))
        ) {
          errors.push(`${clausePrefix}.pathPrefixes: invalid path prefix ${item}`);
        }
      }
    }
  }
}

function validateAmounts(
  value: unknown,
  prefix: string,
  errors: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${prefix}: must be an array`);
    return;
  }
  if (value.length > MAX_AMOUNTS) errors.push(`${prefix}: too many amount rules`);
  for (const [index, raw] of value.entries()) {
    const itemPrefix = `${prefix}[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(`${itemPrefix}: amount rule must be an object`);
      continue;
    }
    checkKeys(
      raw,
      ['select', 'when', 'id', 'label', 'unit', 'total', 'granted', 'toppedUp', 'used', 'preferPositive'],
      itemPrefix,
      errors,
    );
    if ('select' in raw) validateSelect(raw.select, `${itemPrefix}.select`, errors);
    if ('when' in raw) validateCondition(raw.when, `${itemPrefix}.when`, errors);
    validateText(raw.id, `${itemPrefix}.id`, errors);
    validateText(raw.label, `${itemPrefix}.label`, errors);
    validateText(raw.unit, `${itemPrefix}.unit`, errors);
    for (const field of ['total', 'granted', 'toppedUp', 'used'] as const) {
      if (field in raw) validateExpr(raw[field], `${itemPrefix}.${field}`, errors);
    }
    if ('preferPositive' in raw && typeof raw.preferPositive !== 'boolean') {
      errors.push(`${itemPrefix}.preferPositive: must be a boolean`);
    }
  }
}

function validateWindows(
  value: unknown,
  prefix: string,
  errors: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${prefix}: must be an array`);
    return;
  }
  if (value.length > MAX_WINDOWS) errors.push(`${prefix}: too many window rules`);
  for (const [index, raw] of value.entries()) {
    const itemPrefix = `${prefix}[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(`${itemPrefix}: window rule must be an object`);
      continue;
    }
    checkKeys(
      raw,
      ['id', 'label', 'select', 'when', 'usedPercent', 'resetsAt', 'rateLimitedWhen'],
      itemPrefix,
      errors,
    );
    if (typeof raw.id !== 'string' || raw.id.length === 0) {
      errors.push(`${itemPrefix}.id: is required`);
    }
    if (typeof raw.label !== 'string' || raw.label.length === 0) {
      errors.push(`${itemPrefix}.label: is required`);
    }
    if ('select' in raw) {
      validateSelect(raw.select, `${itemPrefix}.select`, errors);
      if (isPlainObject(raw.select) && raw.select.pick === 'all') {
        errors.push(`${itemPrefix}.select.pick: all is not supported for windows`);
      }
    }
    if ('when' in raw) validateCondition(raw.when, `${itemPrefix}.when`, errors);
    if (!('usedPercent' in raw)) {
      errors.push(`${itemPrefix}.usedPercent: is required`);
    } else {
      validateExpr(raw.usedPercent, `${itemPrefix}.usedPercent`, errors);
    }
    if ('resetsAt' in raw) validateExpr(raw.resetsAt, `${itemPrefix}.resetsAt`, errors);
    if ('rateLimitedWhen' in raw) {
      validateCondition(raw.rateLimitedWhen, `${itemPrefix}.rateLimitedWhen`, errors);
    }
  }
}

export function validateUsageRecipe(
  value: unknown,
  prefix = 'usage recipe',
): string[] {
  const errors: string[] = [];
  if (!isPlainObject(value)) {
    return [`${prefix}: recipe must be an object`];
  }
  const label = typeof value.recipeId === 'string' ? `${prefix} ${value.recipeId}` : prefix;
  checkKeys(
    value,
    ['recipeId', 'schemaVersion', 'label', 'match', 'request', 'checks', 'extract'],
    label,
    errors,
  );
  if (typeof value.recipeId !== 'string' || !RECIPE_ID.test(value.recipeId)) {
    errors.push(`${label}.recipeId: must be a lowercase identifier`);
  }
  if (value.schemaVersion !== USAGE_RECIPE_SCHEMA_VERSION) {
    errors.push(`${label}.schemaVersion: unsupported version ${String(value.schemaVersion)}`);
  }
  if (typeof value.label !== 'string' || value.label.length === 0) {
    errors.push(`${label}.label: is required`);
  }
  validateMatch(value.match, `${label}.match`, errors);
  validateRecipeRequest(value.request, `${label}.request`, errors);
  if ('checks' in value) {
    if (!Array.isArray(value.checks)) {
      errors.push(`${label}.checks: must be an array`);
    } else {
      if (value.checks.length > MAX_CHECKS) errors.push(`${label}.checks: too many checks`);
      for (const [index, raw] of value.checks.entries()) {
        const itemPrefix = `${label}.checks[${index}]`;
        if (!isPlainObject(raw)) {
          errors.push(`${itemPrefix}: check must be an object`);
          continue;
        }
        checkKeys(raw, ['when', 'fail'], itemPrefix, errors);
        validateCondition(raw.when, `${itemPrefix}.when`, errors);
        if (
          typeof raw.fail !== 'string' ||
          !USAGE_RECIPE_FAILURE_REASONS.includes(raw.fail as UsageReason)
        ) {
          errors.push(`${itemPrefix}.fail: unknown failure reason`);
        }
      }
    }
  }
  if (!isPlainObject(value.extract)) {
    errors.push(`${label}.extract: must be an object`);
  } else {
    const extract = value.extract;
    checkKeys(extract, ['emptyReason', 'amounts', 'windows', 'planName'], `${label}.extract`, errors);
    if (
      'emptyReason' in extract &&
      (typeof extract.emptyReason !== 'string' ||
        !USAGE_RECIPE_FAILURE_REASONS.includes(extract.emptyReason as UsageReason))
    ) {
      errors.push(`${label}.extract.emptyReason: unknown failure reason`);
    }
    const hasAmounts = Array.isArray(extract.amounts) && extract.amounts.length > 0;
    const hasWindows = Array.isArray(extract.windows) && extract.windows.length > 0;
    if (!hasAmounts && !hasWindows) {
      errors.push(`${label}.extract: amounts or windows must not be empty`);
    }
    if ('amounts' in extract) validateAmounts(extract.amounts, `${label}.extract.amounts`, errors);
    if ('windows' in extract) validateWindows(extract.windows, `${label}.extract.windows`, errors);
    if ('planName' in extract) validateText(extract.planName, `${label}.extract.planName`, errors);
  }
  try {
    const serialized = JSON.stringify(value);
    if (new TextEncoder().encode(serialized).length > USAGE_RECIPE_MAX_BYTES) {
      errors.push(`${label}: recipe exceeds ${USAGE_RECIPE_MAX_BYTES} bytes`);
    }
  } catch {
    errors.push(`${label}: recipe is not JSON serializable`);
  }
  return errors;
}

/** 校验自定义用量规则；规则复用 schema v1，但不含 recipeId/match。 */
export function validateCustomUsageRecipe(
  value: unknown,
  prefix = 'custom usage recipe',
): string[] {
  if (!isPlainObject(value)) return [`${prefix}: recipe must be an object`];
  const errors: string[] = [];
  checkKeys(value, ['schemaVersion', 'label', 'request', 'checks', 'extract'], prefix, errors);
  if (errors.length > 0) return errors;
  return validateUsageRecipe(
    {
      ...value,
      recipeId: 'custom-usage-recipe',
      match: [{ presetIds: ['custom-usage-recipe'] }],
    },
    prefix,
  );
}

export function validateUsageRecipes(value: unknown, prefix = 'usageRecipes'): string[] {
  const errors: string[] = [];
  if (!Array.isArray(value)) return [`${prefix}: must be an array`];
  const seen = new Set<string>();
  for (const [index, recipe] of value.entries()) {
    const recipeErrors = validateUsageRecipe(recipe, `${prefix}[${index}]`);
    errors.push(...recipeErrors);
    if (isPlainObject(recipe) && typeof recipe.recipeId === 'string') {
      if (seen.has(recipe.recipeId)) {
        errors.push(`${prefix}[${index}]: duplicate recipeId ${recipe.recipeId}`);
      }
      seen.add(recipe.recipeId);
    }
  }
  return errors;
}

export function isUsageRecipe(value: unknown): value is UsageRecipe {
  return validateUsageRecipe(value).length === 0;
}
