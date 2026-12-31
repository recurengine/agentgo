import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import {
  NATIVE_IMPORT_MAX_LINES,
  NATIVE_IMPORT_MAX_SOURCE_BYTES,
  NativeImportError,
  NativeImportLineBuilder,
  type NativeImportPayload,
  type NativeImportProject,
  type NativeImportSessionSummary,
  type NativeSessionSource,
} from '@agentgo/provider';
import { deepseekCompactionSummary } from '../compaction/deepseek.js';
import {
  cleanUserText,
  isAbsoluteLike,
  isRecord,
  jsonString,
  listDirectories,
  nameFromPath,
  parseJson,
  previewOf,
  titleOf,
  truncate,
  timestamp,
} from './helpers.js';

const SCAN_TTL_MS = 60_000;
const SESSION_FILE = 'session.v4.jsonl.zstd';

export interface DeepseekNativeImportOptions {
  dshHome: string;
}

interface DshEvent {
  line: Record<string, unknown>;
  data: Record<string, unknown>;
  time: number;
}

interface DshSession {
  path: string;
  id: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  titleIsFallback: boolean;
  firstUserText: string;
  lastUserAt: number;
  events: DshEvent[];
}

function decompress(path: string): string {
  let raw: Buffer;
  try {
    raw = readTextFileBuffer(path);
  } catch (error) {
    if (error instanceof NativeImportError) throw error;
    throw new NativeImportError('unreadable', 'cannot read DSH session');
  }
  let output: Buffer;
  try {
    output = zstdDecompressSync(raw, { maxOutputLength: NATIVE_IMPORT_MAX_SOURCE_BYTES });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.toLowerCase().includes('output') || message.toLowerCase().includes('size')) {
      throw new NativeImportError('session_too_large', 'DSH session decompresses too large');
    }
    throw new NativeImportError('unreadable', `invalid DSH session: ${message}`);
  }
  return output.toString('utf8');
}

function readTextFileBuffer(path: string): Buffer {
  const stat = statSync(path);
  if (stat.size > NATIVE_IMPORT_MAX_SOURCE_BYTES) {
    throw new NativeImportError('session_too_large', 'DSH session file too large');
  }
  return readFileSync(path);
}

function parseSession(path: string): DshSession | null {
  const text = decompress(path);
  const lines = text.split('\n');
  const events: DshEvent[] = [];
  let header: Record<string, unknown> | null = null;
  let title = '';
  let titleIsFallback = false;
  let firstUserText = '';
  let createdAt = 0;
  let updatedAt = 0;
  let lastUserAt = 0;
  for (const raw of lines) {
    if (raw.trim() === '') continue;
    const line = parseJson(raw);
    if (line === null) continue;
    if (events.length >= NATIVE_IMPORT_MAX_LINES) {
      throw new NativeImportError('session_too_large', 'DSH session has too many events');
    }
    if (line.type === 'session' && header === null) {
      header = line;
      createdAt = timestamp(line.createdAt) ?? 0;
      continue;
    }
    const time = timestamp(line.time) ?? 0;
    if (time > updatedAt) updatedAt = time;
    const data = isRecord(line.data) ? line.data : {};
    events.push({ line, data, time });
    if (line.type === 'user/message') {
      const text = cleanUserText(data.content);
      if (text !== '' && firstUserText === '') firstUserText = text;
      if (text !== '' && time > lastUserAt) lastUserAt = time;
    } else if (line.type === 'session/title') {
      if (typeof data.title === 'string' && data.title !== '') {
        title = data.title;
        titleIsFallback = isRecord(data.source) && data.source.kind === 'fallback';
      }
    }
  }
  if (header === null) return null;
  const id =
    typeof header.id === 'string'
      ? header.id
      : nameFromPath(dirname(path));
  const cwd = typeof header.cwd === 'string' ? header.cwd : '';
  if (id === '' || cwd === '' || !isAbsoluteLike(cwd)) return null;
  if (createdAt === 0) createdAt = updatedAt;
  if (updatedAt === 0) createdAt = updatedAt = Date.now();
  if (lastUserAt === 0) lastUserAt = updatedAt;
  return {
    path,
    id,
    cwd,
    createdAt,
    updatedAt,
    title,
    titleIsFallback,
    firstUserText,
    lastUserAt,
    events,
  };
}

function sessionFilePaths(root: string): string[] {
  const files: string[] = [];
  for (const projectDir of listDirectories(join(root, 'sessions'))) {
    const projectPath = join(root, 'sessions', projectDir);
    for (const sessionDir of listDirectories(projectPath)) {
      files.push(join(projectPath, sessionDir, SESSION_FILE));
    }
  }
  return files;
}

function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function toolResultText(data: Record<string, unknown>): string {
  const content = data.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content === undefined ? '' : jsonString(content);
  return content
    .map((entry) => {
      if (!isRecord(entry)) return '';
      return typeof entry.text === 'string' ? entry.text : jsonString(entry);
    })
    .filter((text) => text !== '')
    .join('\n');
}

function buildLines(session: DshSession): NativeImportLineBuilder {
  const builder = new NativeImportLineBuilder({
    nativeSessionId: session.id,
    provider: 'deepseek',
    start: session.createdAt,
  });
  const emittedTools = new Set<string>();
  for (const { line, data, time } of session.events) {
    const meta = {
      ...(time === 0 ? {} : { timestamp: time }),
      ...(typeof line.seq === 'number' ? { id: `seq-${line.seq}` } : {}),
    };
    if (line.type === 'compaction/summary') {
      builder.compaction(deepseekCompactionSummary(line), meta);
      continue;
    }
    if (line.type === 'user/message') {
      const text = cleanUserText(data.content);
      if (text !== '') builder.userText(text, meta);
      continue;
    }
    if (line.type === 'assistant/message') {
      const message = isRecord(data.message) ? data.message : undefined;
      const content = Array.isArray(message?.content) ? message.content : [];
      for (const block of content) {
        if (!isRecord(block)) continue;
        if (block.type === 'reasoning' && typeof block.text === 'string' && block.text.trim() !== '') {
          builder.thinking(block.text, meta);
        } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
          builder.assistantText(block.text, meta);
        } else if (block.type === 'tool-call') {
          const id =
            typeof block.id === 'string' ? block.id : `dsh-tool-${String(line.seq ?? '')}`;
          emittedTools.add(id);
          builder.toolUse(
            {
              id,
              name: typeof block.name === 'string' ? block.name : 'tool',
              input: parseArguments(block.arguments),
            },
            meta,
          );
        }
      }
      continue;
    }
    if (line.type === 'tool/call') {
      const id = typeof data.callId === 'string' ? data.callId : '';
      if (id === '' || emittedTools.has(id)) continue;
      emittedTools.add(id);
      builder.toolUse(
        {
          id,
          name: typeof data.name === 'string' ? data.name : 'tool',
          input: parseArguments(data.arguments),
        },
        meta,
      );
      continue;
    }
    if (line.type === 'tool/result') {
      const id = typeof data.toolCallId === 'string' ? data.toolCallId : '';
      if (id === '') continue;
      builder.toolResult(
        {
          toolUseId: id,
          content: truncate(toolResultText(data)),
          ...(data.isError === true ? { isError: true } : {}),
        },
        meta,
      );
    }
  }
  return builder;
}

export class DeepseekNativeSessionSource implements NativeSessionSource {
  readonly agentId = 'deepseek';
  private cached: { at: number; projects: NativeImportProject[] } | null = null;
  private index = new Map<string, string>();

  constructor(private readonly options: DeepseekNativeImportOptions) {}

  private get root(): string {
    return this.options.dshHome;
  }

  async scan(): Promise<NativeImportProject[]> {
    const now = Date.now();
    if (this.cached !== null && now - this.cached.at < SCAN_TTL_MS) {
      return this.cached.projects;
    }
    const projects = new Map<string, NativeImportProject>();
    const index = new Map<string, string>();
    for (const path of sessionFilePaths(this.root)) {
      let session: DshSession | null;
      try {
        session = parseSession(path);
      } catch {
        continue;
      }
      if (session === null) continue;
      index.set(`${session.cwd}\0${session.id}`, path);
      const title =
        session.title !== '' && !session.titleIsFallback
          ? session.title
          : session.firstUserText === ''
            ? session.id
            : titleOf(session.firstUserText);
      const summary: NativeImportSessionSummary = {
        id: session.id,
        title,
        preview: previewOf(session.firstUserText),
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        lastUserMessageAt: session.lastUserAt,
      };
      let project = projects.get(session.cwd);
      if (project === undefined) {
        project = {
          key: session.cwd,
          path: session.cwd,
          name: nameFromPath(session.cwd),
          updatedAt: 0,
          sessions: [],
        };
        projects.set(session.cwd, project);
      }
      project.sessions.push(summary);
      if (summary.updatedAt > project.updatedAt) project.updatedAt = summary.updatedAt;
    }
    this.index = index;
    const result = [...projects.values()];
    for (const project of result) {
      project.sessions.sort(
        (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
      );
    }
    result.sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
    this.cached = { at: now, projects: result };
    return result;
  }

  async read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null> {
    if (!isAbsoluteLike(projectKey)) {
      throw new NativeImportError('unknown_project', 'invalid DSH project key');
    }
    if (!/^[A-Za-z0-9._-]+$/.test(nativeSessionId)) {
      throw new NativeImportError('unknown_session', 'invalid DSH session id');
    }
    let path = this.index.get(`${projectKey}\0${nativeSessionId}`);
    if (path === undefined) {
      await this.scan();
      path = this.index.get(`${projectKey}\0${nativeSessionId}`);
    }
    if (path === undefined) return null;
    const session = parseSession(path);
    if (session === null) return null;
    const builder = buildLines(session);
    const title =
      session.title !== '' && !session.titleIsFallback
        ? session.title
        : session.firstUserText === ''
          ? session.id
          : titleOf(session.firstUserText);
    return {
      kind: 'acp-session',
      nativeSessionId,
      workspacePath: session.cwd,
      storageRoot: this.root,
      provider: 'deepseek',
      title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      lastUserMessageAt: session.lastUserAt,
      lines: [...builder.lines],
    };
  }
}

export function createDeepseekNativeSessionSource(
  options: DeepseekNativeImportOptions,
): NativeSessionSource {
  return new DeepseekNativeSessionSource(options);
}
