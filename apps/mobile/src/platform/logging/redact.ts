import type { LogContext } from './types.js';

const MAX_STRING_LENGTH = 500;
const MAX_DEPTH = 4;
const MAX_ARRAY_ITEMS = 20;

/** Keys whose values must never be persisted. */
const SENSITIVE_KEY =
  /^(token|access_token|refresh_token|secret|client_secret|password|passwd|authorization|cookie|api_?key|access_?key|secret_?key|private_?key|pairing_?key|pairing|credential|credentials)$/i;

/** Content-bearing keys: logs must not persist user or file content. */
const CONTENT_KEY =
  /^(content|text|body|payload|prompt|messages|transcript|fileContent|requestBody|responseBody|diff|input|output|attachment|attachments)$/i;

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const API_KEY_PATTERN = /\bsk-[A-Za-z0-9._-]{8,}/g;
const LONG_HEX_PATTERN = /\b[a-f0-9]{32,}\b/gi;

export function redactString(value: string): string {
  const scrubbed = value
    .replace(BEARER_PATTERN, 'Bearer [redacted]')
    .replace(API_KEY_PATTERN, '[redacted]')
    .replace(LONG_HEX_PATTERN, '[redacted]');
  return scrubbed.length > MAX_STRING_LENGTH
    ? `${scrubbed.slice(0, MAX_STRING_LENGTH)}…`
    : scrubbed;
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || CONTENT_KEY.test(key);
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Error) {
    const code = (value as Error & { code?: unknown }).code;
    return {
      name: value.name,
      message: redactString(value.message),
      ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = isSensitiveKey(key) ? '[redacted]' : redactValue(item, depth + 1);
    }
    return output;
  }
  return redactString(String(value));
}

export function redactContext(context: LogContext): LogContext {
  return redactValue(context, 0) as LogContext;
}
