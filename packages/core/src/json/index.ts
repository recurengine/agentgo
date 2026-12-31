/** Shared JSON object guards used by decoders, probes and transcript mapping. */

/** Return the value as an object (arrays included), or null for primitives. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Return the value as a plain object, rejecting arrays, null and primitives. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return isObject(value) && !Array.isArray(value);
}

/** Return the value as an object, or an empty object for primitives/arrays. */
export function record(value: unknown): Record<string, unknown> {
  return isObject(value) ? value : {};
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Return the value as a plain object, rejecting arrays, null and primitives. */
export function asObject(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/** Parse JSON text, returning null unless the result is a plain object. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    return asObject(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}


/** Format arbitrary JSON-like values for display; strings stay verbatim. */
export function prettyJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}
