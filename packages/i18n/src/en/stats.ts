import type { Messages } from '../zh-CN/index.js';

export const stats = {
  ranges: {
    today: 'Today',
    last7: 'Last 7 days',
    last30: 'Last 30 days',
    thisMonth: 'This month',
    last90: 'Last 90 days',
    thisYear: 'This year',
    custom: 'Custom',
  },
  series: {
    inputCached: 'Input (cache hits)',
    inputUncached: 'Input (cache misses)',
    output: 'Output',
    turns: 'Turns',
    requests: 'Model requests',
  },
  granularity: {
    month: 'Month',
    day: 'Day',
    hour: 'Hour',
  },
} satisfies Messages['stats'];
