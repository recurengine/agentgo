/** Normalized token usage shared by providers, Daemon, and clients. */
export interface TokenUsage {
  /** Total input tokens, including tokens served from cache. */
  inputTokens?: number;
  /** Subset of inputTokens served from cache (cache hits). */
  cachedInputTokens?: number;
  /** Output tokens. */
  outputTokens?: number;
  /** Observable model responses represented by this usage. */
  requestCount?: number;
}

export type UsageGranularity = 'month' | 'day' | 'hour';

export const MAX_USAGE_BUCKETS = 5000;

/** Default maximum age of usage statistics data; 0 means keep forever. */
export const DEFAULT_USAGE_RETENTION_MONTHS: RetentionMonths = 0;

/** Default maximum age of idle sessions in the local database; 0 means forever. */
export const DEFAULT_SESSION_RETENTION_MONTHS: RetentionMonths = 0;

/** Selectable retention periods in months; 0 means keep forever. */
export const RETENTION_MONTH_OPTIONS = [1, 3, 6, 12] as const;

export type RetentionMonths = 0 | (typeof RETENTION_MONTH_OPTIONS)[number];

/** Whether `value` is one of the supported retention periods (0 = forever). */
export function isRetentionMonths(value: unknown): value is RetentionMonths {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    (value === 0 || (RETENTION_MONTH_OPTIONS as readonly number[]).includes(value))
  );
}

/**
 * Exclusive cutoff for retention: records older than this are removed.
 * Calendar months are subtracted in local time, clamping the day to the target
 * month's last day. Returns null for permanent retention (0 months).
 */
export function retentionCutoff(
  now: number,
  months: RetentionMonths,
): number | null {
  if (months === 0) return null;
  const nowDate = new Date(now);
  const targetMonth = nowDate.getMonth() - months;
  const lastDay = new Date(nowDate.getFullYear(), targetMonth + 1, 0).getDate();
  return new Date(
    nowDate.getFullYear(),
    targetMonth,
    Math.min(nowDate.getDate(), lastDay),
    nowDate.getHours(),
    nowDate.getMinutes(),
    nowDate.getSeconds(),
    nowDate.getMilliseconds(),
  ).getTime();
}

export interface UsageStatTurn {
  turnId: string;
  createdAt: number;
  agentId: string;
  providerId: string;
  modelId: string;
}

export interface UsageStatRecord {
  turnId: string;
  createdAt: number;
  agentId: string;
  providerId: string;
  modelId: string;
  usage: TokenUsage;
}

export interface UsageStatsQuery {
  from: number;
  to: number;
  granularity: UsageGranularity;
  agentIds?: readonly string[];
  providerIds?: readonly string[];
  modelIds?: readonly string[];
}

export interface UsageStatsBucket {
  start: number;
  inputCachedTokens: number;
  inputUncachedTokens: number;
  outputTokens: number;
  turnCount: number;
  modelRequestCount: number;
}

export interface UsageStatsTotals {
  inputCachedTokens: number;
  inputUncachedTokens: number;
  outputTokens: number;
  turnCount: number;
  modelRequestCount: number;
  turnsWithUsage: number;
}

export interface UsageStatsFacets {
  agentIds: string[];
  providerIds: string[];
  modelIds: string[];
}

export interface UsageStatsResult {
  buckets: UsageStatsBucket[];
  totals: UsageStatsTotals;
  facets: UsageStatsFacets;
}

/** Add usage fields additively, preserving “missing” as undefined. */
export function addTokenUsage(total: TokenUsage, delta: TokenUsage): TokenUsage {
  const next: TokenUsage = { ...total };
  if (total.inputTokens !== undefined || delta.inputTokens !== undefined) {
    next.inputTokens = (total.inputTokens ?? 0) + (delta.inputTokens ?? 0);
  }
  if (total.cachedInputTokens !== undefined || delta.cachedInputTokens !== undefined) {
    next.cachedInputTokens = (total.cachedInputTokens ?? 0) + (delta.cachedInputTokens ?? 0);
  }
  if (total.outputTokens !== undefined || delta.outputTokens !== undefined) {
    next.outputTokens = (total.outputTokens ?? 0) + (delta.outputTokens ?? 0);
  }
  if (total.requestCount !== undefined || delta.requestCount !== undefined) {
    next.requestCount = (total.requestCount ?? 0) + (delta.requestCount ?? 0);
  }
  return next;
}

/** Clamp a single record to consistent, non-negative token counts. */
export function tokenCounts(usage: TokenUsage): {
  inputCachedTokens: number;
  inputUncachedTokens: number;
  outputTokens: number;
  modelRequestCount: number;
} {
  const input = Math.max(0, usage.inputTokens ?? 0);
  const cached = Math.min(Math.max(0, usage.cachedInputTokens ?? 0), input);
  return {
    inputCachedTokens: cached,
    inputUncachedTokens: input - cached,
    outputTokens: Math.max(0, usage.outputTokens ?? 0),
    modelRequestCount: Math.max(0, usage.requestCount ?? 1),
  };
}

/** Start of the local calendar bucket containing `ms`. */
export function bucketStart(ms: number, granularity: UsageGranularity): number {
  const date = new Date(ms);
  switch (granularity) {
    case 'month':
      return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
    case 'day':
      return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    case 'hour':
      return new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        date.getHours(),
      ).getTime();
  }
}

/** Start of the next local calendar bucket. */
export function nextBucketStart(start: number, granularity: UsageGranularity): number {
  const date = new Date(start);
  switch (granularity) {
    case 'month':
      date.setMonth(date.getMonth() + 1, 1);
      return date.getTime();
    case 'day':
      date.setDate(date.getDate() + 1);
      return date.getTime();
    case 'hour':
      date.setHours(date.getHours() + 1);
      return date.getTime();
  }
}

/** Number of local calendar buckets intersecting [from, to). */
export function countUsageBuckets(
  from: number,
  to: number,
  granularity: UsageGranularity,
): number {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  let count = 0;
  let cursor = bucketStart(from, granularity);
  while (cursor < to) {
    count += 1;
    if (count > MAX_USAGE_BUCKETS) return count;
    cursor = nextBucketStart(cursor, granularity);
  }
  return count;
}

/** Longest range still shown with hourly buckets (local calendar days). */
export const HOUR_GRANULARITY_MAX_DAYS = 3;

/** Longest range still shown with daily buckets (local calendar days). */
export const DAY_GRANULARITY_MAX_DAYS = 90;

/**
 * Pick a chart-friendly granularity for a local-calendar range: up to 3 days
 * use hours, up to 90 use days, longer ranges use months. Invalid or empty
 * ranges fall back to hours.
 */
export function adaptiveGranularity(
  from: number,
  to: number,
): UsageGranularity {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    return 'hour';
  }
  const days = countUsageBuckets(from, to, 'day');
  if (days <= HOUR_GRANULARITY_MAX_DAYS) return 'hour';
  if (days <= DAY_GRANULARITY_MAX_DAYS) return 'day';
  return 'month';
}

function inRange(ms: number, from: number, to: number): boolean {
  return ms >= from && ms < to;
}

function matches(
  dimensions: { agentId: string; providerId: string; modelId: string },
  query: UsageStatsQuery,
): boolean {
  if (query.agentIds !== undefined && query.agentIds.length > 0) {
    if (!query.agentIds.includes(dimensions.agentId)) return false;
  }
  if (query.providerIds !== undefined && query.providerIds.length > 0) {
    if (!query.providerIds.includes(dimensions.providerId)) return false;
  }
  if (query.modelIds !== undefined && query.modelIds.length > 0) {
    if (!query.modelIds.includes(dimensions.modelId)) return false;
  }
  return true;
}

function pushUnique(target: Set<string>, value: string): void {
  if (value.length > 0) target.add(value);
}

/**
 * Aggregate turn counts (by turn start) and token/request usage (by response
 * time) into sparse local-calendar buckets.
 */
export function aggregateUsageStats(
  input: { turns: readonly UsageStatTurn[]; usages: readonly UsageStatRecord[] },
  query: UsageStatsQuery,
): UsageStatsResult {
  const { from, to, granularity } = query;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    throw new RangeError('invalid usage statistics range');
  }

  const turnFacets = { agentIds: new Set<string>(), providerIds: new Set<string>(), modelIds: new Set<string>() };
  const usageFacets = {
    agentIds: new Set<string>(),
    providerIds: new Set<string>(),
    modelIds: new Set<string>(),
  };

  const turns: UsageStatTurn[] = [];
  for (const turn of input.turns) {
    if (!inRange(turn.createdAt, from, to)) continue;
    pushUnique(turnFacets.agentIds, turn.agentId);
    pushUnique(turnFacets.providerIds, turn.providerId);
    pushUnique(turnFacets.modelIds, turn.modelId);
    if (matches(turn, query)) turns.push(turn);
  }

  const usages: UsageStatRecord[] = [];
  for (const record of input.usages) {
    if (!inRange(record.createdAt, from, to)) continue;
    pushUnique(usageFacets.agentIds, record.agentId);
    pushUnique(usageFacets.providerIds, record.providerId);
    pushUnique(usageFacets.modelIds, record.modelId);
    if (matches(record, query)) usages.push(record);
  }

  const buckets = new Map<number, UsageStatsBucket>();
  const bucketFor = (ms: number): UsageStatsBucket => {
    const start = bucketStart(ms, granularity);
    let bucket = buckets.get(start);
    if (bucket === undefined) {
      bucket = {
        start,
        inputCachedTokens: 0,
        inputUncachedTokens: 0,
        outputTokens: 0,
        turnCount: 0,
        modelRequestCount: 0,
      };
      buckets.set(start, bucket);
    }
    return bucket;
  };

  const totals: UsageStatsTotals = {
    inputCachedTokens: 0,
    inputUncachedTokens: 0,
    outputTokens: 0,
    turnCount: 0,
    modelRequestCount: 0,
    turnsWithUsage: 0,
  };
  const turnsWithUsage = new Set<string>();

  for (const turn of turns) {
    bucketFor(turn.createdAt).turnCount += 1;
    totals.turnCount += 1;
  }

  for (const record of usages) {
    const counts = tokenCounts(record.usage);
    const bucket = bucketFor(record.createdAt);
    bucket.inputCachedTokens += counts.inputCachedTokens;
    bucket.inputUncachedTokens += counts.inputUncachedTokens;
    bucket.outputTokens += counts.outputTokens;
    bucket.modelRequestCount += counts.modelRequestCount;
    totals.inputCachedTokens += counts.inputCachedTokens;
    totals.inputUncachedTokens += counts.inputUncachedTokens;
    totals.outputTokens += counts.outputTokens;
    totals.modelRequestCount += counts.modelRequestCount;
    turnsWithUsage.add(record.turnId);
  }
  totals.turnsWithUsage = turnsWithUsage.size;

  const union = (a: Set<string>, b: Set<string>): string[] => [...new Set([...a, ...b])].sort();
  return {
    buckets: [...buckets.values()].sort((a, b) => a.start - b.start),
    totals,
    facets: {
      agentIds: union(turnFacets.agentIds, usageFacets.agentIds),
      providerIds: union(turnFacets.providerIds, usageFacets.providerIds),
      modelIds: union(turnFacets.modelIds, usageFacets.modelIds),
    },
  };
}

export * from './range.js';
