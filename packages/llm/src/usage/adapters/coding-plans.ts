import {
  asArray,
  asNumber,
  asObject,
  asString,
  bearerHeaders,
  clampPercent,
  ensureOk,
  malformed,
  numberString,
  originOf,
  parseJsonObject,
  percentUsed,
  rawAuthorizationHeaders,
  requireKey,
  toEpoch,
} from '../helpers.js';
import {
  availableReport,
  UsageFailure,
  type UsageAdapter,
  type UsageHttp,
  type UsageQueryContext,
  type UsageReport,
  type UsageWindow,
} from '../types.js';
import { queryZhipuBalance } from './balance.js';

function window(
  id: string,
  label: string,
  usedPercent: number,
  resetsAt?: number,
  status: 'ok' | 'rate_limited' = 'ok',
  extra: { usedValueUsd?: string; maxValueUsd?: string } = {},
): UsageWindow {
  return {
    id,
    label,
    usedPercent: clampPercent(usedPercent),
    status,
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(extra.usedValueUsd === undefined ? {} : { usedValueUsd: extra.usedValueUsd }),
    ...(extra.maxValueUsd === undefined ? {} : { maxValueUsd: extra.maxValueUsd }),
  };
}

async function queryKimi(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/coding/v1/usages`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const windows: UsageWindow[] = [];

  const detail = asArray(body.limits)
    .map((item) => asObject(asObject(item)?.detail))
    .find((item): item is Record<string, unknown> => item !== null);
  if (detail !== undefined) {
    const limit = asNumber(detail.limit) ?? 1;
    const remaining = asNumber(detail.remaining) ?? 0;
    windows.push(
      window(
        'five_hour',
        '5 小时',
        percentUsed(remaining, limit),
        toEpoch(detail.resetTime),
      ),
    );
  }
  const usage = asObject(body.usage);
  if (usage !== null) {
    const limit = asNumber(usage.limit) ?? 1;
    const remaining = asNumber(usage.remaining) ?? 0;
    windows.push(
      window(
        'weekly_limit',
        '每周',
        percentUsed(remaining, limit),
        toEpoch(usage.resetTime),
      ),
    );
  }
  if (windows.length === 0) malformed('kimi usages is empty');
  return availableReport({ amounts: [], windows });
}

function zhipuWindowKind(unit: number | null): 'five_hour' | 'weekly_limit' | null {
  if (unit === 3) return 'five_hour';
  if (unit === 6) return 'weekly_limit';
  return null;
}

function parseZhipuWindows(data: Record<string, unknown>): UsageWindow[] {
  type Entry = { reset: number | undefined; used: number };
  let fiveHour: Entry | null = null;
  let weekly: Entry | null = null;
  const unclassified: Entry[] = [];

  for (const raw of asArray(data.limits)) {
    const item = asObject(raw);
    if (item === null) continue;
    const type = (asString(item.type) ?? '').toLowerCase();
    if (type !== 'tokens_limit' && type !== 'credit_limit') continue;
    const used = asNumber(item.percentage) ?? 0;
    const reset = toEpoch(item.nextResetTime);
    const entry: Entry = { reset, used };
    const kind = zhipuWindowKind(asNumber(item.unit));
    if (kind === 'five_hour' && fiveHour === null) fiveHour = entry;
    else if (kind === 'weekly_limit' && weekly === null) weekly = entry;
    else unclassified.push(entry);
  }
  unclassified.sort((left, right) => {
    const leftMissing = left.reset === undefined ? 1 : 0;
    const rightMissing = right.reset === undefined ? 1 : 0;
    if (leftMissing !== rightMissing) return leftMissing - rightMissing;
    return (left.reset ?? 0) - (right.reset ?? 0);
  });
  for (const entry of unclassified) {
    if (fiveHour === null) fiveHour = entry;
    else if (weekly === null) weekly = entry;
  }

  const windows: UsageWindow[] = [];
  if (fiveHour !== null) {
    windows.push(
      window('five_hour', '5 小时', fiveHour.used, fiveHour.reset),
    );
  }
  if (weekly !== null) {
    windows.push(
      window('weekly_limit', '每周', weekly.used, weekly.reset),
    );
  }
  return windows;
}

function zhipuNoPlan(body: Record<string, unknown>): boolean {
  if (body.success !== false) return false;
  const message = (asString(body.msg) ?? '').toLowerCase();
  const compact = message.replace(/[\s_-]/g, '');
  if (!compact.includes('codingplan')) return false;
  return [
    '不存在',
    '没有',
    '未开通',
    'not exist',
    'not found',
    'not have',
    "doesn't have",
    'no coding plan',
    'not subscribed',
  ].some((keyword) => message.includes(keyword));
}

async function queryZhipuPlan(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/api/monitor/usage/quota/limit`,
    method: 'GET',
    headers: rawAuthorizationHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  if (body.success === false) {
    if (zhipuNoPlan(body)) return queryZhipuBalance(ctx, http);
    throw new UsageFailure('upstream_error');
  }
  const data = asObject(body.data);
  if (data === null) malformed('zhipu quota data missing');
  const windows = parseZhipuWindows(data);
  if (windows.length === 0) malformed('zhipu quota limits is empty');
  const planName = asString(data.level);
  return availableReport({
    amounts: [],
    windows,
    ...(planName === null ? {} : { planName }),
  });
}

async function queryZhipuTeamPlan(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  if (
    ctx.organizationId === undefined ||
    ctx.organizationId.trim().length === 0 ||
    ctx.projectId === undefined ||
    ctx.projectId.trim().length === 0
  ) {
    throw new UsageFailure('credential_missing');
  }
  const response = await http({
    url: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit?type=2',
    method: 'GET',
    headers: {
      ...rawAuthorizationHeaders(ctx.apiKey),
      'bigmodel-organization': ctx.organizationId,
      'bigmodel-project': ctx.projectId,
    },
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  if (body.success === false) throw new UsageFailure('upstream_error');
  const data = asObject(body.data);
  if (data === null) malformed('zhipu team quota data missing');
  const windows = parseZhipuWindows(data);
  if (windows.length === 0) malformed('zhipu team quota limits is empty');
  const planName = asString(data.level);
  return availableReport({
    amounts: [],
    windows,
    ...(planName === null ? {} : { planName }),
  });
}

async function queryMiniMax(
  ctx: UsageQueryContext,
  cn: boolean,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const host = cn ? 'api.minimaxi.com' : 'api.minimax.io';
  const response = await http({
    url: `https://${host}/v1/api/openplatform/coding_plan/remains`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const baseResp = asObject(body.base_resp);
  const statusCode = baseResp === null ? 0 : (asNumber(baseResp.status_code) ?? 0);
  if (statusCode !== 0) throw new UsageFailure('upstream_error');

  const entry = asArray(body.model_remains)
    .map((item) => asObject(item))
    .find((item) => item !== null && asString(item.model_name) === 'general');
  if (entry === undefined || entry === null) malformed('minimax general remains missing');

  const windows: UsageWindow[] = [];
  const intervalRemaining = asNumber(entry.current_interval_remaining_percent);
  if (intervalRemaining !== null) {
    windows.push(
      window(
        'five_hour',
        '5 小时',
        100 - clampPercent(intervalRemaining),
        toEpoch(entry.end_time),
      ),
    );
  }
  const weeklyStatus = asNumber(entry.current_weekly_status);
  if (weeklyStatus === 1 || weeklyStatus === 2) {
    const weeklyRemaining = asNumber(entry.current_weekly_remaining_percent);
    if (weeklyRemaining !== null) {
      windows.push(
        window(
          'weekly_limit',
          '每周',
          100 - clampPercent(weeklyRemaining),
          toEpoch(entry.weekly_end_time),
          weeklyStatus === 2 ? 'rate_limited' : 'ok',
        ),
      );
    }
  }
  if (windows.length === 0) malformed('minimax plan windows missing');
  return availableReport({ amounts: [], windows });
}

async function queryZenMux(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: ctx.baseUrl.replace(/\/+$/, ''),
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  if (body.success !== true) throw new UsageFailure('upstream_error');
  const data = asObject(body.data);
  if (data === null) malformed('zenmux data missing');

  const windows: UsageWindow[] = [];
  for (const [key, id, label] of [
    ['quota_5_hour', 'five_hour', '5 小时'],
    ['quota_7_day', 'weekly_limit', '每周'],
  ] as const) {
    const quota = asObject(data[key]);
    if (quota === null) continue;
    const fraction = asNumber(quota.usage_percentage);
    if (fraction === null) continue;
    const usedValueUsd = numberString(quota.used_value_usd);
    const maxValueUsd = numberString(quota.max_value_usd);
    windows.push(
      window(
        id,
        label,
        fraction * 100,
        toEpoch(quota.resets_at),
        'ok',
        {
          ...(usedValueUsd === undefined ? {} : { usedValueUsd }),
          ...(maxValueUsd === undefined ? {} : { maxValueUsd }),
        },
      ),
    );
  }
  if (windows.length === 0) malformed('zenmux quota windows missing');
  const plan = asObject(data.plan);
  const planName = plan === null ? null : asString(plan.tier);
  return availableReport({
    amounts: [],
    windows,
    ...(planName === null ? {} : { planName }),
  });
}

async function queryOpencodeGo(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: 'https://opencode.ai/inference/go/v1/usage',
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response, { forbidden: 'not_subscribed' });
  const body = parseJsonObject(response.text);
  const usage = asObject(body.usage);
  if (usage === null) malformed('opencode usage missing');

  const windows: UsageWindow[] = [];
  for (const [key, id, label] of [
    ['rolling', 'five_hour', '5 小时'],
    ['weekly', 'weekly_limit', '每周'],
    ['monthly', 'monthly', '每月'],
  ] as const) {
    const entry = asObject(usage[key]);
    if (entry === null) continue;
    const percent = asNumber(entry.percent);
    if (percent === null) continue;
    const used = clampPercent(percent);
    windows.push(
      window(
        id,
        label,
        used,
        used > 0 ? toEpoch(entry.resetsAt) : undefined,
        asString(entry.status) === 'rate-limited' ? 'rate_limited' : 'ok',
      ),
    );
  }
  if (windows.length === 0) malformed('opencode usage windows missing');
  return availableReport({ amounts: [], windows });
}

function commandCodeUrl(
  origin: string,
  path: string,
  params: ReadonlyArray<[string, string]> = [],
): string {
  const url = new URL(`${origin}${path}`);
  for (const [key, value] of params) url.searchParams.set(key, value);
  return url.toString();
}

async function fetchCommandCode(
  http: UsageHttp,
  url: string,
  apiKey: string,
): Promise<Record<string, unknown>> {
  const response = await http({
    url,
    method: 'GET',
    headers: bearerHeaders(apiKey),
  });
  ensureOk(response, { unauthorized: 'credential_expired' });
  return parseJsonObject(response.text);
}

async function queryCommandCode(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const origin = originOf(ctx.baseUrl);
  const whoami = await fetchCommandCode(
    http,
    commandCodeUrl(origin, '/alpha/whoami', [['limits', '1']]),
    ctx.apiKey,
  );
  const orgId = asString(asObject(whoami.org)?.id);
  const orgParams: Array<[string, string]> = orgId === null ? [] : [['orgId', orgId]];

  const [credits, subscription] = await Promise.all([
    fetchCommandCode(
      http,
      commandCodeUrl(origin, '/alpha/billing/credits', orgParams),
      ctx.apiKey,
    ),
    fetchCommandCode(
      http,
      commandCodeUrl(origin, '/alpha/billing/subscriptions', orgParams),
      ctx.apiKey,
    ),
  ]);
  const subscriptionData = asObject(subscription.data);
  const periodStart = asString(subscriptionData?.currentPeriodStart);
  const summaryParams: Array<[string, string]> = [...orgParams];
  if (periodStart !== null) summaryParams.push(['since', periodStart]);
  const summary = await fetchCommandCode(
    http,
    commandCodeUrl(origin, '/alpha/usage/summary', summaryParams),
    ctx.apiKey,
  );

  const creditRoot = asObject(credits.credits);
  if (creditRoot === null) malformed('command code credits missing');
  const monthlyRemaining = Math.max(0, asNumber(creditRoot.monthlyCredits) ?? 0);
  const purchasedRemaining = Math.max(0, asNumber(creditRoot.purchasedCredits) ?? 0);
  const freeRemaining = Math.max(0, asNumber(creditRoot.freeCredits) ?? 0);
  const totalRemaining = monthlyRemaining + purchasedRemaining + freeRemaining;
  const totalSpent = Math.max(0, asNumber(summary.totalCost) ?? 0);
  const totalPool = totalSpent + totalRemaining;

  const windows: UsageWindow[] = [];
  const limits = asObject(credits.windowLimits) ?? asObject(creditRoot.windowLimits);
  if (limits !== null && limits.limited === true) {
    for (const [key, id, label] of [
      ['fiveHour', 'five_hour', '5 小时'],
      ['weekly', 'weekly_limit', '每周'],
    ] as const) {
      const entry = asObject(limits[key]);
      if (entry === null) continue;
      const used = asNumber(entry.used);
      const cap = asNumber(entry.cap);
      if (used === null || cap === null || cap <= 0) continue;
      windows.push(
        window(id, label, (used / cap) * 100, toEpoch(entry.resetAt)),
      );
    }
  }
  windows.push(
    window(
      'monthly',
      '每月',
      totalPool > 0 ? (totalSpent / totalPool) * 100 : 0,
      toEpoch(subscriptionData?.currentPeriodEnd),
    ),
  );

  const planName =
    asString(subscriptionData?.planId) ?? asString(creditRoot.planId);
  return availableReport({
    amounts: [],
    windows,
    ...(planName === null ? {} : { planName }),
  });
}

async function queryOllamaCloud(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: 'https://ollama.com/api/balance',
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const included = asObject(body.included);
  if (included === null) throw new UsageFailure('not_subscribed');

  const balance = asNumber(included.balance_usd);
  const allowance = asNumber(included.allowance_usd);
  if (balance !== null && allowance !== null && allowance > 0) {
    const used = Math.min(allowance, Math.max(0, allowance - balance));
    return availableReport({
      amounts: [],
      windows: [
        window(
          'monthly',
          '本月',
          (used / allowance) * 100,
          toEpoch(asObject(included.period)?.until),
        ),
      ],
    });
  }

  const windows: UsageWindow[] = [];
  for (const [key, id, label] of [
    ['session', 'five_hour', '5 小时'],
    ['weekly', 'weekly_limit', '每周'],
  ] as const) {
    const entry = asObject(included[key]);
    if (entry === null) continue;
    const remaining = asNumber(entry.remaining_percent);
    if (remaining === null) continue;
    windows.push(
      window(
        id,
        label,
        100 - clampPercent(remaining),
        toEpoch(entry.resets_at),
      ),
    );
  }
  if (windows.length === 0) throw new UsageFailure('not_subscribed');
  return availableReport({ amounts: [], windows });
}

async function queryMimoTokenPlan(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  requireKey(ctx.apiKey);
  const response = await http({
    url: `${originOf(ctx.baseUrl)}/v1/platform/token_plan`,
    method: 'GET',
    headers: bearerHeaders(ctx.apiKey),
  });
  ensureOk(response);
  const body = parseJsonObject(response.text);
  const quota = asObject(body.quota);
  if (quota === null) throw new UsageFailure('not_subscribed');
  const total = asNumber(quota.total_credits);
  if (total === null || !Number.isFinite(total) || total <= 0) {
    throw new UsageFailure('not_subscribed');
  }
  const used =
    asNumber(quota.used_credits) ??
    (asNumber(quota.remaining_credits) === null
      ? null
      : total - (asNumber(quota.remaining_credits) ?? 0));
  if (used === null) malformed('mimo token plan used credits missing');
  return availableReport({
    amounts: [],
    windows: [
      window(
        'credits',
        '额度',
        (used / total) * 100,
        toEpoch(asObject(body.period)?.end_at),
      ),
    ],
  });
}

export const codingPlanAdapters: readonly UsageAdapter[] = [
  {
    id: 'kimi-coding',
    label: 'Kimi For Coding 额度',
    usesBaseUrl: true,
    query: queryKimi,
  },
  {
    id: 'zhipu-plan',
    label: '智谱 GLM 套餐额度',
    usesBaseUrl: true,
    query: queryZhipuPlan,
  },
  {
    id: 'zhipu-team-plan',
    label: '智谱 GLM 团队版额度',
    usesBaseUrl: false,
    query: queryZhipuTeamPlan,
  },
  {
    id: 'minimax-cn-plan',
    label: 'MiniMax 套餐额度（国内）',
    usesBaseUrl: false,
    query: (ctx, http) => queryMiniMax(ctx, true, http),
  },
  {
    id: 'minimax-global-plan',
    label: 'MiniMax 套餐额度（国际）',
    usesBaseUrl: false,
    query: (ctx, http) => queryMiniMax(ctx, false, http),
  },
  {
    id: 'zenmux-plan',
    label: 'ZenMux 套餐额度',
    usesBaseUrl: true,
    query: queryZenMux,
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go 额度',
    usesBaseUrl: false,
    query: queryOpencodeGo,
  },
  {
    id: 'command-code-plan',
    label: 'Command Code 套餐额度',
    usesBaseUrl: true,
    query: queryCommandCode,
  },
  {
    id: 'ollama-cloud',
    label: 'Ollama Cloud 额度',
    usesBaseUrl: false,
    query: queryOllamaCloud,
  },
  {
    id: 'mimo-token-plan',
    label: 'Xiaomi MiMo Token Plan 额度',
    usesBaseUrl: true,
    query: queryMimoTokenPlan,
  },
];
