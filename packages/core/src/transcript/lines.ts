import { isRecord, record } from '../json/index.js';
import type { ToolCallKind } from './types.js';
import { isTodoToolName } from './todo.js';

export { isRecord, record, stringValue } from '../json/index.js';

/** Line types mirrored into the durable events log. */
export const MIRRORED_LINE_TYPES: ReadonlySet<string> = new Set([
  'user',
  'assistant',
  'system',
  'attachment',
]);

/**
 * One Agent transcript JSONL line as stored in `events.payload_json`.
 * The shape is a structural subset; provider-specific fields are opaque.
 */
export interface TranscriptLine {
  type: string;
  uuid?: string;
  parentUuid?: string | null;
  timestamp?: string;
  isSidechain?: boolean;
  subtype?: string;
  message?: { role?: string; content?: unknown };
  toolUseResult?: unknown;
  isCompactSummary?: boolean;
  /**
   * Claude Code marks CLI-injected, model-facing context (skill bodies,
   * reminders, image annotations) as meta. These rows are not user input.
   */
  isMeta?: boolean;
  agentId?: string;
  /** Daemon-synthesized line metadata. */
  agentgoSynthetic?: boolean;
  agentgoProvider?: string;
  agentgoItemId?: string;
  agentgoParentToolUseId?: string | null;
  agentgoFallback?: boolean;
  /** Stable client message id for a user message injected into a running turn. */
  agentgoClientMessageId?: string;
  [key: string]: unknown;
}

/** Deterministic durable uuid for a steering user row. */
export function steeredUserLineUuid(clientMessageId: string): string {
  return `agentgo-steered-${clientMessageId}`;
}

/**
 * Unified durable row view shared by the Daemon (EventEnvelope) and clients
 * (proto/MobileEvent converted to a payload object).
 */
export interface TranscriptRow {
  seq?: number;
  type: string;
  payload: unknown;
  rowKind?: 'line' | 'daemon';
  turnId?: string;
  createdAt?: number;
  uuid?: string;
  parentUuid?: string;
  subpath?: string;
  isSidechain?: boolean;
  timestamp?: string;
  provider?: string;
}

export function isTranscriptLine(value: unknown): value is TranscriptLine {
  return isRecord(value) && typeof value.type === 'string';
}

/**
 * Claude Code writes a synthetic assistant placeholder ("No response
 * requested.") to close a user message that never received a model reply.
 * It is CLI bookkeeping, not model output, and the CLI treats it as invisible.
 */
export function isSyntheticNoResponseLine(value: unknown): boolean {
  if (!isRecord(value) || value.type !== 'assistant') return false;
  if (value.isApiErrorMessage === true) return false;
  const message = record(value.message);
  if (message.model !== '<synthetic>') return false;
  const content = message.content;
  let text: string;
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content) && content.length === 1) {
    const block = content[0];
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') {
      return false;
    }
    text = block.text;
  } else {
    return false;
  }
  return text.trim() === 'No response requested.';
}

/** Content blocks of a line; a plain string content becomes one text block. */
export function contentBlocks(line: TranscriptLine): unknown[] {
  const content = record(line.message).content;
  if (Array.isArray(content)) return content;
  if (typeof content === 'string' && content.length > 0) {
    return [{ type: 'text', text: content }];
  }
  return [];
}

export function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type: string; text?: string } => isRecord(block))
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text ?? '')
    .join('');
}

/** Same heuristic used by the Claude adapter for tool-call categorization. */
export function toolKind(name: string | undefined, type?: string): ToolCallKind {
  if (type === 'mcp_tool_use' || type === 'mcp_tool_result' || name?.startsWith('mcp__') === true) {
    return 'mcp';
  }
  if (type?.includes('web_search') === true || type?.includes('web_fetch') === true) {
    return 'webSearch';
  }
  if (isTodoToolName(name)) return 'other';
  const lower = name?.toLowerCase() ?? '';
  if (lower.includes('bash') || lower.includes('shell') || lower.includes('exec')) return 'command';
  if (lower.includes('edit') || lower.includes('write') || lower.includes('patch')) {
    return 'fileChange';
  }
  return 'other';
}
