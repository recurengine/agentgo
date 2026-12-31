import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { fillTemplate, formatNumber } from '@agentgo/i18n';
import { formatTokenCount } from '@agentgo/core/transcript';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import type { MobileUsageBucket } from '@agentgo/core/mobile';
import {
  bucketStart,
  chartAxisLabel,
  nextBucketStart,
  type StatsGranularity,
} from '@agentgo/core/usage-stats';
import { useTheme } from '../../ui/theme.js';

export type ChartMode = 'tokens' | 'requests';

interface ChartSeries {
  key: 'inputCachedTokens' | 'inputUncachedTokens' | 'outputTokens' | 'turnCount' | 'modelRequestCount';
  name: string;
  tone: 'viz1' | 'viz2' | 'viz3';
}

const TOKEN_DEFS = [
  { key: 'inputCachedTokens', nameKey: 'inputCached', tone: 'viz1' },
  { key: 'inputUncachedTokens', nameKey: 'inputUncached', tone: 'viz2' },
  { key: 'outputTokens', nameKey: 'output', tone: 'viz3' },
] as const;

const REQUEST_DEFS = [
  { key: 'turnCount', nameKey: 'turns', tone: 'viz1' },
  { key: 'modelRequestCount', nameKey: 'requests', tone: 'viz2' },
] as const;

const CHART_HEIGHT = 170;
const Y_AXIS_WIDTH = 30;

interface ChartRow extends MobileUsageBucket {
  label: string;
}

export interface UsageBarChartProps {
  from: number;
  to: number;
  granularity: StatsGranularity;
  buckets: readonly MobileUsageBucket[];
  mode: ChartMode;
  showModelRequests: boolean;
}

export function UsageBarChart({
  from,
  to,
  granularity,
  buckets,
  mode,
  showModelRequests,
}: UsageBarChartProps): React.ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.stats;
  const tokenSeries: ChartSeries[] = TOKEN_DEFS.map((item) => ({
    key: item.key,
    name: m.stats.series[item.nameKey],
    tone: item.tone,
  }));
  const requestSeries: ChartSeries[] = REQUEST_DEFS.filter(
    (item) => item.key !== 'modelRequestCount' || showModelRequests,
  ).map((item) => ({
    key: item.key,
    name: m.stats.series[item.nameKey],
    tone: item.tone,
  }));

  const rows = useMemo<ChartRow[]>(() => {
    const byStart = new Map(buckets.map((bucket) => [bucket.start, bucket]));
    const result: ChartRow[] = [];
    let cursor = bucketStart(from, granularity);
    while (cursor < to && result.length < 400) {
      const bucket = byStart.get(cursor);
      result.push({
        start: cursor,
        inputCachedTokens: bucket?.inputCachedTokens ?? 0,
        inputUncachedTokens: bucket?.inputUncachedTokens ?? 0,
        outputTokens: bucket?.outputTokens ?? 0,
        turnCount: bucket?.turnCount ?? 0,
        modelRequestCount: showModelRequests ? (bucket?.modelRequestCount ?? 0) : 0,
        label: chartAxisLabel(cursor, granularity, from, to),
      });
      const next = nextBucketStart(cursor, granularity);
      if (next <= cursor) break;
      cursor = next;
    }
    return result;
  }, [buckets, from, granularity, showModelRequests, to]);

  const series = mode === 'tokens' ? tokenSeries : requestSeries;
  // Stacked token bars share one column, so the column total sets the scale;
  // side-by-side request bars are compared individually instead.
  const max = Math.max(
    1,
    ...rows.map((row) =>
      mode === 'tokens'
        ? row.inputCachedTokens + row.inputUncachedTokens + row.outputTokens
        : Math.max(...series.map((item) => row[item.key])),
    ),
  );
  const [plotWidth, setPlotWidth] = useState(0);
  const barsWidth = Math.max(0, plotWidth - Y_AXIS_WIDTH);
  const columnWidth = barsWidth > 0 ? barsWidth / rows.length : 0;
  // Estimate the widest tick label so labels can adapt to the bucket count.
  const labelWidth = (text: string) => Math.ceil(text.length * 5.4) + 4;
  const maxLabelWidth = rows.reduce((widest, row) => Math.max(widest, labelWidth(row.label)), 0);
  // Skip labels until the spacing between two shown labels fits the widest one.
  const labelEvery = Math.max(
    1,
    Math.ceil(rows.length / 8),
    Math.ceil((maxLabelWidth + 6) / Math.max(columnWidth, 1)),
  );
  const labelIndices: number[] = [];
  if (rows.length > 0) {
    for (let index = 0; index < rows.length - 1; index += labelEvery) {
      labelIndices.push(index);
    }
    const last = rows.length - 1;
    const previous = labelIndices[labelIndices.length - 1];
    if (previous === undefined) {
      labelIndices.push(last);
    } else if (last - previous < labelEvery) {
      labelIndices[labelIndices.length - 1] = last;
    } else if (last !== previous) {
      labelIndices.push(last);
    }
  }
  const stackBarWidth = Math.min(columnWidth, Math.max(2, Math.min(6, columnWidth - 2)));
  const groupGap = columnWidth >= 16 ? 2 : columnWidth >= 6 ? 1 : 0;
  const groupBarWidth = Math.min(
    columnWidth,
    Math.max(1, Math.min(6, Math.floor((columnWidth - groupGap) / 2))),
  );

  if (rows.length === 0) {
    return (
      <Text style={styles.statsChartHint} testID="stats-chart-empty">
        {copy.chartEmpty}
      </Text>
    );
  }

  return (
    <View testID="stats-chart">
      <View style={styles.statsLegendRow} accessibilityLabel={copy.legend}>
        {series.map((item) => (
          <View key={item.key} style={styles.statsLegendItem}>
            <View
              style={[styles.statsLegendSwatch, { backgroundColor: colors[item.tone] }]}
            />
            <Text style={styles.statsLegendText}>{item.name}</Text>
          </View>
        ))}
      </View>
      <View
        onLayout={(event) => {
          const width = event.nativeEvent.layout.width;
          setPlotWidth((previous) => (previous === width ? previous : width));
        }}
      >
        <View style={styles.statsChartBody}>
          <View style={styles.statsChartYAxis}>
            <Text style={styles.statsChartAxisLabel}>{formatTokenCount(max)}</Text>
            <Text style={styles.statsChartAxisLabel}>{formatTokenCount(max / 2)}</Text>
            <Text style={styles.statsChartAxisLabel}>0</Text>
          </View>
          <View style={[styles.statsChartPlot, { width: barsWidth }]}>
            {[0, 0.5, 1].map((ratio) => (
              <View
                key={ratio}
                style={[
                  styles.statsChartGridline,
                  { top: ratio * (CHART_HEIGHT - 1) },
                ]}
              />
            ))}
            {rows.map((row) => {
            const values = series.map((item) => ({
              ...item,
              value: row[item.key],
            }));
            const label =
              mode === 'tokens'
                ? fillTemplate(copy.accessibilityTokens, {
                    cached: formatNumber(row.inputCachedTokens, language),
                    uncached: formatNumber(row.inputUncachedTokens, language),
                    output: formatNumber(row.outputTokens, language),
                  })
                : fillTemplate(copy.accessibilityRequests, {
                    turns: formatNumber(row.turnCount, language),
                    requests: formatNumber(row.modelRequestCount, language),
                  });
            return (
              <View
                key={row.start}
                accessible
                accessibilityLabel={`${row.label}：${label}`}
                style={[styles.statsChartColumn, { width: columnWidth }]}
              >
                <View style={[styles.statsChartBars, { gap: groupGap }]}>
                  {mode === 'tokens' ? (
                    <View style={styles.statsChartStack}>
                      {values
                        .filter((item) => item.value > 0)
                        .map((item) => (
                          <View
                            key={item.key}
                            style={[
                              styles.statsChartBar,
                              {
                                width: stackBarWidth,
                                height: (item.value / max) * CHART_HEIGHT,
                                backgroundColor: colors[item.tone],
                              },
                            ]}
                          />
                        ))}
                    </View>
                  ) : (
                    values
                      .filter((item) => item.value > 0)
                      .map((item) => (
                        <View
                          key={item.key}
                          style={[
                            styles.statsChartBar,
                            {
                              width: groupBarWidth,
                              height: (item.value / max) * CHART_HEIGHT,
                              backgroundColor: colors[item.tone],
                            },
                          ]}
                        />
                      ))
                  )}
                </View>
              </View>
            );
            })}
          </View>
        </View>
        <View style={[styles.statsChartLabels, { width: barsWidth, marginLeft: Y_AXIS_WIDTH }]}>
          {rows.map((row, index) => {
            if (!labelIndices.includes(index)) return null;
            const width = labelWidth(row.label);
            // Center the label under its bucket, clamped so edge labels stay visible.
            const centered = index * columnWidth + columnWidth / 2 - width / 2;
            const left = Math.max(0, Math.min(barsWidth - width, centered));
            return (
              <Text
                key={row.start}
                style={[styles.statsChartLabel, { position: 'absolute', left, width }]}
                numberOfLines={1}
              >
                {row.label}
              </Text>
            );
          })}
        </View>
      </View>
    </View>
  );
}
