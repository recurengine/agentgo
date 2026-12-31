import { closeSync, fstatSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { isRecord } from '@agentgo/core/json';
import { NATIVE_IMPORT_MAX_SOURCE_BYTES, NativeImportError } from './native-import.js';

/** Default text limit for provider-native previews and tool output. */
export const NATIVE_TEXT_MAX_CHARS = 32 * 1024;

export function parseJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export function parseJsonLines(text: string): Record<string, unknown>[] {
  const lines: Record<string, unknown>[] = [];
  for (const raw of text.split('\n')) {
    const value = parseJson(raw);
    if (value !== null) lines.push(value);
  }
  return lines;
}

export function readTextFile(path: string, limit = NATIVE_IMPORT_MAX_SOURCE_BYTES): string {
  const stat = statSync(path);
  if (!stat.isFile()) throw new NativeImportError('unreadable', `${path} is not a file`);
  if (stat.size > limit) {
    throw new NativeImportError('session_too_large', `${path} exceeds ${limit} bytes`);
  }
  return readChunk(path, 0, stat.size);
}

export function readChunk(path: string, position: number, length: number): string {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, Math.min(position, size));
    const count = Math.min(length, size - start);
    if (count <= 0) return '';
    const buffer = Buffer.alloc(count);
    readSync(fd, buffer, 0, count, start);
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

export function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function listDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

export function listFiles(path: string, suffix?: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => suffix === undefined || name.endsWith(suffix));
  } catch {
    return [];
  }
}

export function listDirectories(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

export function safeSegment(value: string): boolean {
  return value !== '' && value !== '.' && value !== '..' && /^[A-Za-z0-9._-]+$/.test(value);
}

export function truncate(text: string, limit = NATIVE_TEXT_MAX_CHARS): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n…[truncated]`;
}

export function previewOf(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length <= 200 ? collapsed : `${collapsed.slice(0, 199)}…`;
}

export function titleOf(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length <= 80 ? collapsed : collapsed.slice(0, 80);
}

export function nameFromPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
