import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { isRecord } from '@agentgo/core/json';
import type { CompactionObservation } from './types.js';

/** Per-poll read cap; one compaction record is always far smaller. */
export const MAX_COMPACTION_READ_BYTES = 16 * 1024 * 1024;

export interface LineRead {
  lines: string[];
  nextOffset: number;
}

/** Read complete appended lines from a byte offset; never throws. */
export function readNewLines(path: string, offset: number): LineRead | null {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    let start = offset;
    if (size < start) start = 0;
    if (size === start) return { lines: [], nextOffset: start };
    const length = Math.min(size - start, MAX_COMPACTION_READ_BYTES);
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const count = readSync(fd, buffer, read, length - read, start + read);
      if (count <= 0) break;
      read += count;
    }
    if (read === 0) return { lines: [], nextOffset: start };
    const chunk = buffer.subarray(0, read);
    const lastNewline = chunk.lastIndexOf(0x0a);
    if (lastNewline < 0) {
      // A partial line is still being written; retry from the same offset.
      if (read === MAX_COMPACTION_READ_BYTES) {
        return { lines: [], nextOffset: start + read };
      }
      return { lines: [], nextOffset: start };
    }
    const text = chunk.subarray(0, lastNewline).toString('utf8');
    const lines = text.split('\n').filter((line) => line.trim().length > 0);
    return { lines, nextOffset: start + lastNewline + 1 };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export function parseRecord(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** Join text parts from common CLI content shapes. */
export function textFromContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const entry of value) {
      const text = textFromContent(entry);
      if (text !== '') parts.push(text);
    }
    return parts.join('\n');
  }
  if (!isRecord(value)) return '';
  if (typeof value.text === 'string') return value.text;
  if (value.text !== undefined) {
    const text = textFromContent(value.text);
    if (text !== '') return text;
  }
  if (value.content !== undefined) return textFromContent(value.content);
  if (value.parts !== undefined) return textFromContent(value.parts);
  return '';
}

export function observation(summary: string | undefined): CompactionObservation {
  const trimmed = summary?.trim() ?? '';
  return trimmed.length === 0 ? {} : { summary: trimmed };
}

export function fileSize(path: string): number | null {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

/** Strip analysis blocks and a trailing instruction from a summary. */
export function cleanSummary(text: string, trailer?: string): string {
  let result = text
    .replace(/<analysis>[\s\S]*?<\/analysis>\s*/g, '')
    .replace(/<analysis>[\s\S]*$/g, '');
  if (trailer !== undefined) {
    const index = result.indexOf(trailer);
    if (index >= 0) result = result.slice(0, index);
  }
  return result.trim();
}
