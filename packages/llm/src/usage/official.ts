import {
  asArray,
  asNumber,
  asObject,
  asString,
  bearerHeaders,
  clampPercent,
  ensureOk,
  malformed,
  parseJsonObject,
  toEpoch,
} from './helpers.js';
import {
  availableReport,
  UsageFailure,
  type UsageAmount,
  type UsageHttp,
  type UsageReport,
  type UsageWindow,
} from './types.js';

const CLAUDE_TIERS: ReadonlyArray<readonly [string, string]> = [
  ['five_hour', '5 小时'],
  ['seven_day', '7 天'],
  ['seven_day_opus', '7 天（Opus）'],
  ['seven_day_sonnet', '7 天（Sonnet）'],
  ['seven_day_fable', '7 天（Fable）'],
];

export async function queryClaudeOfficialUsage(
  accessToken: string,
  http: UsageHttp,
): Promise<UsageReport> {
  if (accessToken.trim().length === 0) throw new UsageFailure('credential_missing');
  const response = await http({
    url: 'https://api.anthropic.com/api/oauth/usage',
    method: 'GET',
    headers: {
      ...bearerHeaders(accessToken),
      'anthropic-beta': 'oauth-2025-04-20',
    },
  });
  ensureOk(response, { unauthorized: 'credential_expired', forbidden: 'credential_expired' });
  const body = parseJsonObject(response.text);

  const windows: UsageWindow[] = [];
  for (const [id, label] of CLAUDE_TIERS) {
    const entry = asObject(body[id]);
    if (entry === null) continue;
    const utilization = asNumber(entry.utilization);
    if (utilization === null) continue;
    const resets = toEpoch(entry.resets_at);
    windows.push({
      id,
      label,
      usedPercent: clampPercent(utilization),
      status: 'ok',
      ...(resets === undefined ? {} : { resetsAt: resets }),
    });
  }

  // 新版模型专属周限额：limits[] 中 kind=weekly_scoped 且 group=weekly 的条目。
  for (const raw of asArray(body.limits)) {
    const limit = asObject(raw);
    if (limit === null) continue;
    if (asString(limit.kind) !== 'weekly_scoped') continue;
    if (asString(limit.group) !== 'weekly') continue;
    const scope = asObject(limit.scope);
    if (scope !== null && scope.surface !== null && scope.surface !== undefined) continue;
    const displayName =
      asString(asObject(scope?.model)?.display_name) ??
      asString(asObject(scope?.model)?.displayName);
    if (displayName === null) continue;
    const normalized = displayName.trim().toLowerCase();
    const tier =
      normalized === 'fable'
        ? 'seven_day_fable'
        : normalized === 'opus'
          ? 'seven_day_opus'
          : normalized === 'sonnet'
            ? 'seven_day_sonnet'
            : null;
    if (tier === null) continue;
    const percent = asNumber(limit.percent);
    if (percent === null || !Number.isFinite(percent) || percent < 0) continue;
    const label = CLAUDE_TIERS.find(([id]) => id === tier)?.[1] ?? tier;
    const existing = windows.find((item) => item.id === tier);
    const resets = toEpoch(limit.resets_at);
    const next: UsageWindow = {
      id: tier,
      label,
      usedPercent: clampPercent(percent),
      status: 'ok',
      ...(resets === undefined ? {} : { resetsAt: resets }),
    };
    if (existing === undefined) windows.push(next);
    else Object.assign(existing, next);
  }

  const amounts: UsageAmount[] = [];
  const extra = asObject(body.extra_usage);
  if (extra !== null && extra.is_enabled === true) {
    const limit = asNumber(extra.monthly_limit);
    const used = asNumber(extra.used_credits);
    if (limit !== null) {
      amounts.push({
        id: 'extra_usage',
        label: '超额用量',
        unit: asString(extra.currency) ?? 'USD',
        total: String(limit),
        ...(used === null ? {} : { used: String(used) }),
      });
    }
  }

  if (windows.length === 0 && amounts.length === 0) malformed('claude usage is empty');
  return availableReport({ amounts, windows });
}

function codexPlanLabel(raw: string | null): string | undefined {
  if (raw === null) return undefined;
  const plan = raw.trim().toLowerCase();
  const labels: Record<string, string> = {
    free: 'Free',
    go: 'Go',
    plus: 'Plus',
    prolite: 'Pro 100',
    pro: 'Pro 200',
    promax: 'Pro 500',
    team: 'Business',
    self_serve_business_usage_based: 'Business',
    self_serve_business_prolite: 'Business Premium',
    edu: 'Edu',
    edu_plus: 'Edu Plus',
    edu_pro: 'Edu Pro',
    business: 'Enterprise',
    ent26: 'Enterprise',
  };
  if (plan === '' || plan === 'unknown') return undefined;
  if (labels[plan] !== undefined) return labels[plan];
  if (plan.startsWith('enterprise')) return 'Enterprise';
  return plan
    .split(/[_\- ]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function codexWindow(seconds: number | null): { id: string; label: string } {
  if (seconds === 18000) return { id: 'five_hour', label: '5 小时' };
  if (seconds === 604800) return { id: 'weekly_limit', label: '每周' };
  if (seconds === 2592000) return { id: 'thirty_day', label: '30 天' };
  if (seconds === null || seconds <= 0) return { id: 'window', label: '额度' };
  const hours = Math.floor(seconds / 3600);
  if (hours >= 24) return { id: `${Math.floor(hours / 24)}_day`, label: `${Math.floor(hours / 24)} 天` };
  return { id: `${hours}_hour`, label: `${hours} 小时` };
}

export async function queryCodexOfficialUsage(
  accessToken: string,
  accountId: string | undefined,
  http: UsageHttp,
): Promise<UsageReport> {
  if (accessToken.trim().length === 0) throw new UsageFailure('credential_missing');
  const response = await http({
    url: 'https://chatgpt.com/backend-api/wham/usage',
    method: 'GET',
    headers: {
      ...bearerHeaders(accessToken),
      'user-agent': 'codex-cli',
      ...(accountId === undefined ? {} : { 'chatgpt-account-id': accountId }),
    },
  });
  ensureOk(response, { unauthorized: 'credential_expired', forbidden: 'credential_expired' });
  const body = parseJsonObject(response.text);

  const windows: UsageWindow[] = [];
  const rateLimit = asObject(body.rate_limit);
  if (rateLimit !== null) {
    for (const key of ['primary_window', 'secondary_window'] as const) {
      const entry = asObject(rateLimit[key]);
      if (entry === null) continue;
      const used = asNumber(entry.used_percent);
      if (used === null) continue;
      const seconds = asNumber(entry.limit_window_seconds);
      const tier = codexWindow(seconds);
      const resets = toEpoch(entry.reset_at);
      windows.push({
        id: tier.id,
        label: tier.label,
        usedPercent: clampPercent(used),
        status: 'ok',
        ...(used === 0 || resets === undefined ? {} : { resetsAt: resets }),
      });
    }
  }

  const amounts: UsageAmount[] = [];
  const credits = asObject(body.credits);
  if (credits !== null && credits.has_credits === true && credits.unlimited !== true) {
    const balance = asNumber(credits.balance);
    if (balance !== null && balance > 0) {
      amounts.push({ id: 'credits', label: 'Credits', unit: 'USD', total: String(balance) });
    }
  }

  if (windows.length === 0 && amounts.length === 0) malformed('codex usage is empty');
  const planName = codexPlanLabel(asString(body.plan_type));
  return availableReport({
    amounts,
    windows,
    ...(planName === undefined ? {} : { planName }),
  });
}

function geminiCategory(modelId: string): string {
  if (modelId.includes('flash-lite')) return 'gemini_flash_lite';
  if (modelId.includes('flash')) return 'gemini_flash';
  if (modelId.includes('pro')) return 'gemini_pro';
  return modelId;
}

const GEMINI_LABELS: Record<string, string> = {
  gemini_pro: 'Pro',
  gemini_flash: 'Flash',
  gemini_flash_lite: 'Flash Lite',
};

export async function queryGeminiOfficialUsage(
  accessToken: string,
  http: UsageHttp,
): Promise<UsageReport> {
  if (accessToken.trim().length === 0) throw new UsageFailure('credential_missing');

  const load = await http({
    url: 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
    method: 'POST',
    headers: {
      ...bearerHeaders(accessToken),
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      metadata: { ideType: 'GEMINI_CLI', pluginType: 'GEMINI' },
    }),
  });
  ensureOk(load, { unauthorized: 'credential_expired', forbidden: 'credential_expired' });
  const loadBody = parseJsonObject(load.text);
  const projectRaw = loadBody.cloudaicompanionProject;
  const project =
    asString(projectRaw) ??
    asString(asObject(projectRaw)?.id) ??
    asString(asObject(projectRaw)?.projectId);

  const quota = await http({
    url: 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota',
    method: 'POST',
    headers: {
      ...bearerHeaders(accessToken),
      'content-type': 'application/json',
    },
    body: JSON.stringify(project === null ? {} : { project }),
  });
  ensureOk(quota, { unauthorized: 'credential_expired', forbidden: 'credential_expired' });
  const quotaBody = parseJsonObject(quota.text);

  const buckets = new Map<string, { remaining: number; reset?: number }>();
  for (const raw of asArray(quotaBody.buckets)) {
    const bucket = asObject(raw);
    if (bucket === null) continue;
    const category = geminiCategory(asString(bucket.modelId) ?? 'unknown');
    const remaining = clampPercent((asNumber(bucket.remainingFraction) ?? 1) * 100) / 100;
    const reset = toEpoch(bucket.resetTime);
    const current = buckets.get(category);
    if (current === undefined || remaining < current.remaining) {
      buckets.set(category, {
        remaining,
        ...(reset === undefined ? {} : { reset }),
      });
    }
  }
  if (buckets.size === 0) malformed('gemini quota buckets is empty');

  const order = ['gemini_pro', 'gemini_flash', 'gemini_flash_lite'];
  const windows: UsageWindow[] = [...buckets.entries()]
    .sort((left, right) => {
      const leftIndex = order.indexOf(left[0]);
      const rightIndex = order.indexOf(right[0]);
      return (leftIndex < 0 ? order.length : leftIndex) -
        (rightIndex < 0 ? order.length : rightIndex);
    })
    .map(([category, value]) => ({
      id: category,
      label: GEMINI_LABELS[category] ?? category,
      usedPercent: Math.round((1 - value.remaining) * 10000) / 100,
      status: 'ok' as const,
      ...(value.reset === undefined ? {} : { resetsAt: value.reset }),
    }));

  return availableReport({ amounts: [], windows });
}
