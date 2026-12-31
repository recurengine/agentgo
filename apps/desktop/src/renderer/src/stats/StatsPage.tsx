import { useEffect, useMemo, useRef, useState } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { adaptiveGranularity, countUsageBuckets } from '@agentgo/core/usage-stats';
import {
  GRANULARITY_OPTIONS,
  RANGE_PRESETS,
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
import { fillTemplate, formatNumber } from '@agentgo/i18n';
import { useLanguage, useMessages } from '../lib/i18n.js';
import { formatTokenCount } from '@agentgo/core/transcript';
import { UsageGranularity, type GetUsageStatsReply } from '@agentgo/proto/daemon';
import {
  requestSeries,
  tokenSeries,
  UsageBarChart,
  type ChartBucket,
  type ChartMode,
} from './UsageBarChart.js';
import { ErrorNotice } from '../shell/error-notice.js';
import { displayError, localizedErrorInfo, type ErrorInfo } from '../lib/errors.js';

interface Facet {
  id: string;
  name: string;
}

interface UsageTotalsView {
  inputCachedTokens: number;
  inputUncachedTokens: number;
  outputTokens: number;
  turnCount: number;
  modelRequestCount: number;
  turnsWithUsage: number;
}

interface UsageStatsView {
  buckets: ChartBucket[];
  totals: UsageTotalsView;
  agents: Facet[];
  providers: Facet[];
  models: Facet[];
}

const GRANULARITY_MAP: Record<StatsGranularity, UsageGranularity> = {
  month: UsageGranularity.MONTH,
  day: UsageGranularity.DAY,
  hour: UsageGranularity.HOUR,
};

const MAX_CHART_BUCKETS = 400;

function toView(reply: GetUsageStatsReply): UsageStatsView {
  const totals = reply.totals;
  return {
    buckets: reply.buckets.map((bucket) => ({
      start: Number(bucket.start),
      inputCachedTokens: Number(bucket.inputCachedTokens),
      inputUncachedTokens: Number(bucket.inputUncachedTokens),
      outputTokens: Number(bucket.outputTokens),
      turnCount: Number(bucket.turnCount),
      modelRequestCount: Number(bucket.modelRequestCount),
    })),
    totals: {
      inputCachedTokens: Number(totals?.inputCachedTokens ?? 0n),
      inputUncachedTokens: Number(totals?.inputUncachedTokens ?? 0n),
      outputTokens: Number(totals?.outputTokens ?? 0n),
      turnCount: Number(totals?.turnCount ?? 0n),
      modelRequestCount: Number(totals?.modelRequestCount ?? 0n),
      turnsWithUsage: Number(totals?.turnsWithUsage ?? 0n),
    },
    agents: reply.agents.map((facet) => ({ id: facet.id, name: facet.name || facet.id })),
    providers: reply.providers.map((facet) => ({ id: facet.id, name: facet.name || facet.id })),
    models: reply.models.map((facet) => ({ id: facet.id, name: facet.name || facet.id })),
  };
}

function facetsWithSelected(facets: readonly Facet[], selected: string): Facet[] {
  const map = new Map(facets.map((facet) => [facet.id, facet.name]));
  if (selected.length > 0 && !map.has(selected)) map.set(selected, selected);
  return [...map.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function KpiCard({
  testId,
  label,
  value,
  title,
  infoLabel,
  infoTestId,
  divider,
}: {
  testId: string;
  label: string;
  value: string;
  title?: string | undefined;
  infoLabel?: string | undefined;
  infoTestId?: string | undefined;
  divider?: boolean;
}): React.ReactElement {
  return (
    <div
      className={divider === true ? 'stats-kpi stats-kpi-divider' : 'stats-kpi'}
      data-testid={testId}
    >
      <div className="stats-kpi-label">
        <span className="stats-kpi-label-text">{label}</span>
        {infoLabel !== undefined && (
          <span
            className="stats-kpi-info"
            data-testid={infoTestId}
            role="img"
            tabIndex={0}
            aria-label={infoLabel}
            title={infoLabel}
          >
            i
          </span>
        )}
      </div>
      <div className="stats-kpi-value" title={title}>
        {value}
      </div>
    </div>
  );
}

export function StatsPage({ client }: { client: DaemonClient | null }): React.ReactElement {
  const m = useMessages();
  const language = useLanguage();
  const copy = m.desktop.stats;
  const formatExact = (value: number): string => formatNumber(value, language);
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
  const [data, setData] = useState<UsageStatsView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | ErrorInfo | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState(() => toDateInput(range.from));
  const [customTo, setCustomTo] = useState(() => toDateInput(range.to - 1));
  const [customError, setCustomError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const rangeRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const timeZone =
    Intl.DateTimeFormat().resolvedOptions().timeZone || copy.localTimezone;

  const totalBuckets = useMemo(
    () => countUsageBuckets(range.from, range.to, granularity),
    [range, granularity],
  );

  useEffect(() => {
    if (client === null) return;
    let cancelled = false;
    const seq = ++seqRef.current;
    if (range.to <= range.from) {
      setError(localizedErrorInfo(copy.rangeOrderError));
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }
    if (totalBuckets > 5000) {
      setError(localizedErrorInfo(copy.rangeTooLarge));
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }
    setLoading(true);
    setError(null);
    client
      .getUsageStats({
        from: BigInt(range.from),
        to: BigInt(range.to),
        granularity: GRANULARITY_MAP[granularity],
        agentIds: agentId.length === 0 ? [] : [agentId],
        providerIds: providerId.length === 0 ? [] : [providerId],
        modelIds: modelId.length === 0 ? [] : [modelId],
      })
      .then((reply) => {
        if (cancelled || seqRef.current !== seq) return;
        setData(toView(reply));
      })
      .catch((loadError: unknown) => {
        if (cancelled || seqRef.current !== seq) return;
        setError(displayError(loadError, copy.loadFailed));
      })
      .finally(() => {
        if (cancelled || seqRef.current !== seq) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, range, granularity, agentId, providerId, modelId, totalBuckets]);

  useEffect(() => {
    if (!rangeOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (
        rangeRef.current !== null &&
        !rangeRef.current.contains(event.target as Node)
      ) {
        setRangeOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setRangeOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    requestAnimationFrame(() => popoverRef.current?.focus());
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [rangeOpen]);

  const openRange = (): void => {
    setCustomFrom(toDateInput(range.from));
    setCustomTo(toDateInput(range.to - 1));
    setCustomError(null);
    setRangeOpen(true);
  };

  const closeRange = (): void => {
    setRangeOpen(false);
    setCustomError(null);
  };

  const toggleRange = (): void => {
    if (rangeOpen) closeRange();
    else openRange();
  };

  const applyRange = (next: RangeValue): void => {
    setRange(next);
    setGranularity(adaptiveGranularity(next.from, next.to));
  };

  const choosePreset = (key: RangePresetKey): void => {
    setPreset(key);
    applyRange(presetRange(key));
    closeRange();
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
    closeRange();
  };

  const activePreset =
    preset === 'custom' ? null : RANGE_PRESETS.find((item) => item === preset) ?? null;
  const rangeLabel = activePreset === null ? copy.custom : m.stats.ranges[activePreset];
  const rangeDates = `${toDateInput(range.from).slice(5)} ~ ${toDateInput(range.to - 1).slice(5)}`;

  const totals = data?.totals;
  const hasUsageCoverage = (totals?.turnsWithUsage ?? 0) > 0;
  const hasData =
    data !== null &&
    (data.buckets.length > 0 ||
      (totals?.turnCount ?? 0) > 0 ||
      (totals?.modelRequestCount ?? 0) > 0);
  const chartAvailable = totalBuckets <= MAX_CHART_BUCKETS;
  const agentOptions = facetsWithSelected(data?.agents ?? [], agentId);
  const providerOptions = facetsWithSelected(data?.providers ?? [], providerId);
  const modelOptions = facetsWithSelected(data?.models ?? [], modelId);
  const chartSeries =
    chartMode === 'tokens'
      ? tokenSeries(m)
      : requestSeries(m).filter(
          (series) => series.key !== 'modelRequestCount' || hasUsageCoverage,
        );
  const coverageIncomplete =
    (totals?.turnCount ?? 0) > 0 &&
    (totals?.turnsWithUsage ?? 0) < (totals?.turnCount ?? 0);
  const coverageLabel = hasUsageCoverage
    ? fillTemplate(copy.coverageHint, {
        used: totals?.turnsWithUsage ?? 0,
        total: totals?.turnCount ?? 0,
      })
    : copy.coverageNone;

  return (
    <section className="stats-page" data-testid="statistics-page" aria-busy={loading}>
      <div className="stats-scroll">
        <div className="stats-filters">
          <div className="stats-filter-group stats-range" ref={rangeRef}>
            <span className="stats-filter-label">{copy.timeRange}</span>
            <button
              ref={triggerRef}
              type="button"
              className="stats-range-trigger"
              data-testid="stats-range-trigger"
              aria-haspopup="dialog"
              aria-expanded={rangeOpen}
              aria-controls={rangeOpen ? 'stats-range-popover' : undefined}
              onClick={toggleRange}
            >
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <path d="M16 2v4M8 2v4M3 10h18" />
              </svg>
              <span className="stats-range-label">{rangeLabel}</span>
              <span className="stats-range-dates">{rangeDates}</span>
              <svg
                className="ic stats-range-chevron"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            {rangeOpen && (
              <div
                className="stats-range-popover"
                id="stats-range-popover"
                role="dialog"
                aria-label={copy.timeRange}
                tabIndex={-1}
                ref={popoverRef}
              >
                <div className="stats-range-head">
                  {copy.timeRange}
                  <small>{fillTemplate(copy.endInclusive, { zone: timeZone })}</small>
                </div>
                <div className="stats-range-presets">
                  {RANGE_PRESETS.map((item) => {
                    const itemRange = presetRange(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        className={
                          preset === item
                            ? 'stats-range-preset is-active'
                            : 'stats-range-preset'
                        }
                        onClick={() => choosePreset(item)}
                      >
                        <span>{m.stats.ranges[item]}</span>
                        <span className="stats-range-preset-dates">
                          {toDateInput(itemRange.from).slice(5)} ~{' '}
                          {toDateInput(itemRange.to - 1).slice(5)}
                        </span>
                        <span className="stats-range-check" aria-hidden="true">
                          ✓
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="stats-range-divider" />
                <div className="stats-range-custom">
                  <div className="stats-range-custom-row">
                    <label>
                      {copy.start}
                      <input
                        className="input"
                        type="date"
                        value={customFrom}
                        onChange={(event) => {
                          setCustomFrom(event.target.value);
                          setCustomError(null);
                        }}
                      />
                    </label>
                    <label>
                      {copy.end}
                      <input
                        className="input"
                        type="date"
                        value={customTo}
                        onChange={(event) => {
                          setCustomTo(event.target.value);
                          setCustomError(null);
                        }}
                      />
                    </label>
                  </div>
                  <p className="stats-range-hint">{copy.customHint}</p>
                  {customError !== null && (
                    <p className="stats-range-error" role="alert">
                      {customError}
                    </p>
                  )}
                </div>
                <div className="stats-range-foot">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={closeRange}
                  >
                    {m.common.cancel}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={applyCustom}
                  >
                    {m.common.apply}
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="stats-filter-group">
            <span className="stats-filter-label">{copy.granularity}</span>
            <div className="segmented" role="group" aria-label={copy.granularityAria}>
              {GRANULARITY_OPTIONS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={granularity === item ? 'is-active' : undefined}
                  onClick={() => setGranularity(item)}
                >
                  {m.stats.granularity[item]}
                </button>
              ))}
            </div>
          </div>
          <label className="stats-filter-group">
            <span className="stats-filter-label">Agent CLI</span>
            <select
              className="select"
              value={agentId}
              onChange={(event) => setAgentId(event.target.value)}
            >
              <option value="">{copy.allAgents}</option>
              {agentOptions.map((facet) => (
                <option key={facet.id} value={facet.id}>
                  {facet.name}
                </option>
              ))}
            </select>
          </label>
          <label className="stats-filter-group">
            <span className="stats-filter-label">{copy.providerFilter}</span>
            <select
              className="select"
              value={providerId}
              onChange={(event) => setProviderId(event.target.value)}
            >
              <option value="">{copy.allProviders}</option>
              {providerOptions.map((facet) => (
                <option key={facet.id} value={facet.id}>
                  {facet.name}
                </option>
              ))}
            </select>
          </label>
          <label className="stats-filter-group">
            <span className="stats-filter-label">{copy.modelFilter}</span>
            <select
              className="select"
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
            >
              <option value="">{copy.allModels}</option>
              {modelOptions.map((facet) => (
                <option key={facet.id} value={facet.id}>
                  {facet.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {error !== null && (
          <ErrorNotice error={error} testID="stats-error" className="stats-error" />
        )}

        {data === null ? (
          error === null ? (
            <div className="stats-loading" role="status">
              {copy.loading}
            </div>
          ) : null
        ) : !hasData ? (
          <div className="empty-state" data-testid="stats-empty">
            <div className="empty-icon">
              <svg className="ic ic-lg" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m12 14 4-4" />
                <path d="M3.3 19a10 10 0 1 1 17.4 0" />
              </svg>
            </div>
            <div className="empty-title">{copy.emptyTitle}</div>
            <div className="empty-desc">{copy.emptyDesc}</div>
          </div>
        ) : (
          <div className={loading ? 'stats-content is-refreshing' : 'stats-content'}>
            <div className="stats-kpis">
              <KpiCard
                testId="stats-kpi-cached"
                label={m.stats.series.inputCached}
                value={formatTokenCount(totals?.inputCachedTokens ?? 0)}
                title={formatExact(totals?.inputCachedTokens ?? 0)}
              />
              <KpiCard
                testId="stats-kpi-uncached"
                label={m.stats.series.inputUncached}
                value={formatTokenCount(totals?.inputUncachedTokens ?? 0)}
                title={formatExact(totals?.inputUncachedTokens ?? 0)}
              />
              <KpiCard
                testId="stats-kpi-output"
                label={m.stats.series.output}
                value={formatTokenCount(totals?.outputTokens ?? 0)}
                title={formatExact(totals?.outputTokens ?? 0)}
              />
              <KpiCard
                testId="stats-kpi-turns"
                label={m.stats.series.turns}
                value={formatExact(totals?.turnCount ?? 0)}
                title={formatExact(totals?.turnCount ?? 0)}
                divider
              />
              <KpiCard
                testId="stats-kpi-requests"
                label={m.stats.series.requests}
                value={
                  hasUsageCoverage ? formatTokenCount(totals?.modelRequestCount ?? 0) : '—'
                }
                title={
                  hasUsageCoverage ? formatExact(totals?.modelRequestCount ?? 0) : undefined
                }
                infoLabel={coverageIncomplete ? coverageLabel : undefined}
                infoTestId="stats-kpi-requests-info"
              />
            </div>

            <div className="stats-card">
              <div className="stats-chart-head">
                <div>
                  <h3 className="stats-card-title">{copy.trend}</h3>
                  <div className="stats-legend" aria-label={copy.legend}>
                    {chartSeries.map((series) => (
                      <span key={series.key} className="stats-legend-item">
                        <i
                          className="stats-legend-swatch"
                          style={{ background: series.color }}
                          aria-hidden="true"
                        />
                        {series.name}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="segmented" role="group" aria-label={copy.chartMetricsAria}>
                  <button
                    type="button"
                    className={chartMode === 'tokens' ? 'is-active' : undefined}
                    onClick={() => setChartMode('tokens')}
                  >
                    Token
                  </button>
                  <button
                    type="button"
                    className={chartMode === 'requests' ? 'is-active' : undefined}
                    onClick={() => setChartMode('requests')}
                  >
                    {copy.requests}
                  </button>
                </div>
              </div>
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
                <div className="stats-chart-hint" data-testid="stats-chart-hint">
                  {fillTemplate(copy.tooManyBuckets, { max: MAX_CHART_BUCKETS })}
                </div>
              )}
              {!hasUsageCoverage && (totals?.turnCount ?? 0) > 0 && (
                <p className="stats-note">
                  {copy.noUsage}
                </p>
              )}
            </div>

            <div className="stats-card">
              <div className="stats-table-wrap">
                <table className="stats-table">
                <caption className="sr-only">{copy.detailCaption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{copy.tableTime}</th>
                    <th scope="col">{copy.tableInputCached}</th>
                    <th scope="col">{copy.tableInputUncached}</th>
                    <th scope="col">{copy.tableOutput}</th>
                    <th scope="col">{copy.tableTurns}</th>
                    <th scope="col">{copy.tableRequests}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.buckets.map((bucket) => (
                    <tr key={bucket.start}>
                      <th scope="row">{tableBucketLabel(bucket.start, granularity)}</th>
                      <td>{formatExact(bucket.inputCachedTokens)}</td>
                      <td>{formatExact(bucket.inputUncachedTokens)}</td>
                      <td>{formatExact(bucket.outputTokens)}</td>
                      <td>{formatExact(bucket.turnCount)}</td>
                      <td>
                        {hasUsageCoverage ? formatExact(bucket.modelRequestCount) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="stats-total">
                    <th scope="row">{copy.total}</th>
                    <td>{formatExact(totals?.inputCachedTokens ?? 0)}</td>
                    <td>{formatExact(totals?.inputUncachedTokens ?? 0)}</td>
                    <td>{formatExact(totals?.outputTokens ?? 0)}</td>
                    <td>{formatExact(totals?.turnCount ?? 0)}</td>
                    <td>
                      {hasUsageCoverage ? formatExact(totals?.modelRequestCount ?? 0) : '—'}
                    </td>
                  </tr>
                </tfoot>
              </table>
              </div>
              <p className="stats-note">
                {hasUsageCoverage
                  ? fillTemplate(copy.footnoteCoverage, {
                      used: totals?.turnsWithUsage ?? 0,
                      total: totals?.turnCount ?? 0,
                    })
                  : copy.footnoteNoCoverage}
              </p>
            </div>

            <p className="stats-footnote">
              {copy.footnoteTiming}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
