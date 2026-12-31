import {
  UsageFailure,
  type UsageHttpResponse,
  type UsageReason,
} from './types.js';

export function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw new UsageFailure('malformed_response', 'usage response is not a JSON object');
}

export function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function numberString(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  return undefined;
}

/** 解析秒/毫秒时间戳、ISO 字符串或 UTC `YYYY-MM-DD HH:mm:ss`。 */
export function toEpoch(value: unknown): number | undefined {
  const direct = asNumber(value);
  if (direct !== null) {
    if (direct <= 0) return undefined;
    return direct < 1_000_000_000_000 ? direct * 1000 : direct;
  }
  const text = asString(value);
  if (text === null) return undefined;
  const naive = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(
    text.trim(),
  );
  if (naive !== null) {
    const [, year, month, day, hour, minute, second] = naive;
    const ms = Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    );
    return Number.isFinite(ms) ? ms : undefined;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)) * 100) / 100;
}

export function percentUsed(remaining: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return clampPercent(((limit - remaining) / limit) * 100);
}

export function originOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch {
    throw new UsageFailure('unsupported_provider', `invalid base url: ${baseUrl}`);
  }
}

export function hostnameOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function pathOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).pathname.toLowerCase();
  } catch {
    return '';
  }
}

export function hostIs(host: string, domains: readonly string[]): boolean {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function bearerHeaders(apiKey: string): Record<string, string> {
  return {
    authorization: `Bearer ${apiKey}`,
    accept: 'application/json',
  };
}

export function rawAuthorizationHeaders(apiKey: string): Record<string, string> {
  return {
    authorization: apiKey,
    accept: 'application/json',
    'accept-language': 'en-US,en',
  };
}

export interface EnsureOkOptions {
  unauthorized?: UsageReason;
  forbidden?: UsageReason;
}

export function ensureOk(
  response: UsageHttpResponse,
  options: EnsureOkOptions = {},
): void {
  if (response.status >= 200 && response.status < 300) return;
  if (response.status === 401) {
    throw new UsageFailure(options.unauthorized ?? 'unauthorized');
  }
  if (response.status === 403) {
    throw new UsageFailure(options.forbidden ?? 'forbidden');
  }
  if (response.status === 429) {
    throw new UsageFailure('rate_limited');
  }
  throw new UsageFailure('upstream_error');
}

export function requireKey(apiKey: string): void {
  if (apiKey.trim().length === 0) {
    throw new UsageFailure('credential_missing');
  }
}

export function malformed(message = 'unexpected usage response shape'): never {
  throw new UsageFailure('malformed_response', message);
}
