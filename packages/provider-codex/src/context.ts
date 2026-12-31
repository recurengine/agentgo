import type { ContextBundle, ContextEntry } from '@agentgo/core/context';
import { formatCompactionSummary } from '@agentgo/core/transcript';
import type { CodexAppServerClient } from './client.js';
import { CodexRpcError } from './client.js';

export type CodexResponseItem = Record<string, unknown>;

/**
 * Responses API rejects individual string fields above 1,048,576 characters.
 * Keep seeded tool payloads far below that ceiling so JSON escaping and later
 * provider normalization never approach it.
 */
export const CODEX_TOOL_PAYLOAD_MAX_CHARS = 64 * 1024;
const TRUNCATED_PREVIEW_CHARS = 1024;

function toolName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_-]/g, '_');
  return cleaned.length === 0 ? 'tool' : cleaned;
}

function outputText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

function argumentsText(input: unknown): string {
  return JSON.stringify(input ?? {}) ?? '{}';
}

/** Slice without splitting a surrogate pair at the boundary. */
function slicePrefix(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

function truncatedArguments(serialized: string): Record<string, unknown> {
  let previewLength = Math.min(serialized.length, TRUNCATED_PREVIEW_CHARS);
  for (;;) {
    const envelope: Record<string, unknown> = {
      _agentgo_truncated: true,
      original_length: serialized.length,
      preview: slicePrefix(serialized, previewLength),
    };
    const length = JSON.stringify(envelope).length;
    if (length <= CODEX_TOOL_PAYLOAD_MAX_CHARS || previewLength === 0) return envelope;
    previewLength = Math.max(0, previewLength - (length - CODEX_TOOL_PAYLOAD_MAX_CHARS) - 1);
  }
}

function truncatedOutput(text: string): string {
  const marker = `\n…[truncated ${text.length} chars]`;
  const keep = Math.max(0, CODEX_TOOL_PAYLOAD_MAX_CHARS - marker.length);
  return `${slicePrefix(text, keep)}${marker}`;
}

function boundInput(input: unknown): unknown {
  const serialized = argumentsText(input);
  if (serialized.length <= CODEX_TOOL_PAYLOAD_MAX_CHARS) return input;
  return truncatedArguments(serialized);
}

function boundResult(result: unknown, hasResult: boolean): unknown {
  if (!hasResult) return result;
  const text = outputText(result);
  if (text.length <= CODEX_TOOL_PAYLOAD_MAX_CHARS) return result;
  return truncatedOutput(text);
}

/**
 * Bound tool-call inputs and results before seeding a Codex thread. Values
 * that already fit are returned untouched; oversized ones become explicitly
 * marked, protocol-safe summaries.
 */
export function boundCodexContext(bundle: ContextBundle): ContextBundle {
  let changed = false;
  const entries: ContextEntry[] = bundle.entries.map((entry) => {
    if (entry.type !== 'toolCall') return entry;
    const hasResult = entry.result !== undefined || entry.isError === true;
    const input = boundInput(entry.input);
    const result = boundResult(entry.result, hasResult);
    if (input === entry.input && result === entry.result) return entry;
    changed = true;
    const next: typeof entry = { ...entry };
    if (input !== entry.input) next.input = input;
    if (result !== entry.result) next.result = result;
    return next;
  });
  return changed ? { ...bundle, entries } : bundle;
}

/** Translate a provider-neutral bundle into Responses API items. */
export function contextBundleToCodexItems(bundle: ContextBundle): CodexResponseItem[] {
  const items: CodexResponseItem[] = [];
  for (const entry of boundCodexContext(bundle).entries) {
    switch (entry.type) {
      case 'user':
        items.push({
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: entry.text }],
        });
        break;
      case 'assistant':
        items.push({
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: entry.text }],
        });
        break;
      case 'toolCall': {
        items.push({
          type: 'function_call',
          name: toolName(entry.name),
          arguments: argumentsText(entry.input),
          call_id: entry.id,
        });
        if (entry.result !== undefined || entry.isError === true) {
          items.push({
            type: 'function_call_output',
            call_id: entry.id,
            output: outputText(entry.result ?? ''),
          });
        }
        break;
      }
      case 'reasoning':
        if (process.env.AGENTGO_CODEX_FOLD_REASONING === '1' && entry.text.trim().length > 0) {
          items.push({
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: `[Prior reasoning]\n${entry.text}` }],
          });
        }
        break;
      case 'note':
        if (entry.text.trim().length > 0) {
          items.push({
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: entry.text }],
          });
        }
        break;
      case 'summary':
        if (entry.text.trim().length > 0) {
          items.push({
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: formatCompactionSummary(entry.text) }],
          });
        }
        break;
      case 'image':
        break;
    }
  }
  return items;
}

export function transferMarker(transferId: string): CodexResponseItem {
  return {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: `[agentgo-context-transfer:${transferId}]` }],
  };
}

function methodNotFound(error: unknown): boolean {
  return (
    (error instanceof CodexRpcError && error.code === -32601) ||
    (error instanceof Error && error.message.toLowerCase().includes('method not found'))
  );
}

/**
 * Prefer the documented `thread/inject_items`; fall back to the experimental
 * `thread/resume.history`; return `none` so the adapter can seed by prompt.
 */
export async function injectCodexItems(
  client: CodexAppServerClient,
  threadId: string,
  items: CodexResponseItem[],
  experimental: boolean,
): Promise<'inject' | 'resume-history' | 'none'> {
  if (items.length === 0) return 'inject';
  try {
    await client.request('thread/inject_items', { threadId, items });
    return 'inject';
  } catch (error) {
    if (!methodNotFound(error)) throw error;
  }
  if (experimental) {
    try {
      await client.request('thread/resume', { threadId, history: items });
      return 'resume-history';
    } catch (error) {
      if (!methodNotFound(error)) throw error;
    }
  }
  return 'none';
}
