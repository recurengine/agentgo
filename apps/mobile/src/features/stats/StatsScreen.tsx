import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { fillTemplate, formatNumber } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../../ui/i18n.js';
import { formatTokenCount } from '@agentgo/core/transcript';
import {
  GRANULARITY_OPTIONS,
  MAX_USAGE_BUCKETS,
  RANGE_PRESETS,
  adaptiveGranularity,
  countUsageBuckets,
  endOfDayExclusive,
  fromDateInput,
  presetRange,
  tableBucketLabel,
  toDateInput,
  type RangePreset,
  type RangePresetKey,
  type RangeValue,
  type StatsGranularity,
} from '@agentgo/core/usage-stats';
import type {
  MobileUsageFacet,
  MobileUsageStatsResult,
} from '@agentgo/core/mobile';
import type { MobileRelayClient, MobileRelayOptions } from '../../platform/relay.js';
import { useRelay } from '../../platform/use-relay.js';
import { usePageLoadError } from '../shell/connection-notice-context.js';
import { ErrorNotice } from '../../ui/error-notice.js';
import { EmptyState, LoadingState } from '../../ui/kit.js';
import { NavIcon } from '../../ui/icons.js';
import { useTheme } from '../../ui/theme.js';
import { UsageBarChart, type ChartMode } from './UsageBarChart.js';

type RelayOptions = Omit<MobileRelayOptions, 'onSessionEventsChanged' | 'onSessionsChanged' | 'onLiveEvent' | 'onConnected' | 'onDisconnected' | 'onReconnectAttempt' | 'onHeartbeatResult'>;
type FilterPicker = 'agent' | 'provider' | 'model' | null;

const MAX_CHART_BUCKETS = 400;

function facetsWithSelected(
  facets: readonly MobileUsageFacet[],
  selected: string,
): MobileUsageFacet[] {
  const map = new Map(facets.map((facet) => [facet.id, facet.name]));
  if (selected.length > 0 && !map.has(selected)) map.set(selected, selected);
  return [...map.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface StatsScreenProps {
  relayOptions: RelayOptions | null;
  createRelay?: (options: MobileRelayOptions) => MobileRelayClient;
  onChooseComputer(): void;
}

export function StatsScreen({
  relayOptions,
  createRelay,
  onChooseComputer,
}: StatsScreenProps): React.ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const language = useLanguage();
  const copy = m.mobile.stats;
  const formatExact = (value: number): string => formatNumber(value, language);
  const relay = useRelay(relayOptions, createRelay);

  const [preset, setPreset] = useState<RangePreset>('today');
  const [range, setRange] = useState<RangeValue>(() => presetRange('today'));
  const [granularity, setGranularity] = useState<StatsGranularity>(() => {
    const initial = presetRange('today');
    return adaptiveGranularity(initial.from, initial.to);
  });
  const [agentId, setAgentId] = useState('');
  const [providerId, setProviderId] = useState('');
  const [modelId, setModelId] = useState('');
  const [chartMode, setChartMode] = useState<ChartMode>('tokens');
  const [data, setData] = useState<MobileUsageStatsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pageError = usePageLoadError(error);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState(() => toDateInput(range.from));
  const [customTo, setCustomTo] = useState(() => toDateInput(range.to - 1));
  const [customError, setCustomError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [picker, setPicker] = useState<FilterPicker>(null);
  const seqRef = useRef(0);

  const totalBuckets = useMemo(
    () => countUsageBuckets(range.from, range.to, granularity),
    [range, granularity],
  );

  useEffect(() => {
    if (relayOptions === null) {
      setLoading(false);
      return;
    }
    if (relay.error !== null) {
      setError(relay.error);
      setLoading(false);
      return;
    }
    if (!relay.ready) return;
    if (range.to <= range.from) {
      setError(copy.rangeOrderError);
      setLoading(false);
      return;
    }
    if (totalBuckets > MAX_USAGE_BUCKETS) {
      setError(
        fillTemplate(copy.rangeTooLarge, { max: MAX_USAGE_BUCKETS }),
      );
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const result = await relay.request<MobileUsageStatsResult>('get_usage_stats', {
          from: range.from,
          to: range.to,
          granularity,
          agentIds: agentId.length === 0 ? [] : [agentId],
          providerIds: providerId.length === 0 ? [] : [providerId],
          modelIds: modelId.length === 0 ? [] : [modelId],
        });
        if (seqRef.current !== seq) return;
        setData(result);
      } catch (caught) {
        if (seqRef.current !== seq) return;
        setError(caught instanceof Error ? caught.message : copy.loadFailed);
      } finally {
        if (seqRef.current === seq) setLoading(false);
      }
    })();
  }, [
    relayOptions,
    relay.error,
    relay.ready,
    relay.request,
    range,
    granularity,
    agentId,
    providerId,
    modelId,
    totalBuckets,
    reloadToken,
  ]);

  const openRange = (): void => {
    setCustomFrom(toDateInput(range.from));
    setCustomTo(toDateInput(range.to - 1));
    setCustomError(null);
    setRangeOpen(true);
  };

  const applyRange = (next: RangeValue): void => {
    setRange(next);
    setGranularity(adaptiveGranularity(next.from, next.to));
  };

  const choosePreset = (key: RangePresetKey): void => {
    setPreset(key);
    applyRange(presetRange(key));
    setRangeOpen(false);
  };

  const applyCustom = (): void => {
    const from = fromDateInput(customFrom);
    const toStart = fromDateInput(customTo);
    if (from === null || toStart === null) {
      setCustomError(copy.invalidDates);
      return;
    }
    const to = endOfDayExclusive(toStart);
    if (to <= from) {
      setCustomError(copy.rangeOrderError);
      return;
    }
    setPreset('custom');
    applyRange({ from: from, to: to });
    setRangeOpen(false);
  };

  const activePreset =
    preset === 'custom' ? null : RANGE_PRESETS.find((item) => item === preset) ?? null;
  const rangeLabel = activePreset === null ? copy.custom : m.stats.ranges[activePreset];
  const rangeDates = `${toDateInput(range.from).slice(5)} ~ ${toDateInput(range.to - 1).slice(5)}`;
  const agentOptions = facetsWithSelected(data?.agents ?? [], agentId);
  const providerOptions = facetsWithSelected(data?.providers ?? [], providerId);
  const modelOptions = facetsWithSelected(data?.models ?? [], modelId);
  const pickerOptions =
    picker === 'agent' ? agentOptions : picker === 'provider' ? providerOptions : modelOptions;
  const pickerSelected =
    picker === 'agent' ? agentId : picker === 'provider' ? providerId : modelId;
  const choosePicker = (id: string): void => {
    if (picker === 'agent') setAgentId(id);
    else if (picker === 'provider') setProviderId(id);
    else if (picker === 'model') setModelId(id);
    setPicker(null);
  };

  if (relayOptions === null) {
    return (
      <View style={styles.screen} testID="stats-screen">
        <EmptyState
          title={copy.unavailableTitle}
          desc={copy.unavailableDesc}
        />
        <Pressable style={styles.button} onPress={onChooseComputer}>
          <Text style={styles.buttonText}>{copy.chooseComputer}</Text>
        </Pressable>
      </View>
    );
  }

  const totals = data?.totals;
  const hasUsageCoverage = (totals?.turnsWithUsage ?? 0) > 0;
  const hasData =
    data !== null &&
    (data.buckets.length > 0 ||
      (totals?.turnCount ?? 0) > 0 ||
      (totals?.modelRequestCount ?? 0) > 0);
  const chartAvailable = totalBuckets <= MAX_CHART_BUCKETS;

  const filters = (
    <>
      <Pressable
        testID="stats-range-trigger"
        accessibilityRole="button"
        style={styles.statsRangeTrigger}
        onPress={openRange}
      >
        <Text style={styles.statsRangeTriggerText}>{rangeLabel}</Text>
        <Text style={styles.statsRangeTriggerDates}>{rangeDates}</Text>
        <NavIcon name="chevron-down" size={15} color={colors.muted} />
      </Pressable>
      <View style={styles.statsFilterGroup}>
        <Text style={styles.statsFilterLabel}>{copy.granularity}</Text>
        <View style={styles.statsChipRow}>
          {GRANULARITY_OPTIONS.map((item) => {
            const active = granularity === item;
            return (
              <Pressable
                key={item}
                testID={`stats-granularity-${item}`}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[styles.statsChip, active ? styles.statsChipActive : null]}
                onPress={() => setGranularity(item)}
              >
                <Text
                  style={[
                    styles.statsChipText,
                    active ? styles.statsChipTextActive : null,
                  ]}
                >
                  {m.stats.granularity[item]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {(
        [
          ['agent', 'Agent CLI', agentOptions, agentId],
          ['provider', copy.providerFilter, providerOptions, providerId],
          ['model', copy.modelFilter, modelOptions, modelId],
        ] as const
      ).map(([key, label, options, selected]) => {
        const selectedName =
          selected.length === 0
            ? fillTemplate(copy.allFilter, { label })
            : (options.find((facet) => facet.id === selected)?.name ?? selected);
        return (
          <View key={key} style={styles.statsFilterGroup}>
            <Text style={styles.statsFilterLabel}>{label}</Text>
            <Pressable
              testID={`stats-filter-${key}`}
              accessibilityRole="button"
              style={styles.statsRangeTrigger}
              onPress={() => setPicker(key)}
            >
              <Text style={styles.statsRangeTriggerText}>{selectedName}</Text>
              <View style={{ flex: 1 }} />
              <NavIcon name="chevron-down" size={15} color={colors.muted} />
            </Pressable>
          </View>
        );
      })}
    </>
  );


  return (
    <View style={styles.screen} testID="stats-screen">
      <ScrollView contentContainerStyle={styles.settingsWrap}>
        {filters}

        {pageError.error !== null && (
          <ErrorNotice
            error={pageError.error}
            testID="stats-error"
            onRetry={() => setReloadToken((value) => value + 1)}
          />
        )}

        {data === null ? (
          loading ? (
            <LoadingState testID="stats-loading" />
          ) : error === null ? (
            <EmptyState title={copy.emptyTitle} desc={copy.emptyDesc} />
          ) : null
        ) : !hasData ? (
          <View style={styles.statsEmpty} testID="stats-empty">
            <Text style={styles.statsEmptyTitle}>{copy.emptyTitle}</Text>
            <Text style={styles.statsEmptyText}>{copy.emptyDesc}</Text>
          </View>
        ) : (
          <View style={loading ? styles.statsRefreshing : null}>
            <View style={styles.statsKpiRow}>
              <KpiCard
                testId="stats-kpi-cached"
                label={m.stats.series.inputCached}
                value={formatTokenCount(totals?.inputCachedTokens ?? 0)}
              />
              <KpiCard
                testId="stats-kpi-uncached"
                label={m.stats.series.inputUncached}
                value={formatTokenCount(totals?.inputUncachedTokens ?? 0)}
              />
              <KpiCard
                testId="stats-kpi-output"
                label={m.stats.series.output}
                value={formatTokenCount(totals?.outputTokens ?? 0)}
              />
              <KpiCard
                testId="stats-kpi-turns"
                label={m.stats.series.turns}
                value={formatExact(totals?.turnCount ?? 0)}
              />
              <KpiCard
                testId="stats-kpi-requests"
                label={m.stats.series.requests}
                value={
                  hasUsageCoverage
                    ? formatTokenCount(totals?.modelRequestCount ?? 0)
                    : '—'
                }
              />
            </View>

            <View style={styles.statsCard}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 6,
                }}
              >
                <Text style={styles.statsCardTitle}>{copy.trend}</Text>
                <View style={styles.statsChipRow}>
                  {(
                    [
                      ['tokens', 'Token'],
                      ['requests', copy.requests],
                    ] as const
                  ).map(([key, label]) => {
                    const active = chartMode === key;
                    return (
                      <Pressable
                        key={key}
                        testID={`stats-chart-mode-${key}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[styles.statsChip, active ? styles.statsChipActive : null]}
                        onPress={() => setChartMode(key)}
                      >
                        <Text
                          style={[
                            styles.statsChipText,
                            active ? styles.statsChipTextActive : null,
                          ]}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
              {chartAvailable ? (
                <UsageBarChart
                  from={range.from}
                  to={range.to}
                  granularity={granularity}
                  buckets={data.buckets}
                  mode={chartMode}
                  showModelRequests={hasUsageCoverage}
                />
              ) : (
                <Text style={styles.statsChartHint} testID="stats-chart-hint">
                  {fillTemplate(copy.tooManyBuckets, { max: MAX_CHART_BUCKETS })}
                </Text>
              )}
              {!hasUsageCoverage && (totals?.turnCount ?? 0) > 0 && (
                <Text style={styles.statsNote}>
                  {copy.noUsage}
                </Text>
              )}
            </View>

            <View style={styles.statsCard}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={styles.statsTable} testID="stats-table">
                  <View style={styles.statsTableHead}>
                    <Text style={styles.statsTableTimeHead} numberOfLines={1}>{copy.tableTime}</Text>
                    <Text style={styles.statsTableNumberHead} numberOfLines={1}>{copy.tableCacheHit}</Text>
                    <Text style={styles.statsTableNumberHead} numberOfLines={1}>{copy.tableCacheMiss}</Text>
                    <Text style={styles.statsTableNumberHead} numberOfLines={1}>{copy.tableOutput}</Text>
                    <Text style={styles.statsTableNumberHead} numberOfLines={1}>{copy.tableTurns}</Text>
                    <Text style={styles.statsTableNumberHead} numberOfLines={1}>{copy.tableRequests}</Text>
                  </View>
                  {data.buckets.map((bucket) => (
                    <View
                      key={bucket.start}
                      style={styles.statsTableRow}
                      testID={`stats-row-${bucket.start}`}
                    >
                      <Text style={styles.statsTableTime} numberOfLines={1}>
                        {tableBucketLabel(bucket.start, granularity)}
                      </Text>
                      <Text style={styles.statsTableNumber} numberOfLines={1}>
                        {formatExact(bucket.inputCachedTokens)}
                      </Text>
                      <Text style={styles.statsTableNumber} numberOfLines={1}>
                        {formatExact(bucket.inputUncachedTokens)}
                      </Text>
                      <Text style={styles.statsTableNumber} numberOfLines={1}>
                        {formatExact(bucket.outputTokens)}
                      </Text>
                      <Text style={styles.statsTableNumber} numberOfLines={1}>
                        {formatExact(bucket.turnCount)}
                      </Text>
                      <Text style={styles.statsTableNumber} numberOfLines={1}>
                        {hasUsageCoverage ? formatExact(bucket.modelRequestCount) : '—'}
                      </Text>
                    </View>
                  ))}
                  <View style={styles.statsTableRow} testID="stats-total">
                    <Text style={[styles.statsTableTime, styles.statsTotalText]} numberOfLines={1}>{copy.total}</Text>
                    <Text style={[styles.statsTableNumber, styles.statsTotalText]} numberOfLines={1}>
                      {formatExact(totals?.inputCachedTokens ?? 0)}
                    </Text>
                    <Text style={[styles.statsTableNumber, styles.statsTotalText]} numberOfLines={1}>
                      {formatExact(totals?.inputUncachedTokens ?? 0)}
                    </Text>
                    <Text style={[styles.statsTableNumber, styles.statsTotalText]} numberOfLines={1}>
                      {formatExact(totals?.outputTokens ?? 0)}
                    </Text>
                    <Text style={[styles.statsTableNumber, styles.statsTotalText]} numberOfLines={1}>
                      {formatExact(totals?.turnCount ?? 0)}
                    </Text>
                    <Text style={[styles.statsTableNumber, styles.statsTotalText]} numberOfLines={1}>
                      {hasUsageCoverage ? formatExact(totals?.modelRequestCount ?? 0) : '—'}
                    </Text>
                  </View>
                </View>
              </ScrollView>
              <Text style={styles.statsNote}>
                {hasUsageCoverage
                  ? fillTemplate(copy.footnoteCoverage, {
                      used: totals?.turnsWithUsage ?? 0,
                      total: totals?.turnCount ?? 0,
                    })
                  : copy.footnoteNoCoverage}
                。
              </Text>
            </View>

            <Text style={styles.statsNote}>
              {copy.footnoteTiming}
            </Text>
          </View>
        )}
      </ScrollView>

      <Modal
        visible={rangeOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setRangeOpen(false)}
      >
        <Pressable
          testID="stats-range-backdrop"
          style={styles.pickerBackdrop}
          onPress={() => setRangeOpen(false)}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={{ width: '100%' }}
          >
            <Pressable style={styles.pickerSheet} onPress={() => undefined}>
              <Text style={styles.pickerTitle}>{copy.rangeTitle}</Text>
              <ScrollView keyboardShouldPersistTaps="handled">
                {RANGE_PRESETS.map((item) => {
                  const active = preset === item;
                  return (
                    <Pressable
                      key={item}
                      testID={`stats-range-preset-${item}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={[styles.pickerOption, active ? styles.pickerOptionActive : null]}
                      onPress={() => choosePreset(item)}
                    >
                      <Text style={styles.pickerOptionText}>{m.stats.ranges[item]}</Text>
                    </Pressable>
                  );
                })}
                <Text style={styles.statsFilterLabel}>{copy.custom}</Text>
                <View style={styles.statsRangeRow}>
                  <TextInput
                    testID="stats-range-from"
                    style={styles.statsRangeInput}
                    value={customFrom}
                    onChangeText={(value) => {
                      setCustomFrom(value);
                      setCustomError(null);
                    }}
                    placeholder={copy.datePlaceholder}
                    placeholderTextColor={colors.muted}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <TextInput
                    testID="stats-range-to"
                    style={styles.statsRangeInput}
                    value={customTo}
                    onChangeText={(value) => {
                      setCustomTo(value);
                      setCustomError(null);
                    }}
                    placeholder={copy.datePlaceholder}
                    placeholderTextColor={colors.muted}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
                <Text style={styles.statsRangeHint}>{copy.customHint}</Text>
                {customError !== null && (
                  <ErrorNotice
                    error={customError}
                    testID="stats-range-error"
                    variant="compact"
                  />
                )}
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                  <Pressable
                    testID="stats-range-cancel"
                    accessibilityRole="button"
                    style={[styles.secondaryButton, { flex: 1 }]}
                    onPress={() => setRangeOpen(false)}
                  >
                    <Text style={styles.secondaryText}>{m.common.cancel}</Text>
                  </Pressable>
                  <Pressable
                    testID="stats-range-apply"
                    accessibilityRole="button"
                    style={[styles.button, { flex: 1 }]}
                    onPress={applyCustom}
                  >
                    <Text style={styles.buttonText}>{m.common.apply}</Text>
                  </Pressable>
                </View>
              </ScrollView>
            </Pressable>
          </KeyboardAvoidingView>
        </Pressable>
      </Modal>

      <Modal
        visible={picker !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPicker(null)}
      >
        <Pressable
          testID="stats-picker-backdrop"
          style={styles.pickerBackdrop}
          onPress={() => setPicker(null)}
        >
          <Pressable style={styles.pickerSheet} onPress={() => undefined}>
            <Text style={styles.pickerTitle}>
              {picker === 'agent'
                ? 'Agent CLI'
                : picker === 'provider'
                  ? copy.providerFilter
                  : copy.modelFilter}
            </Text>
            <ScrollView>
              <Pressable
                testID={`stats-option-${picker ?? 'none'}-all`}
                accessibilityRole="button"
                accessibilityState={{ selected: pickerSelected.length === 0 }}
                style={[
                  styles.pickerOption,
                  pickerSelected.length === 0 ? styles.pickerOptionActive : null,
                ]}
                onPress={() => choosePicker('')}
              >
                <Text style={styles.pickerOptionText}>{copy.all}</Text>
              </Pressable>
              {pickerOptions.map((facet) => {
                const active = facet.id === pickerSelected;
                return (
                  <Pressable
                    key={facet.id}
                    testID={`stats-option-${picker ?? 'none'}-${facet.id}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[styles.pickerOption, active ? styles.pickerOptionActive : null]}
                    onPress={() => choosePicker(facet.id)}
                  >
                    <Text style={styles.pickerOptionText}>{facet.name}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function KpiCard({
  testId,
  label,
  value,
}: {
  testId: string;
  label: string;
  value: string;
}): React.ReactElement {
  const { styles } = useTheme();
  return (
    <View style={styles.statsKpiCard} testID={testId}>
      <Text style={styles.statsKpiLabel}>{label}</Text>
      <Text style={styles.statsKpiValue}>{value}</Text>
    </View>
  );
}
