import {
  availableReport,
  UsageFailure,
  type UsageAdapter,
  type UsageAmount,
  type UsageQueryContext,
  type UsageReport,
  type UsageWindow,
} from '../types.js';
import {
  clampPercent,
  ensureOk,
  originOf,
  parseJsonObject,
  requireKey,
} from '../helpers.js';
import {
  epochValue,
  evaluateCondition,
  evaluateNumeric,
  evaluateText,
  formatNumeric,
  resolveSelect,
} from './expr.js';
import type { UsageRecipe, UsageRecipeAuth } from './types.js';

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasUnsafePathChars(path: string): boolean {
  for (let index = 0; index < path.length; index += 1) {
    const code = path.charCodeAt(index);
    const char = path[index];
    if (code <= 0x20 || code === 0x7f || char === '?' || char === '#') return true;
  }
  return false;
}

function toFiniteNumber(value: unknown): number | null {
  if (isFiniteNumber(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) delete headers[key];
  }
  headers[name] = value;
}

function authHeaderFor(
  recipe: UsageRecipe,
  apiKey: string,
): Record<string, string> {
  const auth: UsageRecipeAuth = recipe.request.auth;
  if (auth === 'none') return {};
  if (auth === 'bearer') return { authorization: `Bearer ${apiKey}` };
  if (auth === 'raw') return { authorization: apiKey };
  if (auth === 'x-api-key') return { 'x-api-key': apiKey };
  if (auth === 'x-goog-api-key') return { 'x-goog-api-key': apiKey };
  const header = recipe.request.authHeader;
  if (header === undefined || header.length === 0) {
    throw new UsageFailure('unsupported_provider', 'recipe auth header is missing');
  }
  return { [header]: apiKey };
}

function recipeUrl(recipe: UsageRecipe, ctx: UsageQueryContext): URL {
  const origin = originOf(ctx.baseUrl);
  const path = recipe.request.path;
  if (
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\') ||
    hasUnsafePathChars(path)
  ) {
    throw new UsageFailure('unsupported_provider', 'recipe request path is unsafe');
  }
  let url: URL;
  try {
    url = new URL(path, `${origin}/`);
  } catch {
    throw new UsageFailure('unsupported_provider', 'recipe request url is invalid');
  }
  if (url.origin !== origin) {
    throw new UsageFailure('unsupported_provider', 'recipe request crosses origin');
  }
  for (const [key, value] of Object.entries(recipe.request.query ?? {})) {
    url.searchParams.set(key, value);
  }
  if (url.origin !== origin) {
    throw new UsageFailure('unsupported_provider', 'recipe request crosses origin');
  }
  return url;
}

function missingReason(recipe: UsageRecipe): NonNullable<UsageReport['reason']> {
  return recipe.extract.emptyReason ?? 'malformed_response';
}

export async function executeUsageRecipe(
  recipe: UsageRecipe,
  ctx: UsageQueryContext,
  http: Parameters<UsageAdapter['query']>[1],
): Promise<UsageReport> {
  if (recipe.request.auth !== 'none') requireKey(ctx.apiKey);
  const url = recipeUrl(recipe, ctx);
  const headers: Record<string, string> = { ...(recipe.request.headers ?? {}) };
  const hasAccept = Object.keys(headers).some((key) => key.toLowerCase() === 'accept');
  if (!hasAccept) setHeader(headers, 'accept', 'application/json');
  for (const [key, value] of Object.entries(authHeaderFor(recipe, ctx.apiKey))) {
    setHeader(headers, key, value);
  }
  const body =
    recipe.request.method === 'POST' && recipe.request.body !== undefined
      ? JSON.stringify(recipe.request.body)
      : undefined;
  if (body !== undefined && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
    setHeader(headers, 'content-type', 'application/json');
  }
  const response = await http({
    url: url.toString(),
    method: recipe.request.method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
  ensureOk(response);
  const root = parseJsonObject(response.text);

  for (const check of recipe.checks ?? []) {
    if (evaluateCondition(root, check.when)) {
      throw new UsageFailure(check.fail);
    }
  }

  const emptyReason = missingReason(recipe);
  const amounts: UsageAmount[] = [];
  for (const rule of recipe.extract.amounts ?? []) {
    const ruleAmounts: UsageAmount[] = [];
    for (const item of resolveSelect(root, rule.select)) {
      if (rule.when !== undefined && !evaluateCondition(item, rule.when)) continue;
      const id = evaluateText(item, rule.id);
      const label = evaluateText(item, rule.label);
      const unit = evaluateText(item, rule.unit);
      if (id === null || label === null || unit === null) throw new UsageFailure('malformed_response');
      let total: string | undefined;
      if (rule.total !== undefined) {
        const value = evaluateNumeric(item, rule.total);
        if (value === null) throw new UsageFailure('malformed_response');
        total = formatNumeric(value);
      }
      const optional = (expr: typeof rule.granted): string | undefined => {
        if (expr === undefined) return undefined;
        const value = evaluateNumeric(item, expr);
        return value === null ? undefined : formatNumeric(value);
      };
      const granted = optional(rule.granted);
      const toppedUp = optional(rule.toppedUp);
      const used = optional(rule.used);
      ruleAmounts.push({
        id,
        label,
        unit,
        ...(total === undefined ? {} : { total }),
        ...(granted === undefined ? {} : { granted }),
        ...(toppedUp === undefined ? {} : { toppedUp }),
        ...(used === undefined ? {} : { used }),
      });
    }
    if (rule.preferPositive === true) {
      const anyPositive = ruleAmounts.some((item) => Number(item.total ?? '0') > 0);
      const visible = anyPositive
        ? ruleAmounts.filter((item) => Number(item.total ?? '0') > 0)
        : ruleAmounts;
      amounts.push(...visible);
    } else {
      amounts.push(...ruleAmounts);
    }
  }
  const windows: UsageWindow[] = [];
  for (const rule of recipe.extract.windows ?? []) {
    const selected = resolveSelect(root, rule.select)[0];
    if (selected === undefined) continue;
    if (rule.when !== undefined && !evaluateCondition(selected, rule.when)) continue;
    const usedRaw = evaluateNumeric(selected, rule.usedPercent);
    const usedValue = toFiniteNumber(usedRaw);
    if (usedValue === null) continue;
    const resetsAt = rule.resetsAt === undefined ? undefined : epochValue(selected, rule.resetsAt);
    const status =
      rule.rateLimitedWhen !== undefined && evaluateCondition(selected, rule.rateLimitedWhen)
        ? 'rate_limited'
        : 'ok';
    windows.push({
      id: rule.id,
      label: rule.label,
      usedPercent: clampPercent(usedValue),
      status,
      ...(resetsAt === undefined ? {} : { resetsAt }),
    });
  }
  const hasExtractRules =
    (recipe.extract.amounts?.length ?? 0) > 0 || (recipe.extract.windows?.length ?? 0) > 0;
  if (hasExtractRules && amounts.length === 0 && windows.length === 0) {
    throw new UsageFailure(emptyReason);
  }

  const planName =
    recipe.extract.planName === undefined
      ? null
      : evaluateText(root, recipe.extract.planName);
  return availableReport({
    amounts,
    windows,
    ...(planName === null ? {} : { planName }),
  });
}

export function createRecipeAdapter(recipe: UsageRecipe): UsageAdapter {
  return {
    id: recipe.recipeId,
    label: recipe.label,
    usesBaseUrl: true,
    query: (ctx, http) => executeUsageRecipe(recipe, ctx, http),
  };
}
