import { isRecord } from '@agentgo/core/json';
import { cleanSummary, textFromContent } from './common.js';

const QWEN_RESUME_TRAILER = 'Resume the prior task using the summary above';
const GEMINI_SUMMARY_TAG = '<state_snapshot>';

/** Extract Qwen's compaction summary from a `system/chat_compression` record. */
export function qwenCompactionSummary(record: Record<string, unknown>): string | undefined {
  const payload = isRecord(record.systemPayload)
    ? record.systemPayload
    : isRecord(record.data)
      ? record.data
      : record;
  const rawHistory = payload.compressedHistory;
  const history = Array.isArray(rawHistory)
    ? rawHistory.filter((entry): entry is Record<string, unknown> => isRecord(entry))
    : [];
  for (const entry of history) {
    if (entry.role !== 'user') continue;
    const text = textFromContent(entry);
    if (text.includes(QWEN_RESUME_TRAILER)) {
      return cleanSummary(text, QWEN_RESUME_TRAILER);
    }
  }
  const prefix =
    typeof payload.contextPrefixLength === 'number' && payload.contextPrefixLength > 0
      ? Math.floor(payload.contextPrefixLength)
      : 0;
  for (let index = prefix; index < history.length; index += 1) {
    const entry = history[index];
    if (entry?.role !== 'user') continue;
    const text = cleanSummary(textFromContent(entry));
    if (text !== '') return text;
  }
  return undefined;
}

/** Extract Kimi's compaction summary from a `context.apply_compaction` record. */
export function kimiCompactionSummary(record: Record<string, unknown>): string | undefined {
  for (const key of ['summary', 'contextSummary']) {
    const value = record[key];
    if (typeof value === 'string') {
      const text = value.trim();
      if (text !== '') return text;
    } else if (value !== undefined) {
      const text = textFromContent(value).trim();
      if (text !== '') return text;
    }
  }
  return undefined;
}

/** Text of a Gemini chat record's content/message/parts field. */
export function geminiRecordText(record: Record<string, unknown>): string {
  for (const key of ['content', 'message', 'parts']) {
    if (record[key] === undefined) continue;
    const text = textFromContent(record[key]);
    if (text !== '') return text;
  }
  return '';
}

/** A Gemini compaction summary user message carries a `<state_snapshot>` block. */
export function geminiCompactionSummary(record: Record<string, unknown>): string | undefined {
  if (record.type !== 'user') return undefined;
  const text = geminiRecordText(record).trim();
  if (!text.includes(GEMINI_SUMMARY_TAG)) return undefined;
  return text;
}
