import { timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveWorkspaceMedia } from '../sessions/inspect.js';

export const SESSION_MEDIA_PATH = '/session-media';

export interface SessionMediaOptions {
  token: string;
  workspaceFor(sessionId: string): string;
}

interface ByteRange {
  start: number;
  end: number;
}

function tokenMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isSessionMediaRequest(request: IncomingMessage): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  try {
    return new URL(request.url ?? '/', 'http://127.0.0.1').pathname === SESSION_MEDIA_PATH;
  } catch {
    return false;
  }
}

/** Parse a single `bytes=start-end` / `bytes=start-` / `bytes=-suffix` range. */
export function parseByteRange(value: string, size: number): ByteRange | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (match === null) return null;
  const startText = match[1] ?? '';
  const endText = match[2] ?? '';
  if (startText.length === 0 && endText.length === 0) return null;
  let start: number;
  let end: number;
  if (startText.length === 0) {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startText);
    end = endText.length === 0 ? size - 1 : Number(endText);
  }
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    start >= size
  ) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

function fail(response: ServerResponse, status: number, message: string): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(message);
}

/**
 * Streams a workspace image or video to the local desktop renderer with HTTP
 * range support, so large videos never travel as one RPC message.
 */
export async function handleSessionMediaRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: SessionMediaOptions,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(request.url ?? '/', 'http://127.0.0.1');
  } catch {
    fail(response, 400, 'invalid request');
    return;
  }
  if (!tokenMatches(options.token, url.searchParams.get('token') ?? '')) {
    fail(response, 401, 'unauthorized');
    return;
  }
  const sessionId = url.searchParams.get('sessionId') ?? '';
  const path = url.searchParams.get('path') ?? '';
  if (sessionId.length === 0 || path.length === 0) {
    fail(response, 400, 'sessionId and path are required');
    return;
  }
  let workspace: string;
  try {
    workspace = options.workspaceFor(sessionId);
  } catch {
    fail(response, 404, 'session not found');
    return;
  }
  const media = await resolveWorkspaceMedia(workspace, path);
  if ('error' in media) {
    fail(response, 404, media.error);
    return;
  }

  const headers: Record<string, string | number> = {
    'Content-Type': media.mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'Access-Control-Allow-Origin': '*',
  };
  if (request.method === 'HEAD') {
    response.writeHead(200, { ...headers, 'Content-Length': media.size });
    response.end();
    return;
  }

  const rangeHeader = request.headers.range;
  const range = rangeHeader === undefined ? null : parseByteRange(rangeHeader, media.size);
  if (rangeHeader !== undefined && range === null) {
    response.writeHead(416, {
      ...headers,
      'Content-Range': `bytes */${media.size}`,
    });
    response.end();
    return;
  }

  const status = range === null ? 200 : 206;
  response.writeHead(status, {
    ...headers,
    'Content-Length': range === null ? media.size : range.end - range.start + 1,
    ...(range === null ? {} : { 'Content-Range': `bytes ${range.start}-${range.end}/${media.size}` }),
  });
  const stream =
    range === null
      ? createReadStream(media.filePath)
      : createReadStream(media.filePath, { start: range.start, end: range.end });
  stream.on('error', () => {
    response.destroy();
  });
  response.on('close', () => {
    if (!response.writableFinished) stream.destroy();
  });
  stream.pipe(response);
}
