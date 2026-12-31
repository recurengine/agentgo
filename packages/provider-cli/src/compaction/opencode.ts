import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isRecord } from '@agentgo/core/json';
import { textFromContent } from './common.js';
import type { CompactionContext, CompactionMonitor, CompactionObservation } from './types.js';

interface MessageRow {
  id: string;
  data: Record<string, unknown>;
}

function opencodeRoot(ctx: CompactionContext): string {
  const dataHome = ctx.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share');
  return join(dataHome, 'opencode');
}

function findDatabase(root: string): string | null {
  const preferred = join(root, 'opencode.db');
  if (existsSync(preferred)) return preferred;
  try {
    const candidates = readdirSync(root)
      .filter((name) => /^opencode.*\.db$/.test(name))
      .sort();
    return candidates.length === 0 ? null : join(root, candidates[0] as string);
  } catch {
    return null;
  }
}

function parseJson(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isCompactionMessage(data: Record<string, unknown>): boolean {
  return data.mode === 'compaction' || data.summary === true;
}

function messageCompleted(data: Record<string, unknown>): boolean {
  const time = isRecord(data.time) ? data.time : undefined;
  return time?.completed !== undefined && time.completed !== null;
}

function textFromParts(parts: readonly unknown[]): string {
  const texts: string[] = [];
  for (const raw of parts) {
    const part = parseJson(raw);
    if (part === null) continue;
    if (part.type !== 'text') continue;
    const text = typeof part.text === 'string' ? part.text : textFromContent(part);
    if (text.trim() !== '') texts.push(text);
  }
  return texts.join('\n').trim();
}

class DatabaseMonitor {
  private db: DatabaseSync | null = null;
  private readonly seen: Set<string>;

  constructor(
    private readonly path: string,
    private readonly sessionId: string,
  ) {
    this.seen = new Set(this.compactionRows().map((row) => row.id));
  }

  private connection(): DatabaseSync | null {
    if (this.db !== null) return this.db;
    try {
      this.db = new DatabaseSync(this.path, { readOnly: true });
      return this.db;
    } catch {
      return null;
    }
  }

  private compactionRows(): MessageRow[] {
    const db = this.connection();
    if (db === null) return [];
    try {
      const rows = db
        .prepare(
          'SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created ASC, id ASC',
        )
        .all(this.sessionId) as Array<{ id?: unknown; data?: unknown }>;
      const result: MessageRow[] = [];
      for (const row of rows) {
        if (typeof row.id !== 'string') continue;
        const data = parseJson(row.data);
        if (data === null || !isCompactionMessage(data)) continue;
        result.push({ id: row.id, data });
      }
      return result;
    } catch {
      this.db?.close();
      this.db = null;
      return [];
    }
  }

  private partsText(messageId: string): string {
    const db = this.connection();
    if (db === null) return '';
    try {
      const rows = db
        .prepare('SELECT data FROM part WHERE message_id = ? ORDER BY time_created ASC, id ASC')
        .all(messageId) as Array<{ data?: unknown }>;
      return textFromParts(rows.map((row) => row.data));
    } catch {
      return '';
    }
  }

  poll(): CompactionObservation[] {
    const observations: CompactionObservation[] = [];
    for (const row of this.compactionRows()) {
      if (this.seen.has(row.id)) continue;
      const summary = this.partsText(row.id);
      if (summary === '' && !messageCompleted(row.data)) continue;
      this.seen.add(row.id);
      observations.push(summary === '' ? {} : { summary });
    }
    return observations;
  }

  dispose(): void {
    this.db?.close();
    this.db = null;
  }
}

class JsonStorageMonitor {
  private readonly seen: Set<string>;

  constructor(
    private readonly root: string,
    private readonly sessionId: string,
  ) {
    this.seen = new Set(this.compactionIds());
  }

  private readJson(path: string): Record<string, unknown> | null {
    try {
      return parseJson(readFileSync(path, 'utf8'));
    } catch {
      return null;
    }
  }

  private messageFiles(): string[] {
    const dir = join(this.root, 'storage', 'message', this.sessionId);
    try {
      return readdirSync(dir)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => join(dir, name));
    } catch {
      return [];
    }
  }

  private compactionIds(): string[] {
    const ids: string[] = [];
    for (const path of this.messageFiles()) {
      const data = this.readJson(path);
      if (data === null || !isCompactionMessage(data)) continue;
      const id = typeof data.id === 'string' ? data.id : path;
      ids.push(id);
    }
    return ids;
  }

  private partsText(messageId: string): string {
    const dir = join(this.root, 'storage', 'part', messageId);
    let files: string[];
    try {
      files = readdirSync(dir)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => join(dir, name));
    } catch {
      return '';
    }
    return textFromParts(files.map((path) => this.readJson(path)));
  }

  poll(): CompactionObservation[] {
    const observations: CompactionObservation[] = [];
    for (const path of this.messageFiles()) {
      const data = this.readJson(path);
      if (data === null || !isCompactionMessage(data)) continue;
      const id = typeof data.id === 'string' ? data.id : path;
      if (this.seen.has(id)) continue;
      const summary = this.partsText(id);
      if (summary === '' && !messageCompleted(data)) continue;
      this.seen.add(id);
      observations.push(summary === '' ? {} : { summary });
    }
    return observations;
  }

  dispose(): void {}
}

/**
 * Watch opencode's local database (or legacy JSON storage) for assistant
 * messages created by compaction, which it writes for `/compact` and for
 * automatic compaction.
 */
export function createOpencodeCompactionMonitor(ctx: CompactionContext): CompactionMonitor {
  const root = opencodeRoot(ctx);
  const dbPath = findDatabase(root);
  const monitor: { current: DatabaseMonitor | JsonStorageMonitor | null } = { current: null };
  if (dbPath !== null) {
    try {
      monitor.current = new DatabaseMonitor(dbPath, ctx.sessionId);
    } catch {
      monitor.current = null;
    }
  }
  if (monitor.current === null) {
    monitor.current = new JsonStorageMonitor(root, ctx.sessionId);
  }
  let disposed = false;
  return {
    poll(): CompactionObservation[] {
      if (disposed) return [];
      try {
        return monitor.current?.poll() ?? [];
      } catch {
        return [];
      }
    },
    dispose(): void {
      disposed = true;
      monitor.current?.dispose();
      monitor.current = null;
    },
  };
}
