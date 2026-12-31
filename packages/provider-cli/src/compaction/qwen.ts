import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sanitizeCwd } from '../native-import/qwen.js';
import { fileSize, observation, parseRecord, readNewLines } from './common.js';
import { qwenCompactionSummary } from './records.js';
import type { CompactionContext, CompactionMonitor, CompactionObservation } from './types.js';


function qwenHome(ctx: CompactionContext): string {
  return ctx.configDir ?? ctx.env.QWEN_HOME ?? join(homedir(), '.qwen');
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function chatFileMatches(path: string, sessionId: string): boolean {
  const read = readNewLines(path, 0);
  const first = read?.lines[0];
  if (first === undefined) return false;
  const record = parseRecord(first);
  return record !== null && record.sessionId === sessionId;
}

function findQwenChatFile(home: string, cwd: string, sessionId: string): string | null {
  const direct = join(home, 'projects', sanitizeCwd(cwd), 'chats', `${sessionId}.jsonl`);
  if (isFile(direct)) return direct;
  const projectsDir = join(home, 'projects');
  let projects: string[];
  try {
    projects = readdirSync(projectsDir).sort();
  } catch {
    return null;
  }
  for (const project of projects) {
    const candidate = join(projectsDir, project, 'chats', `${sessionId}.jsonl`);
    if (isFile(candidate)) return candidate;
  }
  for (const project of projects) {
    const chatsDir = join(projectsDir, project, 'chats');
    let files: string[];
    try {
      files = readdirSync(chatsDir).filter((name) => name.endsWith('.jsonl')).sort();
    } catch {
      continue;
    }
    for (const name of files) {
      const path = join(chatsDir, name);
      if (chatFileMatches(path, sessionId)) return path;
    }
  }
  return null;
}

/**
 * Watch Qwen Code's chat JSONL for `system/chat_compression` records, which it
 * writes for both `/compress` and automatic compression.
 */
export function createQwenCompactionMonitor(ctx: CompactionContext): CompactionMonitor {
  const home = qwenHome(ctx);
  let path: string | null = findQwenChatFile(home, ctx.workspacePath, ctx.sessionId);
  let offset = path === null ? 0 : (fileSize(path) ?? 0);
  let disposed = false;

  return {
    poll(): CompactionObservation[] {
      if (disposed) return [];
      if (path === null) {
        path = findQwenChatFile(home, ctx.workspacePath, ctx.sessionId);
        if (path === null) return [];
        offset = 0;
      }
      const read = readNewLines(path, offset);
      if (read === null) return [];
      offset = read.nextOffset;
      const observations: CompactionObservation[] = [];
      for (const line of read.lines) {
        const record = parseRecord(line);
        if (record === null) continue;
        if (record.type !== 'system' || record.subtype !== 'chat_compression') continue;
        observations.push(observation(qwenCompactionSummary(record)));
      }
      return observations;
    },
    dispose(): void {
      disposed = true;
    },
  };
}
