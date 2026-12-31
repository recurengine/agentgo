import { isRecord, stringValue } from '../json/index.js';
import type { ReasoningItem, ToolCallItem } from './types.js';

export interface SubagentMessageView {
  id: string;
  type: 'text' | 'thinking';
  text: string;
}

export interface SubagentView {
  description?: string;
  prompt?: string;
  messages: SubagentMessageView[];
  resultText?: string;
}

function nonEmptyString(value: unknown): string | undefined {
  const text = stringValue(value);
  if (text === undefined) return undefined;
  return text.trim().length > 0 ? text : undefined;
}

function reasoningText(item: ReasoningItem): string | undefined {
  const parts = [...item.summary, ...item.content, ...(item.text === undefined ? [] : [item.text])]
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join('\n') : undefined;
}

/**
 * Build the summary-level view of a Task subagent: prompt, text/thinking and
 * final result. Internal subagent tool calls (raw blocks) are intentionally
 * omitted.
 */
export function subagentView(
  item: ToolCallItem,
  resultText: string | undefined,
): SubagentView | undefined {
  const input = isRecord(item.input) ? item.input : undefined;
  const description = nonEmptyString(input?.description);
  const prompt = nonEmptyString(input?.prompt) ?? description;
  const messages: SubagentMessageView[] = [];
  for (const entry of item.subagentItems ?? []) {
    if (entry.type === 'agentMessage') {
      const text = entry.text.trim();
      if (text.length > 0) messages.push({ id: entry.id, type: 'text', text });
      continue;
    }
    if (entry.type === 'reasoning') {
      const text = reasoningText(entry);
      if (text !== undefined) messages.push({ id: entry.id, type: 'thinking', text });
    }
  }
  const result = resultText?.trim();
  if (prompt === undefined && messages.length === 0 && (result === undefined || result.length === 0)) {
    return undefined;
  }
  return {
    ...(description === undefined ? {} : { description }),
    ...(prompt === undefined ? {} : { prompt }),
    messages,
    ...(result === undefined || result.length === 0 ? {} : { resultText: result }),
  };
}
