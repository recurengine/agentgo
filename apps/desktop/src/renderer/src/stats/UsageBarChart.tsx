import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';
import { formatNumber, type Messages } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../lib/i18n.js';
import { formatTokenCount } from '@agentgo/core/transcript';
import { bucketStart, chartAxisLabel, nextBucketStart, type StatsGranularity } from '@agentgo/core/usage-stats';

export type ChartMode = 'tokens' | 'requests';

export interface ChartBucket {
  start: number;
  inputCachedTokens: number;
  inputUncachedTokens: number;
  outputTokens: number;
  turnCount: number;
  modelRequestCount: number;
}

interface ChartRow extends ChartBucket {
  label: string;
}

export interface ChartSeries {
  key: keyof ChartBucket;
  name: string;
  color: string;
}

const TOKEN_DEFS = [
  { key: 'inputCachedTokens', nameKey: 'inputCached', color: 'var(--viz-1)' },
  { key: 'inputUncachedTokens', nameKey: 'inputUncached', color: 'var(--viz-2)' },
  { key: 'outputTokens', nameKey: 'output', color: 'var(--viz-3)' },
] as const;

const REQUEST_DEFS = [
  { key: 'turnCount', nameKey: 'turns', color: 'var(--viz-1)' },
  { key: 'modelRequestCount', nameKey: 'requests', color: 'var(--viz-2)' },
] as const;

export function tokenSeries(m: Messages): readonly ChartSeries[] {
  return TOKEN_DEFS.map((item) => ({
    key: item.key,
    name: m.stats.series[item.nameKey],
    color: item.color,
  }));
}

export function requestSeries(m: Messages): readonly ChartSeries[] {
  return REQUEST_DEFS.map((item) => ({
    key: item.key,
    name: m.stats.series[item.nameKey],
    color: item.color,
  }));
}

function StatsTooltip({
  active,
  payload,
  label,
  series,
}: TooltipContentProps & { series: readonly ChartSeries[] }) {
  const language = useLanguage();
  if (active !== true || payload === undefined || payload.length === 0) return null;
  return (
    <div className="stats-tooltip">
      <div className="stats-tooltip-label">{String(label ?? '')}</div>
      {series.map((item) => {
        const entry = payload.find((candidate) => candidate.dataKey === item.key);
        return (
          <div className="stats-tooltip-row" key={item.key}>
            <strong>{formatNumber(Number(entry?.value ?? 0), language)}</strong>
            <span className="stats-tooltip-name">
              <i style={{ background: item.color }} aria-hidden="true" />
              {item.name}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function UsageBarChart({
  from,
  to,
  granularity,
  buckets,
  mode,
  showModelRequests,
}: {
  from: number;
  to: number;
  granularity: StatsGranularity;
  buckets: readonly ChartBucket[];
  mode: ChartMode;
  showModelRequests: boolean;
}): React.ReactElement {
  const m = useMessages();
  const rows = useMemo<ChartRow[]>(() => {
    const byStart = new Map(buckets.map((bucket) => [bucket.start, bucket]));
    const result: ChartRow[] = [];
    let cursor = bucketStart(from, granularity);
    while (cursor < to && result.length <= 400) {
      const bucket = byStart.get(cursor);
      result.push({
        start: cursor,
        label: chartAxisLabel(cursor, granularity, from, to),
        inputCachedTokens: bucket?.inputCachedTokens ?? 0,
        inputUncachedTokens: bucket?.inputUncachedTokens ?? 0,
        outputTokens: bucket?.outputTokens ?? 0,
        turnCount: bucket?.turnCount ?? 0,
        modelRequestCount: showModelRequests ? (bucket?.modelRequestCount ?? 0) : 0,
      });
      const next = nextBucketStart(cursor, granularity);
      if (next <= cursor) break;
      cursor = next;
    }
    return result;
  }, [from, to, granularity, buckets, showModelRequests]);

  const requestMode = mode === 'requests';
  const series = requestMode
    ? requestSeries(m).filter((item) => item.key !== 'modelRequestCount' || showModelRequests)
    : tokenSeries(m);
  const renderTooltip = (props: TooltipContentProps) => (
    <StatsTooltip {...props} series={series} />
  );

  return (
    <div className="stats-chart" data-testid="usage-chart">
      <ResponsiveContainer width="100%" height={280}>
        <BarChart
          data={rows}
          margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
          barGap={2}
          barCategoryGap="12%"
          accessibilityLayer
        >
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="0" />
          <XAxis
            dataKey="label"
            tick={{ fill: 'var(--text-3)', fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: 'var(--border-strong)' }}
            interval="preserveStartEnd"
            minTickGap={24}
          />
          <YAxis
            width={52}
            tick={{ fill: 'var(--text-3)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value: number) => formatTokenCount(Number(value))}
          />
          <Tooltip
            content={renderTooltip}
            cursor={{ fill: 'var(--surface-2)', opacity: 0.5 }}
          />
          {requestMode ? (
            <>
              <Bar
                dataKey="turnCount"
                name={m.stats.series.turns}
                fill="var(--viz-1)"
                maxBarSize={24}
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              />
              {showModelRequests && (
                <Bar
                  dataKey="modelRequestCount"
                  name={m.stats.series.requests}
                  fill="var(--viz-2)"
                  maxBarSize={24}
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
              )}
            </>
          ) : (
            <>
              <Bar
                dataKey="inputCachedTokens"
                name={m.stats.series.inputCached}
                stackId="tokens"
                fill="var(--viz-1)"
                maxBarSize={24}
                stroke="var(--surface)"
                strokeWidth={2}
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              />
              <Bar
                dataKey="inputUncachedTokens"
                name={m.stats.series.inputUncached}
                stackId="tokens"
                fill="var(--viz-2)"
                maxBarSize={24}
                stroke="var(--surface)"
                strokeWidth={2}
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              />
              <Bar
                dataKey="outputTokens"
                name={m.stats.series.output}
                stackId="tokens"
                fill="var(--viz-3)"
                maxBarSize={24}
                stroke="var(--surface)"
                strokeWidth={2}
                radius={[4, 4, 0, 0]}
                isAnimationActive={false}
              />
            </>
          )}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
