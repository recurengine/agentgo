import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isRecord } from '@agentgo/core/json';
import { geminiProjectDirs } from '../native-import/gemini.js';
import { parseRecord, readNewLines } from './common.js';
import { geminiCompactionSummary } from './records.js';
import type { CompactionContext, CompactionMonitor, CompactionObservation } from './types.js';

const MAX_CHAT_BYTES = 64 * 1024 * 1024;

function geminiHomes(ctx: CompactionContext): string[] {
  const configured = ctx.env.GEMINI_CLI_HOME?.trim();
  if (configured) {
    // Gemini CLI treats GEMINI_CLI_HOME as the user home and keeps state in
    // its `.gemini` subdirectory; keep the direct directory as a fallback for
    // older layouts.
    const nested = join(configured, '.gemini');
    return nested === configured ? [configured] : [nested, configured];
  }
  return [join(homedir(), '.gemini')];
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}



function messageId(record: Record<string, unknown>, text: string): string {
  if (typeof record.id === 'string' && record.id !== '') return record.id;
  return createHash('sha1').update(text).digest('hex');
}

function readWholeJsonl(path: string): Record<string, unknown>[] | null {
  let raw: string;
  try {
    const stat = statSync(path);
    if (stat.size > MAX_CHAT_BYTES) return null;
    raw = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const records: Record<string, unknown>[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    const record = parseRecord(line);
    if (record !== null) records.push(record);
  }
  return records;
}

function readWholeJson(path: string): Record<string, unknown>[] | null {
  let raw: string;
  try {
    const stat = statSync(path);
    if (stat.size > MAX_CHAT_BYTES) return null;
    raw = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !Array.isArray(value.messages)) return null;
    return value.messages.filter((message): message is Record<string, unknown> =>
      isRecord(message),
    );
  } catch {
    return null;
  }
}

function chatMatches(path: string, sessionId: string): boolean {
  if (path.includes(sessionId)) return true;
  if (path.endsWith('.json')) {
    try {
      const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
      return isRecord(value) && value.sessionId === sessionId;
    } catch {
      return false;
    }
  }
  const read = readNewLines(path, 0);
  const first = read?.lines[0];
  if (first === undefined) return false;
  const record = parseRecord(first);
  return record !== null && record.sessionId === sessionId;
}

function findGeminiChatFile(homes: readonly string[], cwd: string, sessionId: string): string | null {
  const hash = createHash('sha256').update(cwd).digest('hex');
  for (const home of homes) {
    const dirs = new Set<string>([hash]);
    const projects = geminiProjectDirs(home);
    for (const [slug, path] of projects) {
      if (path === cwd) dirs.add(slug);
    }
    for (const dir of dirs) {
      const found = scanChatsDir(join(home, 'tmp', dir, 'chats'), sessionId);
      if (found !== null) return found;
    }
    let tmpDirs: string[];
    try {
      tmpDirs = readdirSync(join(home, 'tmp')).sort();
    } catch {
      continue;
    }
    for (const dir of tmpDirs) {
      const found = scanChatsDir(join(home, 'tmp', dir, 'chats'), sessionId);
      if (found !== null) return found;
    }
  }
  return null;
}

function scanChatsDir(chatsDir: string, sessionId: string): string | null {
  let names: string[];
  try {
    names = readdirSync(chatsDir)
      .filter((name) => /^session-.*\.(json|jsonl)$/.test(name))
      .sort()
      .reverse();
  } catch {
    return null;
  }
  for (const name of names) {
    const path = join(chatsDir, name);
    if (!isFile(path)) continue;
    if (chatMatches(path, sessionId)) return path;
  }
  return null;
}

function summaryObservations(records: readonly Record<string, unknown>[], seen: Set<string>): CompactionObservation[] {
  const observations: CompactionObservation[] = [];
  for (const record of records) {
    const text = geminiCompactionSummary(record);
    if (text === undefined) continue;
    const id = messageId(record, text);
    if (seen.has(id)) continue;
    seen.add(id);
    observations.push({ summary: text });
  }
  return observations;
}

/**
 * Watch Gemini CLI's chat file for the summary message it writes back when it
 * compresses automatically. Automatic compression is the only compaction path
 * exposed through Gemini's experimental ACP.
 */
export function createGeminiCompactionMonitor(ctx: CompactionContext): CompactionMonitor {
  const homes = geminiHomes(ctx);
  let path: string | null = findGeminiChatFile(homes, ctx.workspacePath, ctx.sessionId);
  const seen = new Set<string>();
  let offset = 0;
  let lastStamp = '';
  if (path !== null) {
    if (path.endsWith('.json')) {
      const records = readWholeJson(path);
      if (records !== null) summaryObservations(records, seen);
    } else {
      const records = readWholeJsonl(path);
      if (records !== null) summaryObservations(records, seen);
    }
    offset = statOrZero(path);
    lastStamp = stampOf(path);
  }
  let disposed = false;

  return {
    poll(): CompactionObservation[] {
      if (disposed) return [];
      if (path === null) {
        path = findGeminiChatFile(homes, ctx.workspacePath, ctx.sessionId);
        if (path === null) return [];
        offset = 0;
        lastStamp = '';
      }
      if (path.endsWith('.json')) {
        const stamp = stampOf(path);
        if (stamp === lastStamp) return [];
        lastStamp = stamp;
        const records = readWholeJson(path);
        if (records === null) return [];
        return summaryObservations(records, seen);
      }
      const read = readNewLines(path, offset);
      if (read === null) return [];
      offset = read.nextOffset;
      const records: Record<string, unknown>[] = [];
      for (const line of read.lines) {
        const record = parseRecord(line);
        if (record !== null) records.push(record);
      }
      return summaryObservations(records, seen);
    },
    dispose(): void {
      disposed = true;
    },
  };
}

function statOrZero(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function stampOf(path: string): string {
  try {
    const stat = statSync(path);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return '';
  }
}
