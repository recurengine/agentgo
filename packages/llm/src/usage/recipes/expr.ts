import { toEpoch } from '../helpers.js';
import type {
  UsageRecipeCondition,
  UsageRecipeExpr,
  UsageRecipeSelect,
  UsageRecipeText,
} from './types.js';

export interface PathResult {
  found: boolean;
  value: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读取字段路径；`[]` 展开数组并返回数组结果，缺失或 null 视为不存在。 */
export function readPath(root: unknown, path: string): PathResult {
  if (path.length === 0) {
    return root === undefined || root === null
      ? { found: false, value: undefined }
      : { found: true, value: root };
  }
  let current: unknown[] = [root];
  let multi = false;
  for (const segment of path.split('.')) {
    const wildcard = segment.endsWith('[]');
    const key = wildcard ? segment.slice(0, -2) : segment;
    if (wildcard) multi = true;
    const next: unknown[] = [];
    for (const item of current) {
      if (!isPlainObject(item)) continue;
      const value = item[key];
      if (wildcard) {
        if (Array.isArray(value)) next.push(...value);
      } else if (value !== undefined && value !== null) {
        next.push(value);
      }
    }
    current = next;
  }
  if (current.length === 0) return { found: false, value: undefined };
  if (multi) return { found: true, value: current };
  const value = current[0];
  return value === undefined || value === null
    ? { found: false, value: undefined }
    : { found: true, value };
}

function primitiveEquals(actual: unknown, expected: string | number | boolean): boolean {
  if (typeof actual === typeof expected) return actual === expected;
  if (
    (typeof actual === 'number' || typeof actual === 'string') &&
    (typeof expected === 'number' || typeof expected === 'string')
  ) {
    if (typeof actual === 'string' && actual.trim().length === 0) return false;
    if (typeof expected === 'string' && expected.trim().length === 0) return false;
    const left = Number(actual);
    const right = Number(expected);
    return Number.isFinite(left) && Number.isFinite(right) && left === right;
  }
  return false;
}

export function evaluateCondition(context: unknown, condition: UsageRecipeCondition): boolean {
  if ('all' in condition) return condition.all.every((item) => evaluateCondition(context, item));
  if ('any' in condition) return condition.any.some((item) => evaluateCondition(context, item));
  if ('not' in condition) return !evaluateCondition(context, condition.not);
  const result = readPath(context, condition.path);
  if ('exists' in condition) return condition.exists === result.found;
  if (!result.found) {
    return 'notEquals' in condition;
  }
  if ('equals' in condition) return primitiveEquals(result.value, condition.equals);
  if ('notEquals' in condition) return !primitiveEquals(result.value, condition.notEquals);
  const numeric = toFiniteNumber(result.value);
  if (numeric === null) return false;
  if ('gt' in condition) return numeric > condition.gt;
  if ('gte' in condition) return numeric >= condition.gte;
  if ('lt' in condition) return numeric < condition.lt;
  if ('lte' in condition) return numeric <= condition.lte;
  return false;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function resolveSelect(root: unknown, select: UsageRecipeSelect | undefined): unknown[] {
  let value: unknown;
  if (select?.path !== undefined) {
    const result = readPath(root, select.path);
    if (result.found) value = result.value;
    else if (select.fallbackRoot === true) value = root;
    else return [];
  } else {
    value = root;
  }
  if (value === undefined || value === null) return [];
  let items = Array.isArray(value) ? [...value] : [value];
  if (select?.where !== undefined) {
    const where = select.where;
    items = items.filter((item) => {
      const result = readPath(item, where.path);
      return result.found && primitiveEquals(result.value, where.equals);
    });
  }
  if (select?.pick === 'all') return items.filter((item) => item !== undefined && item !== null);
  const first = items[0];
  return first === undefined || first === null ? [] : [first];
}

export function evaluateText(context: unknown, text: UsageRecipeText): string | null {
  if ('const' in text) return text.const;
  const result = readPath(context, text.path);
  let value: string | null = null;
  if (result.found) {
    const raw = result.value;
    if (typeof raw === 'string') value = raw.length === 0 ? null : raw;
    else if (typeof raw === 'number' && Number.isFinite(raw)) value = String(raw);
  }
  if (value === null) value = text.fallback ?? null;
  if (value === null) return null;
  return text.lower === true ? value.toLowerCase() : value;
}

export function evaluateNumeric(
  context: unknown,
  expr: UsageRecipeExpr,
): string | number | null {
  if ('path' in expr) {
    const result = readPath(context, expr.path);
    if (!result.found) return null;
    const raw = result.value;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw === 'string' && raw.trim().length > 0 && Number.isFinite(Number(raw))) {
      return raw.trim();
    }
    return null;
  }
  if ('const' in expr) return expr.const;
  if ('coalesce' in expr) {
    for (const item of expr.coalesce) {
      const value = evaluateNumeric(context, item);
      if (value !== null) return value;
    }
    return null;
  }
  let operator: 'add' | 'sub' | 'mul' | 'div';
  let pair: [UsageRecipeExpr, UsageRecipeExpr];
  if ('add' in expr) {
    operator = 'add';
    pair = expr.add;
  } else if ('sub' in expr) {
    operator = 'sub';
    pair = expr.sub;
  } else if ('mul' in expr) {
    operator = 'mul';
    pair = expr.mul;
  } else {
    operator = 'div';
    pair = expr.div;
  }
  const leftRaw = evaluateNumeric(context, pair[0]);
  const rightRaw = evaluateNumeric(context, pair[1]);
  const left = toFiniteNumber(leftRaw);
  const right = toFiniteNumber(rightRaw);
  if (left === null || right === null) return null;
  let value: number;
  if (operator === 'add') value = left + right;
  else if (operator === 'sub') value = left - right;
  else if (operator === 'mul') value = left * right;
  else {
    if (right === 0) return null;
    value = left / right;
  }
  return Number.isFinite(value) ? value : null;
}

export function evaluateRaw(context: unknown, expr: UsageRecipeExpr): unknown {
  if ('path' in expr) {
    const result = readPath(context, expr.path);
    return result.found ? result.value : undefined;
  }
  if ('const' in expr) return expr.const;
  return evaluateNumeric(context, expr);
}

export function formatNumeric(value: string | number): string {
  return typeof value === 'number' ? String(value) : value;
}

export function epochValue(context: unknown, expr: UsageRecipeExpr): number | undefined {
  return toEpoch(evaluateRaw(context, expr));
}
