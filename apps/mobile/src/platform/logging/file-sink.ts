import type { LogRecord, LogSink } from './types.js';
import { formatLogLine } from './format.js';
import {
  ExpoLogFileStore,
  LOG_PREFIX,
  type LogFileEntry,
  type LogFileStore,
} from './file-store.js';

const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FILES = 10;
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const EXPORT_MAX_FILES = 3;
const EXPORT_MAX_CHARS = 1_000_000;

export interface FileLogSinkOptions {
  store?: LogFileStore;
  now?: () => number;
  maxFileBytes?: number;
  maxFiles?: number;
  maxAge?: number;
}

export interface ExportedLogBundle {
  uri: string;
  name: string;
  length: number;
}

interface ParsedLogName {
  date: number;
  index: number;
}

function parseLogName(name: string): ParsedLogName | null {
  const match = /^agentgo-(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?\.log$/.exec(name);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null;
  }
  return {
    date: new Date(year, month - 1, day).getTime(),
    index: match[4] === undefined ? 0 : Number(match[4]),
  };
}

function parseLogDate(name: string): number | null {
  return parseLogName(name)?.date ?? null;
}

function datePart(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function newestFirst(entries: readonly LogFileEntry[]): LogFileEntry[] {
  return [...entries].sort((left, right) => {
    const leftFile = parseLogName(left.name);
    const rightFile = parseLogName(right.name);
    if (leftFile !== null && rightFile !== null) {
      return rightFile.date - leftFile.date || rightFile.index - leftFile.index;
    }
    return left.name < right.name ? 1 : -1;
  });
}

/**
 * Appends formatted log lines to daily files. Lines are serialized through one
 * promise chain so writes never interleave. A failed write is swallowed: log
 * persistence must never break the app.
 */
export class FileLogSink implements LogSink {
  private readonly store: LogFileStore;
  private readonly now: () => number;
  private readonly maxFileBytes: number;
  private readonly maxFiles: number;
  private readonly maxAge: number;
  private queue: Promise<void> = Promise.resolve();
  private initialized = false;

  constructor(options: FileLogSinkOptions = {}) {
    this.store = options.store ?? new ExpoLogFileStore();
    this.now = options.now ?? Date.now;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    this.maxAge = options.maxAge ?? DEFAULT_MAX_AGE_MS;
  }

  write(record: LogRecord): void {
    const line = formatLogLine(record);
    this.queue = this.queue
      .then(() => this.append(line))
      .catch(() => undefined);
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  async exportBundle(): Promise<ExportedLogBundle> {
    await this.flush();
    const entries = newestFirst(this.store.list()).slice(0, EXPORT_MAX_FILES);
    const parts: string[] = [];
    for (const entry of entries) {
      try {
        parts.push(`== ${entry.name} ==\n${await this.store.read(entry.name)}`);
      } catch {
        parts.push(`== ${entry.name} ==\n[unreadable]`);
      }
    }
    let content = parts.join('\n');
    if (content.length > EXPORT_MAX_CHARS) {
      content = content.slice(content.length - EXPORT_MAX_CHARS);
    }
    if (content.length === 0) content = 'agentgo diagnostic log\n(no entries)\n';
    const stamp = new Date(this.now())
      .toISOString()
      .replace(/[:.]/g, '-');
    const name = `${LOG_PREFIX}feedback-${stamp}.log`;
    const uri = await this.store.writeTemp(name, content);
    return { uri, name, length: content.length };
  }

  private async append(line: string): Promise<void> {
    if (!this.initialized) {
      this.store.ensureReady();
      this.cleanup();
      this.initialized = true;
    }
    const name = this.pickFile(line.length);
    await this.store.append(name, `${line}\n`);
  }

  private pickFile(incomingBytes: number): string {
    const base = `${LOG_PREFIX}${datePart(this.now())}`;
    const entries = this.store.list();
    for (let index = 0; index < 1_000; index += 1) {
      const name = index === 0 ? `${base}.log` : `${base}.${index}.log`;
      const entry = entries.find((item) => item.name === name);
      if (entry === undefined || entry.size + incomingBytes <= this.maxFileBytes) {
        return name;
      }
    }
    return `${base}.log`;
  }

  private cleanup(): void {
    const cutoff = this.now() - this.maxAge;
    const entries = newestFirst(this.store.list());
    for (const [index, entry] of entries.entries()) {
      const created = parseLogDate(entry.name);
      const tooOld = created !== null && created < cutoff;
      if (index >= this.maxFiles || tooOld) {
        try {
          this.store.delete(entry.name);
        } catch {
          // Cleanup is best effort; the next write still proceeds.
        }
      }
    }
  }
}
