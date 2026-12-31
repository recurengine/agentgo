export const stats = {
  ranges: {
    today: '今天',
    last7: '近 7 天',
    last30: '近 30 天',
    thisMonth: '本月',
    last90: '近 90 天',
    thisYear: '今年',
    custom: '自定义',
  },
  series: {
    inputCached: '输入（缓存命中）',
    inputUncached: '输入（缓存未命中）',
    output: '输出',
    turns: '回合数',
    requests: '模型请求数',
  },
  granularity: {
    month: '月',
    day: '日',
    hour: '小时',
  },
} as const;
