import { readFile, rm } from 'node:fs/promises';
import { writeJsonAtomic } from '../atomic/index.js';

export interface EndpointInfo {
  version: string;
  /** Content-derived build identity of the running daemon seed. */
  buildId?: string;
  pid: number;
  port: number;
  token: string;
  startedAt: string;
}

/** Base URL for the loopback Daemon endpoint. */
export function daemonBaseUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function validateEndpoint(value: unknown): value is EndpointInfo {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.version === 'string' &&
    record.version.length > 0 &&
    (record.buildId === undefined || typeof record.buildId === 'string') &&
    typeof record.pid === 'number' &&
    Number.isInteger(record.pid) &&
    record.pid > 0 &&
    typeof record.port === 'number' &&
    Number.isInteger(record.port) &&
    record.port > 0 &&
    record.port <= 65535 &&
    typeof record.token === 'string' &&
    record.token.length >= 32 &&
    typeof record.startedAt === 'string' &&
    record.startedAt.length > 0
  );
}

export async function readEndpoint(filePath: string): Promise<EndpointInfo | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return validateEndpoint(parsed) ? parsed : null;
}

export async function writeEndpoint(filePath: string, endpoint: EndpointInfo): Promise<void> {
  if (!validateEndpoint(endpoint)) throw new Error('invalid endpoint payload');
  await writeJsonAtomic(filePath, endpoint, { mode: 0o600 });
}

export async function removeEndpoint(filePath: string): Promise<void> {
  await rm(filePath, { force: true });
}
