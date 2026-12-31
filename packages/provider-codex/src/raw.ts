import { isRecord } from '@agentgo/core/json';

/**
 * Responses-API raw items that only echo the model input or scaffold a tool
 * call already normalized through `item/*`. They have no Claude Code message
 * equivalent, so they must not become standalone raw transcript rows.
 */
const REDUNDANT_RAW_ITEM_TYPES: ReadonlySet<string> = new Set([
  'function_call',
  'function_call_output',
  'custom_tool_call',
  'custom_tool_call_output',
  'local_shell_call',
  'local_shell_call_output',
  'web_search_call',
  'userMessage',
]);

/**
 * Whether a Codex raw item is a known echo/scaffolding item that must not be
 * converted into a transcript item. Genuinely unknown types return false so
 * they remain visible as raw.
 */
export function isRedundantRawItem(itemType: string | undefined, item: unknown): boolean {
  if (itemType === undefined) return false;
  if (itemType === 'message') {
    return !isRecord(item) || item.role !== 'assistant';
  }
  return REDUNDANT_RAW_ITEM_TYPES.has(itemType);
}
