import {
  MAX_USAGE_BUCKETS,
  aggregateUsageStats,
  countUsageBuckets,
  type UsageGranularity,
  type UsageStatRecord,
  type UsageStatTurn,
  type UsageStatsBucket,
  type UsageStatsTotals,
} from '@agentgo/core/usage-stats';
import { DaemonError } from '../errors.js';
import { TurnRepository, UsageRepository, type DaemonDatabase } from '../store/index.js';

export interface UsageStatsQuery {
  from: number;
  to: number;
  granularity: UsageGranularity;
  agentIds: readonly string[];
  providerIds: readonly string[];
  modelIds: readonly string[];
}

export interface UsageFacet {
  id: string;
  name: string;
}

export interface UsageStatsReply {
  buckets: UsageStatsBucket[];
  totals: UsageStatsTotals;
  agents: UsageFacet[];
  providers: UsageFacet[];
  models: UsageFacet[];
}

export interface UsageStatsServiceOptions {
  db: DaemonDatabase;
  agentName: (agentId: string) => string;
  providerName: (providerId: string) => string;
}

function nonEmpty(values: readonly string[]): string[] {
  return values.filter((value) => value.length > 0);
}

export class UsageStatsService {
  private readonly turns: TurnRepository;
  private readonly usages: UsageRepository;

  constructor(private readonly options: UsageStatsServiceOptions) {
    this.turns = new TurnRepository(options.db);
    this.usages = new UsageRepository(options.db);
  }

  query(input: UsageStatsQuery): UsageStatsReply {
    if (
      !Number.isSafeInteger(input.from) ||
      !Number.isSafeInteger(input.to) ||
      input.to <= input.from
    ) {
      throw new DaemonError('invalid_argument', 'invalid usage statistics range');
    }
    if (countUsageBuckets(input.from, input.to, input.granularity) > MAX_USAGE_BUCKETS) {
      throw new DaemonError(
        'invalid_argument',
        `usage statistics range exceeds ${MAX_USAGE_BUCKETS} buckets`,
      );
    }

    const turns: UsageStatTurn[] = this.turns
      .listBetween(input.from, input.to)
      .map((turn) => ({
        turnId: turn.id,
        createdAt: turn.createdAt,
        agentId: turn.agentId,
        providerId: turn.snapshot?.modelRef.providerId ?? '',
        modelId: turn.snapshot?.modelRef.modelId ?? '',
      }));
    const usages: UsageStatRecord[] = this.usages
      .listBetween(input.from, input.to)
      .map((record) => ({
        turnId: record.turnId,
        createdAt: record.createdAt,
        agentId: record.agentId,
        providerId: record.providerId,
        modelId: record.modelId,
        usage: {
          inputTokens: record.inputTokens,
          cachedInputTokens: record.cachedInputTokens,
          outputTokens: record.outputTokens,
          requestCount: record.requestCount,
        },
      }));

    const result = aggregateUsageStats(
      { turns, usages },
      {
        from: input.from,
        to: input.to,
        granularity: input.granularity,
        agentIds: nonEmpty(input.agentIds),
        providerIds: nonEmpty(input.providerIds),
        modelIds: nonEmpty(input.modelIds),
      },
    );

    return {
      buckets: result.buckets,
      totals: result.totals,
      agents: result.facets.agentIds.map((id) => ({ id, name: this.options.agentName(id) })),
      providers: result.facets.providerIds.map((id) => ({
        id,
        name: this.options.providerName(id),
      })),
      models: result.facets.modelIds.map((id) => ({ id, name: id })),
    };
  }
}
