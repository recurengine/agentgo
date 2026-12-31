import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { isRecord } from '@agentgo/core/json';
import { observation, parseRecord, textFromContent } from './common.js';
import type { CompactionContext, CompactionMonitor, CompactionObservation } from './types.js';

const MAX_SESSION_BYTES = 64 * 1024 * 1024;

function deepseekHome(ctx: CompactionContext): string {
  return ctx.configDir ?? ctx.env.DSH_HOME ?? join(homedir(), '.dsh');
}

function sessionFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.startsWith('session.') && name.endsWith('.jsonl.zstd'))
      .sort();
  } catch {
    return [];
  }
}

function findDeepseekSessionFile(home: string, sessionId: string): string | null {
  const root = join(home, 'sessions');
  const direct = sessionFiles(join(root, sessionId));
  if (direct.length > 0) return join(root, sessionId, direct[direct.length - 1] as string);
  let projects: string[];
  try {
    projects = readdirSync(root).sort();
  } catch {
    return null;
  }
  for (const project of projects) {
    const dir = join(root, project, sessionId);
    const files = sessionFiles(dir);
    if (files.length > 0) return join(dir, files[files.length - 1] as string);
  }
  return null;
}

export function deepseekCompactionSummary(record: Record<string, unknown>): string | undefined {
  if (record.type !== 'compaction/summary') return undefined;
  const data = isRecord(record.data) ? record.data : record;
  const rawSummary = data.summary ?? record.summary;
  if (typeof rawSummary === 'string') return rawSummary.trim();
  return textFromContent(rawSummary).trim();
}

function readSummaries(path: string): string[] | null {
  let raw: Buffer;
  try {
    const stat = statSync(path);
    if (stat.size > MAX_SESSION_BYTES) return null;
    raw = readFileSync(path);
  } catch {
    return null;
  }
  let text: string;
  try {
    text = zstdDecompressSync(raw, { maxOutputLength: MAX_SESSION_BYTES }).toString('utf8');
  } catch {
    return null;
  }
  const summaries: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const record = parseRecord(line);
    if (record === null) continue;
    const summary = deepseekCompactionSummary(record);
    if (summary !== undefined) summaries.push(summary);
  }
  return summaries;
}

/**
 * Watch a DeepSeek Harness session log for `compaction/summary` events. The
 * CLI compacts automatically; ACP does not expose a `/compact` command.
 */
export function createDeepseekCompactionMonitor(ctx: CompactionContext): CompactionMonitor {
  const home = deepseekHome(ctx);
  let path: string | null = findDeepseekSessionFile(home, ctx.sessionId);
  let seen = 0;
  let lastStamp = '';
  if (path !== null) {
    seen = readSummaries(path)?.length ?? 0;
    try {
      const stat = statSync(path);
      lastStamp = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      lastStamp = '';
    }
  }
  let disposed = false;

  return {
    poll(): CompactionObservation[] {
      if (disposed) return [];
      if (path === null) {
        path = findDeepseekSessionFile(home, ctx.sessionId);
        if (path === null) return [];
        seen = 0;
        lastStamp = '';
      }
      let stamp: string;
      try {
        const stat = statSync(path);
        stamp = `${stat.mtimeMs}:${stat.size}`;
      } catch {
        return [];
      }
      if (stamp === lastStamp) return [];
      const summaries = readSummaries(path);
      if (summaries === null) return [];
      lastStamp = stamp;
      if (summaries.length <= seen) {
        seen = summaries.length;
        return [];
      }
      const fresh = summaries.slice(seen);
      seen = summaries.length;
      return fresh.map((summary) => observation(summary));
    },
    dispose(): void {
      disposed = true;
    },
  };
}
