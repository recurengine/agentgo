import { closeSync, openSync, readSync, statSync } from 'node:fs';

export interface NdjsonTailChunk {
  entries: Array<Record<string, unknown>>;
  /** Byte offset of the next unread line. */
  nextOffset: number;
  size: number;
}

/**
 * Read complete NDJSON lines from `offset` without loading the whole file.
 * A partial trailing line is left unread until the next poll. Malformed lines
 * are skipped but consumed so one bad line cannot block the transcript.
 */
export function readNdjsonTail(filePath: string, offset: number): NdjsonTailChunk {
  const size = statSync(filePath).size;
  const start = size < offset ? 0 : offset;
  if (start === size) return { entries: [], nextOffset: start, size };
  const length = size - start;
  const buffer = Buffer.allocUnsafe(length);
  const fd = openSync(filePath, 'r');
  let read = 0;
  try {
    while (read < length) {
      const chunk = readSync(fd, buffer, read, length - read, start + read);
      if (chunk <= 0) break;
      read += chunk;
    }
  } finally {
    closeSync(fd);
  }
  const slice = read === length ? buffer : buffer.subarray(0, read);
  const lastNewline = slice.lastIndexOf(0x0a);
  if (lastNewline < 0) return { entries: [], nextOffset: start, size };
  const entries: Array<Record<string, unknown>> = [];
  for (const line of slice.subarray(0, lastNewline).toString('utf8').split('\n')) {
    if (line.trim().length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as { type?: unknown }).type === 'string'
      ) {
        entries.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Skip malformed lines but advance past them.
    }
  }
  return { entries, nextOffset: start + lastNewline + 1, size };
}
