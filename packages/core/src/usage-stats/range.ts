export type StatsGranularity = 'month' | 'day' | 'hour';

export type RangePresetKey =
  | 'today'
  | 'last7'
  | 'last30'
  | 'thisMonth'
  | 'last90'
  | 'thisYear';

export type RangePreset = RangePresetKey | 'custom';

export interface RangeValue {
  from: number;
  to: number;
}

export const RANGE_PRESETS: readonly RangePresetKey[] = [
  'today',
  'last7',
  'last30',
  'thisMonth',
  'last90',
  'thisYear',
];

export const GRANULARITY_OPTIONS: readonly StatsGranularity[] = ['month', 'day', 'hour'];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function endOfDayExclusive(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
}

export function presetRange(preset: RangePresetKey, now = Date.now()): RangeValue {
  const nowDate = new Date(now);
  const today = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const end = Math.max(now + 1, today.getTime() + 1);
  switch (preset) {
    case 'today':
      return { from: today.getTime(), to: end };
    case 'last7':
      return {
        from: new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 6).getTime(),
        to: end,
      };
    case 'last30':
      return {
        from: new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 29).getTime(),
        to: end,
      };
    case 'thisMonth':
      return { from: new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).getTime(), to: end };
    case 'last90':
      return {
        from: new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 89).getTime(),
        to: end,
      };
    case 'thisYear':
      return { from: new Date(nowDate.getFullYear(), 0, 1).getTime(), to: end };
  }
}

export function toDateInput(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function fromDateInput(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date.getTime();
}

export function chartBucketLabel(ms: number, granularity: StatsGranularity): string {
  const date = new Date(ms);
  if (granularity === 'month') {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
  }
  if (granularity === 'day') {
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:00`;
}

/**
 * Axis label for a chart bucket that drops the date units that are constant
 * across the whole selected range: hours only for a single day, day only when
 * the range stays in one month, no year when it stays in one year.
 */
export function chartAxisLabel(
  ms: number,
  granularity: StatsGranularity,
  from: number,
  to: number,
): string {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    return chartBucketLabel(ms, granularity);
  }
  const date = new Date(ms);
  const start = new Date(from);
  const end = new Date(to - 1);
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  const sameMonth =
    start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth();
  const sameYear = start.getFullYear() === end.getFullYear();
  if (granularity === 'hour') {
    if (sameDay) return `${pad(date.getHours())}:00`;
    if (sameYear) return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:00`;
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:00`;
  }
  if (granularity === 'day') {
    if (sameMonth) return pad(date.getDate());
    if (sameYear) return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  if (sameYear) return pad(date.getMonth() + 1);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

export function tableBucketLabel(ms: number, granularity: StatsGranularity): string {
  const date = new Date(ms);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (granularity === 'month') return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
  if (granularity === 'day') return day;
  return `${day} ${pad(date.getHours())}:00`;
}
