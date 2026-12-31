import { join } from 'node:path';
import { isRecord } from '@agentgo/core/json';

export { isRecord } from '@agentgo/core/json';
export {
  NATIVE_TEXT_MAX_CHARS as MAX_TEXT_CHARS,
  fileSize,
  isDirectory,
  isRegularFile,
  listDir,
  listDirectories,
  listFiles,
  nameFromPath,
  parseJson,
  previewOf,
  readChunk,
  readTextFile,
  safeSegment,
  titleOf,
  truncate,
} from '@agentgo/provider';

export function isAbsoluteLike(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value);
}

export function timestamp(value: unknown): number | undefined {
  // Proto int64 timestamps must be integers; native formats may carry
  // fractional seconds, so truncate at the boundary.
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value > 1_000_000_000_000 ? value : value * 1000);
  }
  if (typeof value === 'string' && value !== '') {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && /^\d+$/.test(value)) {
      return Math.trunc(numeric > 1_000_000_000_000 ? numeric : numeric * 1000);
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (isRecord(content)) {
    if (typeof content.text === 'string') return content.text;
    if (typeof content.content === 'string') return content.content;
    return '';
  }
  if (!Array.isArray(content)) return '';
  return content
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (isRecord(entry) && typeof entry.text === 'string') return entry.text;
      if (isRecord(entry) && typeof entry.content === 'string') return entry.content;
      return '';
    })
    .filter((text) => text !== '')
    .join('\n');
}

const INJECTED_PREFIXES = [
  '<environment_context>',
  '<session_context>',
  '<user_instructions>',
  '<turn_aborted>',
  '# AGENTS.md instructions',
  '<AGENTS.md',
  '[Conversation transcript]',
];

export function cleanUserText(content: unknown): string {
  const text = textFromContent(content).trim();
  if (text === '') return '';
  return INJECTED_PREFIXES.some((prefix) => text.startsWith(prefix)) ? '' : text;
}

export function jsonString(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function sortSessions<T extends { updatedAt: number; id: string }>(
  sessions: T[],
): T[] {
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

export function joinUnder(root: string, ...segments: string[]): string {
  return join(root, ...segments);
}
