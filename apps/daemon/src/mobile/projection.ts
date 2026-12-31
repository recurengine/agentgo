import { isRecord } from '@agentgo/core/json';

/**
 * Mobile relay events are for phone display, not full tool I/O. Tool payloads
 * can contain multi-MB base64 video data or generated scripts; truncate them
 * before sealing frames so a single incident cannot time out the relay while
 * preserving tool identity, status, key metadata and a short preview.
 */
export const MOBILE_TOOL_VALUE_MAX_CHARS = 16 * 1024;
export const MOBILE_TOOL_STRING_MAX_CHARS = 4 * 1024;
const MOBILE_TOOL_MAX_DEPTH = 10;
const MOBILE_TOOL_MAX_ARRAY_ITEMS = 100;
const MOBILE_TOOL_MAX_OBJECT_KEYS = 100;

interface ProjectionBudget {
  remaining: number;
}

function omittedMarker(length: number): string {
  return `…[${length} chars omitted for mobile]`;
}

function truncateString(value: string, budget: ProjectionBudget): string {
  if (budget.remaining <= 0) return omittedMarker(value.length);
  const limit = Math.min(MOBILE_TOOL_STRING_MAX_CHARS, budget.remaining);
  if (value.length <= limit) {
    budget.remaining -= value.length;
    return value;
  }
  const kept = value.slice(0, limit);
  budget.remaining -= kept.length;
  return `${kept}\n…[${value.length - kept.length} chars truncated for mobile]`;
}

function projectToolValueInternal(
  value: unknown,
  budget: ProjectionBudget,
  depth: number,
): unknown {
  if (typeof value === 'string') return truncateString(value, budget);
  if (value === null) return null;
  if (typeof value === 'number' || typeof value === 'boolean') {
    budget.remaining -= 8;
    return value;
  }
  if (value === undefined) return undefined;
  if (depth >= MOBILE_TOOL_MAX_DEPTH) return '…[nested content truncated for mobile]';
  if (Array.isArray(value)) {
    const projected: unknown[] = [];
    for (const entry of value.slice(0, MOBILE_TOOL_MAX_ARRAY_ITEMS)) {
      projected.push(projectToolValueInternal(entry, budget, depth + 1));
      if (budget.remaining <= 0) break;
    }
    return projected;
  }
  if (isRecord(value)) {
    const projected: Record<string, unknown> = {};
    let keys = 0;
    for (const [key, entry] of Object.entries(value)) {
      if (keys >= MOBILE_TOOL_MAX_OBJECT_KEYS) break;
      keys += 1;
      budget.remaining -= key.length;
      projected[key] = projectToolValueInternal(entry, budget, depth + 1);
    }
    return projected;
  }
  return String(value);
}

export function projectMobileToolValue(value: unknown): unknown {
  return projectToolValueInternal(value, { remaining: MOBILE_TOOL_VALUE_MAX_CHARS }, 0);
}

function projectToolCallItem(item: Record<string, unknown>): Record<string, unknown> {
  const projected = { ...item };
  if ('input' in item) projected.input = projectMobileToolValue(item.input);
  if ('result' in item) projected.result = projectMobileToolValue(item.result);
  if ('raw' in item) projected.raw = projectMobileToolValue(item.raw);
  if (Array.isArray(item.subagentItems)) {
    projected.subagentItems = item.subagentItems.map(projectTranscriptItem);
  }
  return projected;
}

function projectTranscriptItem(item: unknown): unknown {
  if (!isRecord(item)) return item;
  if (item.type === 'toolCall') return projectToolCallItem(item);
  if (item.type === 'raw' && 'item' in item) {
    return { ...item, item: projectMobileToolValue(item.item) };
  }
  return item;
}

function projectLineBlock(block: unknown): unknown {
  if (!isRecord(block)) return block;
  if (
    (block.type === 'tool_use' ||
      block.type === 'server_tool_use' ||
      block.type === 'mcp_tool_use') &&
    'input' in block
  ) {
    return { ...block, input: projectMobileToolValue(block.input) };
  }
  if (block.type === 'tool_result' && 'content' in block) {
    return { ...block, content: projectMobileToolValue(block.content) };
  }
  if (block.type === 'agentgo_raw' && 'item' in block) {
    return { ...block, item: projectMobileToolValue(block.item) };
  }
  return block;
}

/** Project a durable transcript line payload for mobile display. */
export function projectMobileLinePayload(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  let projected: Record<string, unknown> = payload;
  const message = payload.message;
  if (isRecord(message) && Array.isArray(message.content)) {
    projected = {
      ...projected,
      message: { ...message, content: message.content.map(projectLineBlock) },
    };
  }
  if ('toolUseResult' in payload) {
    projected = { ...projected, toolUseResult: projectMobileToolValue(payload.toolUseResult) };
  }
  return projected;
}

/** Project live event payloads (turn.snapshot items and turn.item.*). */
export function projectMobileLivePayload(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  if (isRecord(payload.item)) {
    return { ...payload, item: projectTranscriptItem(payload.item) };
  }
  if (Array.isArray(payload.items)) {
    return { ...payload, items: payload.items.map(projectTranscriptItem) };
  }
  return payload;
}

/**
 * Maximum serialized bytes of a projected `turn.snapshot` payload. The snapshot
 * only carries live items, so this stays well below the relay's 16 MiB
 * decompression and server read limits even with a long running turn.
 */
export const MOBILE_LIVE_SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Project a live turn snapshot and keep only the newest contiguous items that
 * fit the byte budget. Returns undefined when the newest item alone exceeds
 * the budget; the durable cursor supplies that content instead.
 */
export function projectMobileLiveSnapshot(
  payload: unknown,
  maxBytes = MOBILE_LIVE_SNAPSHOT_MAX_BYTES,
): unknown | undefined {
  const projected = projectMobileLivePayload(payload);
  if (!isRecord(projected) || !Array.isArray(projected.items)) return projected;
  const items = projected.items;
  let bytes = 0;
  let start = items.length;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const size = Buffer.byteLength(JSON.stringify(items[index]), 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size;
    start = index;
  }
  if (start === items.length) {
    return items.length === 0 ? projected : undefined;
  }
  const bounded = { ...projected, items: items.slice(start) };
  return Buffer.byteLength(JSON.stringify(bounded), 'utf8') <= maxBytes
    ? bounded
    : undefined;
}
