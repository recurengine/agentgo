import {
  asArray,
  asNumber,
  asObject,
  asString,
  malformed,
  parseJsonObject,
  toEpoch,
} from '../helpers.js';
import {
  availableReport,
  UsageFailure,
  type UsageAdapter,
  type UsageHttp,
  type UsageHttpRequest,
  type UsageQueryContext,
  type UsageReport,
  type UsageWindow,
} from '../types.js';

const HOST = 'open.volcengineapi.com';
const API_VERSION = '2024-01-01';
const SERVICE = 'ark';
const CONTENT_TYPE = 'application/json; charset=utf-8';
const SIGNED_HEADERS = 'host;x-date;x-content-sha256;content-type';

const encoder = new TextEncoder();

function hex(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return [...view].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(data: string): Promise<string> {
  return hex(await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(data)));
}

async function hmacSha256(
  key: string | Uint8Array<ArrayBuffer>,
  data: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const keyBytes: Uint8Array<ArrayBuffer> =
    typeof key === 'string' ? encoder.encode(key) : key;
  const imported = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(
    await globalThis.crypto.subtle.sign('HMAC', imported, encoder.encode(data)),
  );
}

function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function canonicalQuery(action: string, region: string): string {
  const pairs: Array<[string, string]> = [
    ['Action', action],
    ['Region', region],
    ['Version', API_VERSION],
  ];
  pairs.sort((left, right) => left[0].localeCompare(right[0]));
  return pairs
    .map(([key, value]) => `${uriEncode(key)}=${uriEncode(value)}`)
    .join('&');
}

function dateParts(now: number): { xDate: string; shortDate: string } {
  const iso = new Date(now).toISOString();
  const compact = iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return { xDate: compact, shortDate: compact.slice(0, 8) };
}

async function signRequest(
  accessKeyId: string,
  secretAccessKey: string,
  region: string,
  query: string,
  now: number,
): Promise<Record<string, string>> {
  const body = '';
  const { xDate, shortDate } = dateParts(now);
  const contentSha = await sha256Hex(body);
  const canonicalHeaders =
    `host:${HOST}\nx-date:${xDate}\nx-content-sha256:${contentSha}\n` +
    `content-type:${CONTENT_TYPE}\n`;
  const canonicalRequest =
    `POST\n/\n${query}\n${canonicalHeaders}\n${SIGNED_HEADERS}\n${contentSha}`;
  const scope = `${shortDate}/${region}/${SERVICE}/request`;
  const stringToSign =
    `HMAC-SHA256\n${xDate}\n${scope}\n${await sha256Hex(canonicalRequest)}`;
  const kDate = await hmacSha256(secretAccessKey, shortDate);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, SERVICE);
  const kSigning = await hmacSha256(kService, 'request');
  const signature = hex(await hmacSha256(kSigning, stringToSign));
  return {
    'X-Date': xDate,
    'X-Content-Sha256': contentSha,
    'Content-Type': CONTENT_TYPE,
    Authorization:
      `HMAC-SHA256 Credential=${accessKeyId}/${scope}, ` +
      `SignedHeaders=${SIGNED_HEADERS}, Signature=${signature}`,
  };
}

function regionFor(baseUrl: string): string {
  try {
    const host = new URL(baseUrl).hostname;
    const segment = host.split('.').find((part) => part.startsWith('cn-') || part.startsWith('ap-'));
    return segment ?? 'cn-beijing';
  } catch {
    return 'cn-beijing';
  }
}

function responseError(body: Record<string, unknown>): { code: string; message: string } | null {
  const error =
    asObject(asObject(body.ResponseMetadata)?.Error) ?? asObject(body.Error);
  if (error === null) return null;
  const code = asString(error.Code) ?? '';
  const message = asString(error.Message) ?? '';
  if (code.length === 0 && message.length === 0) return null;
  return { code, message };
}

function isAuthError(code: string): boolean {
  const lower = code.toLowerCase();
  return ['auth', 'signature', 'accessdenied', 'denied', 'unauthorized', 'forbidden', 'credential', 'token'].some(
    (part) => lower.includes(part),
  );
}

async function openApiCall(
  ctx: UsageQueryContext,
  http: UsageHttp,
  action: string,
): Promise<Record<string, unknown>> {
  const region = regionFor(ctx.baseUrl);
  const query = canonicalQuery(action, region);
  const headers = await signRequest(
    ctx.extraCredentials?.accessKeyId ?? '',
    ctx.extraCredentials?.secretAccessKey ?? '',
    region,
    query,
    ctx.now,
  );
  const request: UsageHttpRequest = {
    url: `https://${HOST}/?${query}`,
    method: 'POST',
    headers,
    body: '',
  };
  const response = await http(request);
  if (
    response.status === 401 ||
    response.status === 403
  ) {
    throw new UsageFailure('credential_expired');
  }
  let body: Record<string, unknown> | null = null;
  try {
    body = parseJsonObject(response.text);
  } catch {
    body = null;
  }
  if (body !== null) {
    const error = responseError(body);
    if (error !== null) {
      throw new UsageFailure(isAuthError(error.code) ? 'credential_expired' : 'upstream_error');
    }
  }
  if (response.status < 200 || response.status >= 300) {
    throw new UsageFailure('upstream_error');
  }
  if (body === null) malformed('volcengine response is not JSON');
  return body;
}

function afpTiers(result: Record<string, unknown>): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const [key, id, label] of [
    ['AFPFiveHour', 'five_hour', '5 小时'],
    ['AFPWeekly', 'weekly_limit', '每周'],
    ['AFPMonthly', 'monthly', '每月'],
  ] as const) {
    const entry = asObject(result[key]);
    if (entry === null) continue;
    const quota = asNumber(entry.Quota) ?? 0;
    if (quota <= 0) continue;
    const used = asNumber(entry.Used) ?? 0;
    const resets = toEpoch(entry.ResetTime);
    windows.push({
      id,
      label,
      usedPercent: (used / quota) * 100,
      status: 'ok',
      ...(resets === undefined ? {} : { resetsAt: resets }),
    });
  }
  return windows;
}

function codingPlanTiers(result: Record<string, unknown>): UsageWindow[] {
  const items =
    asArray(result.QuotaUsage).length > 0
      ? asArray(result.QuotaUsage)
      : asArray(result.Usages).length > 0
        ? asArray(result.Usages)
        : asArray(result.Details);
  const windows: UsageWindow[] = [];
  for (const raw of items) {
    const item = asObject(raw);
    if (item === null) continue;
    const level = (
      asString(item.Level) ??
      asString(item.Type) ??
      asString(item.Period) ??
      asString(item.Label) ??
      asString(item.Window) ??
      ''
    ).toLowerCase();
    const id =
      ['session', '5h', 'fivehour', 'five_hour', 'rolling_5h'].includes(level)
        ? 'five_hour'
        : ['weekly', 'week', '7d'].includes(level)
          ? 'weekly_limit'
          : ['monthly', 'month'].includes(level)
            ? 'monthly'
            : null;
    if (id === null) continue;
    const label = id === 'five_hour' ? '5 小时' : id === 'weekly_limit' ? '每周' : '每月';
    const used =
      asNumber(item.Percent) ??
      asNumber(item.UsedPercent) ??
      asNumber(item.UsagePercent) ??
      0;
    const resets = toEpoch(item.ResetTime) ?? toEpoch(item.ResetTimestamp);
    windows.push({
      id,
      label,
      usedPercent: used,
      status: 'ok',
      ...(resets === undefined ? {} : { resetsAt: resets }),
    });
  }
  return windows;
}

async function queryVolcengine(
  ctx: UsageQueryContext,
  http: UsageHttp,
): Promise<UsageReport> {
  if (
    ctx.extraCredentials === undefined ||
    ctx.extraCredentials.accessKeyId.trim().length === 0 ||
    ctx.extraCredentials.secretAccessKey.trim().length === 0
  ) {
    throw new UsageFailure('credential_missing');
  }

  const agentPlan = await openApiCall(ctx, http, 'GetAFPUsage');
  const agentResult = asObject(agentPlan.Result) ?? agentPlan;
  const agentWindows = afpTiers(agentResult);
  if (agentWindows.length > 0) {
    const planType = asString(agentResult.PlanType);
    return availableReport({
      amounts: [],
      windows: agentWindows,
      ...(planType === null ? {} : { planName: `Agent Plan ${planType}` }),
    });
  }

  const codingPlan = await openApiCall(ctx, http, 'GetCodingPlanUsage');
  const codingResult = asObject(codingPlan.Result) ?? codingPlan;
  const codingWindows = codingPlanTiers(codingResult);
  if (codingWindows.length > 0) {
    return availableReport({
      amounts: [],
      windows: codingWindows,
      planName: 'Coding Plan',
    });
  }
  throw new UsageFailure('not_subscribed');
}

export const volcengineAdapter: UsageAdapter = {
  id: 'volcengine-plan',
  label: '火山方舟套餐额度',
  usesBaseUrl: true,
  query: queryVolcengine,
};
