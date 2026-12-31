import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileSize, observation, parseRecord, readNewLines } from './common.js';
import { kimiCompactionSummary } from './records.js';
import type { CompactionContext, CompactionMonitor, CompactionObservation } from './types.js';

function kimiHome(ctx: CompactionContext): string {
  return ctx.configDir ?? ctx.env.KIMI_CODE_HOME ?? join(homedir(), '.kimi-code');
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function findKimiWire(home: string, sessionId: string): string | null {
  const root = join(home, 'sessions');
  const direct = join(root, sessionId, 'agents', 'main', 'wire.jsonl');
  if (isFile(direct)) return direct;
  let workspaces: string[];
  try {
    workspaces = readdirSync(root).sort();
  } catch {
    return null;
  }
  for (const workspace of workspaces) {
    if (workspace.startsWith('.')) continue;
    const candidate = join(root, workspace, sessionId, 'agents', 'main', 'wire.jsonl');
    if (isFile(candidate)) return candidate;
  }
  return null;
}


/**
 * Watch Kimi CLI's main-agent wire journal for `context.apply_compaction`
 * records, which it writes for both `/compact` and automatic compaction.
 */
export function createKimiCompactionMonitor(ctx: CompactionContext): CompactionMonitor {
  const home = kimiHome(ctx);
  let path: string | null = findKimiWire(home, ctx.sessionId);
  let offset = path === null ? 0 : (fileSize(path) ?? 0);
  let disposed = false;

  return {
    poll(): CompactionObservation[] {
      if (disposed) return [];
      if (path === null) {
        path = findKimiWire(home, ctx.sessionId);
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
        const type = record.type;
        if (type !== 'context.apply_compaction') continue;
        observations.push(observation(kimiCompactionSummary(record)));
      }
      return observations;
    },
    dispose(): void {
      disposed = true;
    },
  };
}
