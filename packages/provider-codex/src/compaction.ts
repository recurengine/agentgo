import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isRecord } from '@agentgo/core/json';
import { walkCodexRollouts } from './rollout-files.js';

/** Upper bound for the rollout bytes read after a compaction. */
const MAX_ROLLOUT_DELTA_BYTES = 64 * 1024 * 1024;

export interface CodexRolloutMark {
  codexHome: string;
  threadId: string;
  /** Rollout path captured before compaction, when it could be located. */
  path: string | null;
  /** Byte offset where content appended by the compaction starts. */
  offset: number;
}

export interface CodexCompactionObservation {
  /** Summary Codex wrote for this compaction, when present. */
  summary?: string;
}

export interface CodexCompactionWatcher {
  /** New compactions appended since the previous poll, in rollout order. */
  poll(): CodexCompactionObservation[];
  dispose(): void;
}

/** Locate the rollout file whose name ends with `-<threadId>.jsonl`. */
export function findCodexRolloutPath(codexHome: string, threadId: string): string | null {
  if (threadId.length === 0) return null;
  const suffix = `-${threadId}.jsonl`;
  let best: { path: string; mtime: number } | null = null;
  for (const path of walkCodexRollouts(join(codexHome, 'sessions'))) {
    if (!basename(path).endsWith(suffix)) continue;
    try {
      const mtime = statSync(path).mtimeMs;
      if (best === null || mtime >= best.mtime) best = { path, mtime };
    } catch {
      // Skip unreadable rollouts.
    }
  }
  return best?.path ?? null;
}

/**
 * Snapshot the rollout size before a `/compact` so the post-compaction read
 * only parses records appended by this compaction.
 */
export function markCodexRollout(codexHome: string, threadId: string): CodexRolloutMark {
  const path = findCodexRolloutPath(codexHome, threadId);
  if (path === null) return { codexHome, threadId, path: null, offset: 0 };
  try {
    return { codexHome, threadId, path, offset: statSync(path).size };
  } catch {
    return { codexHome, threadId, path: null, offset: 0 };
  }
}

export function parseCodexCompactedLine(value: unknown): CodexCompactionObservation | null {
  if (!isRecord(value) || value.type !== 'compacted') return null;
  const payload = isRecord(value.payload) ? value.payload : undefined;
  const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
  return message.length === 0 ? {} : { summary: message };
}

/** Parse `compacted` records out of a rollout text chunk. */
export function parseCompactedRecords(text: string): CodexCompactionObservation[] {
  const observations: CodexCompactionObservation[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length === 0 || !line.includes('"compacted"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const observation = parseCodexCompactedLine(parsed);
    if (observation !== null) observations.push(observation);
  }
  return observations;
}

/**
 * Read the summary Codex wrote to its rollout for a compaction. Codex records
 * `{"type":"compacted","payload":{"message":"<summary>",...}}`; only the
 * records appended after the mark are considered so an older compaction's
 * summary is never returned. Returns undefined when nothing new is readable.
 */
export function readCodexCompactionSummary(mark: CodexRolloutMark): string | undefined {
  const path = mark.path ?? findCodexRolloutPath(mark.codexHome, mark.threadId);
  if (path === null) return undefined;
  const start = mark.path === path ? mark.offset : 0;
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return undefined;
  }
  try {
    const size = fstatSync(fd).size;
    if (size <= start) return undefined;
    const length = size - start;
    if (length > MAX_ROLLOUT_DELTA_BYTES) return undefined;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const count = readSync(fd, buffer, read, length - read, start + read);
      if (count <= 0) break;
      read += count;
    }
    const observations = parseCompactedRecords(buffer.subarray(0, read).toString('utf8'));
    let summary: string | undefined;
    for (const observation of observations) {
      if (observation.summary !== undefined) summary = observation.summary;
    }
    return summary;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Watch a thread's rollout for new `compacted` records during a turn. Covers
 * both explicit `/compact` and Codex's automatic context compaction, and reads
 * only complete lines appended since the previous poll.
 */
export function createCodexCompactionWatcher(input: {
  codexHome: string;
  threadId: string;
  mark?: CodexRolloutMark;
}): CodexCompactionWatcher {
  const initial = input.mark ?? markCodexRollout(input.codexHome, input.threadId);
  const cursor: { path: string | null; offset: number } = {
    path: initial.path,
    offset: initial.offset,
  };
  let disposed = false;

  return {
    poll(): CodexCompactionObservation[] {
      if (disposed) return [];
      let path = cursor.path;
      if (path === null) {
        path = findCodexRolloutPath(input.codexHome, input.threadId);
        if (path === null) return [];
        cursor.path = path;
        cursor.offset = 0;
      }
      let fd: number;
      try {
        fd = openSync(path, 'r');
      } catch {
        return [];
      }
      try {
        const size = fstatSync(fd).size;
        if (size < cursor.offset) cursor.offset = 0;
        if (size === cursor.offset) return [];
        const length = Math.min(size - cursor.offset, MAX_ROLLOUT_DELTA_BYTES);
        if (length <= 0) return [];
        const buffer = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
          const count = readSync(fd, buffer, read, length - read, cursor.offset + read);
          if (count <= 0) break;
          read += count;
        }
        const chunk = buffer.subarray(0, read);
        const lastNewline = chunk.lastIndexOf(0x0a);
        if (lastNewline < 0) {
          if (read === MAX_ROLLOUT_DELTA_BYTES) cursor.offset += read;
          return [];
        }
        const complete = chunk.subarray(0, lastNewline).toString('utf8');
        cursor.offset += lastNewline + 1;
        return parseCompactedRecords(complete);
      } catch {
        return [];
      } finally {
        closeSync(fd);
      }
    },
    dispose(): void {
      disposed = true;
    },
  };
}
