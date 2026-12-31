import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  NativeImportError,
  NativeImportLineBuilder,
  type NativeImportPayload,
  type NativeImportProject,
  type NativeImportSessionSummary,
  type NativeSessionSource,
} from '@agentgo/provider';
import { isCompactionMessage } from '../compaction/opencode.js';
import {
  isRecord,
  jsonString,
  listFiles,
  parseJson,
  previewOf,
  readTextFile,
  safeSegment,
  titleOf,
  truncate,
  timestamp,
} from './helpers.js';

export interface OpencodeNativeImportOptions {
  /** XDG data home; the source appends `opencode/storage`. */
  dataHome: string;
}

interface ProjectRecord {
  id: string;
  worktree: string;
}

interface ImportMessage {
  id: string;
  data: Record<string, unknown>;
  parts: Record<string, unknown>[];
  sortName: string;
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    return parseJson(readTextFile(path));
  } catch {
    return null;
  }
}

function parseRecordData(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readProjects(root: string): Map<string, ProjectRecord> {
  const projects = new Map<string, ProjectRecord>();
  for (const name of listFiles(join(root, 'project'), '.json')) {
    const value = readJson(join(root, 'project', name));
    if (value === null || typeof value.id !== 'string') continue;
    if (typeof value.worktree !== 'string') continue;
    projects.set(value.id, { id: value.id, worktree: value.worktree });
  }
  return projects;
}

function sessionTime(value: Record<string, unknown>, key: 'created' | 'updated'): number {
  const time = isRecord(value.time) ? value.time : undefined;
  return timestamp(time?.[key]) ?? 0;
}

function messageTimestamp(message: Record<string, unknown>): number | undefined {
  const time = isRecord(message.time) ? message.time : undefined;
  return timestamp(time?.created) ?? timestamp(time?.completed);
}

function partTimestamp(part: Record<string, unknown>, fallback: number | undefined): number | undefined {
  const time = isRecord(part.time) ? part.time : undefined;
  return timestamp(time?.start) ?? timestamp(time?.end) ?? fallback;
}

function partText(part: Record<string, unknown>): string {
  if (part.type !== 'text') return '';
  return typeof part.text === 'string' ? part.text : '';
}

function buildMessageLines(
  builder: NativeImportLineBuilder,
  sessionId: string,
  messages: readonly ImportMessage[],
): void {
  for (const message of messages) {
    const role = message.data.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const messageTime = messageTimestamp(message.data);
    if (role === 'assistant' && isCompactionMessage(message.data)) {
      const summary = message.parts.map(partText).join('\n').trim();
      builder.compaction(summary === '' ? undefined : summary, {
        ...(messageTime === undefined ? {} : { timestamp: messageTime }),
        id: message.id,
      });
      continue;
    }
    let text = '';
    let textTime: number | undefined;
    const flushText = (): void => {
      if (text.trim() === '') {
        text = '';
        return;
      }
      const meta = {
        ...(textTime === undefined ? {} : { timestamp: textTime }),
        id: `${message.id}-text`,
      };
      if (role === 'user') builder.userText(text, meta);
      else builder.assistantText(text, meta);
      text = '';
    };
    for (const part of message.parts) {
      const ts = partTimestamp(part, messageTime);
      if (part.type === 'text') {
        const value = textFromPart(part);
        if (value === '') continue;
        if (text === '') textTime = ts;
        text += value;
        continue;
      }
      flushText();
      if (part.type === 'reasoning') {
        const value = typeof part.text === 'string' ? part.text : '';
        if (value.trim() !== '') {
          builder.thinking(value, {
            ...(ts === undefined ? {} : { timestamp: ts }),
            ...(typeof part.id === 'string' ? { id: part.id } : {}),
          });
        }
        continue;
      }
      if (part.type !== 'tool') continue;
      const state = isRecord(part.state) ? part.state : {};
      const id =
        typeof part.callID === 'string'
          ? part.callID
          : typeof part.id === 'string'
            ? part.id
            : `${sessionId}-tool`;
      builder.toolUse(
        {
          id,
          name: typeof part.tool === 'string' ? part.tool : 'tool',
          input: state.input ?? {},
        },
        {
          ...(ts === undefined ? {} : { timestamp: ts }),
          ...(typeof part.id === 'string' ? { id: part.id } : {}),
        },
      );
      if (state.output !== undefined) {
        const output =
          typeof state.output === 'string' ? state.output : jsonString(state.output);
        builder.toolResult(
          {
            toolUseId: id,
            content: truncate(output),
            ...(state.status === 'error' ? { isError: true } : {}),
          },
          {
            ...(ts === undefined ? {} : { timestamp: ts }),
            ...(typeof part.id === 'string' ? { id: `${part.id}-result` } : {}),
          },
        );
      }
    }
    flushText();
  }
}

function textFromPart(part: Record<string, unknown>): string {
  return typeof part.text === 'string' ? part.text : '';
}

function readLegacyMessages(root: string, sessionId: string): ImportMessage[] {
  const messagesDir = join(root, 'message', sessionId);
  const messages: ImportMessage[] = [];
  for (const name of listFiles(messagesDir, '.json')) {
    const value = readJson(join(messagesDir, name));
    if (value === null) continue;
    const id = typeof value.id === 'string' && value.id !== '' ? value.id : name.replace(/\.json$/, '');
    const partsDir = join(root, 'part', id);
    const parts = listFiles(partsDir, '.json')
      .sort()
      .map((partName) => readJson(join(partsDir, partName)))
      .filter((part): part is Record<string, unknown> => part !== null);
    messages.push({ id, data: value, parts, sortName: name });
  }
  messages.sort((a, b) => {
    const at = messageTimestamp(a.data) ?? 0;
    const bt = messageTimestamp(b.data) ?? 0;
    return at - bt || a.sortName.localeCompare(b.sortName);
  });
  return messages;
}

function buildSessionLines(
  root: string,
  sessionId: string,
  createdAt: number,
): NativeImportLineBuilder {
  const builder = new NativeImportLineBuilder({
    nativeSessionId: sessionId,
    provider: 'openai',
    start: createdAt,
  });
  buildMessageLines(builder, sessionId, readLegacyMessages(root, sessionId));
  return builder;
}

function openDatabase(path: string): DatabaseSync | null {
  try {
    return new DatabaseSync(path, { readOnly: true });
  } catch {
    return null;
  }
}

function findDatabase(root: string): string | null {
  const preferred = join(root, 'opencode.db');
  if (existsSync(preferred)) return preferred;
  try {
    const name = readdirSync(root)
      .filter((entry) => /^opencode.*\.db$/.test(entry))
      .sort()[0];
    return name === undefined ? null : join(root, name);
  } catch {
    return null;
  }
}

function readDbMessages(db: DatabaseSync, sessionId: string): ImportMessage[] {
  const rows = db
    .prepare(
      'SELECT id, data, time_created FROM message WHERE session_id = ? ORDER BY time_created ASC, id ASC',
    )
    .all(sessionId) as Array<{ id?: unknown; data?: unknown; time_created?: unknown }>;
  const partsStatement = db.prepare(
    'SELECT data FROM part WHERE message_id = ? ORDER BY time_created ASC, id ASC',
  );
  const messages: ImportMessage[] = [];
  for (const row of rows) {
    if (typeof row.id !== 'string') continue;
    const data = parseRecordData(row.data);
    if (data === null) continue;
    const partRows = partsStatement.all(row.id) as Array<{ data?: unknown }>;
    const parts = partRows
      .map((part) => parseRecordData(part.data))
      .filter((part): part is Record<string, unknown> => part !== null);
    messages.push({
      id: row.id,
      data,
      parts,
      sortName: String(row.time_created ?? ''),
    });
  }
  return messages;
}

function readDbProjects(dbPath: string): NativeImportProject[] {
  const db = openDatabase(dbPath);
  if (db === null) return [];
  try {
    const rows = db
      .prepare(
        'SELECT id, directory, title, time_created, time_updated FROM session WHERE parent_id IS NULL',
      )
      .all() as Array<{
      id?: unknown;
      directory?: unknown;
      title?: unknown;
      time_created?: unknown;
      time_updated?: unknown;
    }>;
    const projects = new Map<string, NativeImportProject>();
    for (const row of rows) {
      if (typeof row.id !== 'string' || typeof row.directory !== 'string') continue;
      if (row.directory === '') continue;
      const updatedAt = timestamp(row.time_updated) ?? 0;
      const createdAt = timestamp(row.time_created) ?? updatedAt;
      const title = typeof row.title === 'string' && row.title !== '' ? row.title : row.id;
      const summary: NativeImportSessionSummary = {
        id: row.id,
        title,
        preview: previewOf(title),
        createdAt,
        updatedAt,
        lastUserMessageAt: updatedAt,
      };
      let project = projects.get(row.directory);
      if (project === undefined) {
        project = {
          key: row.directory,
          path: row.directory,
          name: basename(row.directory) || row.directory,
          updatedAt: 0,
          sessions: [],
        };
        projects.set(row.directory, project);
      }
      project.sessions.push(summary);
      if (updatedAt > project.updatedAt) project.updatedAt = updatedAt;
    }
    const result = [...projects.values()];
    for (const project of result) {
      project.sessions.sort(
        (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
      );
    }
    result.sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
    return result;
  } catch {
    return [];
  } finally {
    try {
      db.close();
    } catch {
      // ignore close failures
    }
  }
}

function readDbPayload(
  dbPath: string,
  root: string,
  projectKey: string,
  nativeSessionId: string,
): NativeImportPayload | null {
  const db = openDatabase(dbPath);
  if (db === null) return null;
  try {
    const session = db
      .prepare(
        'SELECT id, directory, title, time_created, time_updated FROM session WHERE id = ? AND directory = ?',
      )
      .get(nativeSessionId, projectKey) as
      | {
          id?: unknown;
          directory?: unknown;
          title?: unknown;
          time_created?: unknown;
          time_updated?: unknown;
        }
      | undefined;
    if (session === undefined || session.id !== nativeSessionId) return null;
    const updatedAt = timestamp(session.time_updated) ?? 0;
    const createdAt = timestamp(session.time_created) ?? updatedAt;
    const builder = new NativeImportLineBuilder({
      nativeSessionId,
      provider: 'openai',
      start: createdAt,
    });
    buildMessageLines(builder, nativeSessionId, readDbMessages(db, nativeSessionId));
    const firstUser = builder.lines.find((line) => line.entry.type === 'user');
    const firstUserText =
      firstUser === undefined
        ? ''
        : typeof firstUser.entry.message === 'object' &&
            firstUser.entry.message !== null &&
            typeof (firstUser.entry.message as { content?: unknown }).content === 'string'
          ? String((firstUser.entry.message as { content: string }).content)
          : '';
    const sessionTitle =
      typeof session.title === 'string' && session.title !== ''
        ? session.title
        : firstUserText === ''
          ? nativeSessionId
          : titleOf(firstUserText);
    return {
      kind: 'acp-session',
      nativeSessionId,
      workspacePath: projectKey,
      storageRoot: root,
      provider: 'openai',
      title: sessionTitle,
      createdAt,
      updatedAt,
      lastUserMessageAt: updatedAt,
      lines: [...builder.lines],
    };
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // ignore close failures
    }
  }
}

export class OpencodeNativeSessionSource implements NativeSessionSource {
  readonly agentId = 'opencode';

  constructor(private readonly options: OpencodeNativeImportOptions) {}

  private get root(): string {
    return join(this.options.dataHome, 'opencode');
  }

  private get storageRoot(): string {
    return join(this.root, 'storage');
  }

  async scan(): Promise<NativeImportProject[]> {
    const dbPath = findDatabase(this.root);
    if (dbPath !== null) {
      const projects = readDbProjects(dbPath);
      if (projects.length > 0) return projects;
    }
    return this.scanLegacy();
  }

  private scanLegacy(): NativeImportProject[] {
    const root = this.storageRoot;
    const projects = readProjects(root);
    const result: NativeImportProject[] = [];
    for (const [projectId, project] of projects) {
      if (!safeSegment(projectId)) continue;
      const sessionsDir = join(root, 'session', projectId);
      const sessions: NativeImportSessionSummary[] = [];
      for (const name of listFiles(sessionsDir, '.json')) {
        const session = readJson(join(sessionsDir, name));
        if (session === null || typeof session.id !== 'string') continue;
        const directory =
          typeof session.directory === 'string' && session.directory !== ''
            ? session.directory
            : project.worktree;
        if (directory === '') continue;
        const updatedAt = sessionTime(session, 'updated');
        const createdAt = sessionTime(session, 'created') || updatedAt;
        const title =
          typeof session.title === 'string' && session.title !== ''
            ? session.title
            : session.id;
        sessions.push({
          id: session.id,
          title,
          preview: previewOf(title),
          createdAt,
          updatedAt,
          lastUserMessageAt: updatedAt,
        });
      }
      if (sessions.length === 0) continue;
      sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
      result.push({
        key: projectId,
        path: project.worktree,
        name: project.worktree.split(/[\\/]/).filter(Boolean).pop() ?? projectId,
        updatedAt: sessions[0]?.updatedAt ?? 0,
        sessions,
      });
    }
    result.sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
    return result;
  }

  async read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null> {
    const dbPath = findDatabase(this.root);
    if (dbPath !== null) {
      const payload = readDbPayload(dbPath, this.root, projectKey, nativeSessionId);
      if (payload !== null) return payload;
    }
    return this.readLegacy(projectKey, nativeSessionId);
  }

  private readLegacy(
    projectKey: string,
    nativeSessionId: string,
  ): NativeImportPayload | null {
    if (!safeSegment(projectKey)) {
      throw new NativeImportError('unknown_project', 'invalid opencode project');
    }
    if (!safeSegment(nativeSessionId)) {
      throw new NativeImportError('unknown_session', 'invalid opencode session id');
    }
    const root = this.storageRoot;
    const projects = readProjects(root);
    const project = projects.get(projectKey);
    if (project === undefined) {
      throw new NativeImportError('unknown_project', 'unknown opencode project');
    }
    const session = readJson(
      join(root, 'session', projectKey, `${nativeSessionId}.json`),
    );
    if (session === null) return null;
    const directory =
      typeof session.directory === 'string' && session.directory !== ''
        ? session.directory
        : project.worktree;
    const updatedAt = sessionTime(session, 'updated');
    const createdAt = sessionTime(session, 'created') || updatedAt;
    const builder = buildSessionLines(root, nativeSessionId, createdAt);
    const firstUser = builder.lines.find((line) => line.entry.type === 'user');
    const firstUserText =
      firstUser === undefined
        ? ''
        : typeof firstUser.entry.message === 'object' &&
            firstUser.entry.message !== null &&
            typeof (firstUser.entry.message as { content?: unknown }).content === 'string'
          ? String((firstUser.entry.message as { content: string }).content)
          : '';
    const sessionTitle =
      typeof session.title === 'string' && session.title !== ''
        ? session.title
        : firstUserText === ''
          ? nativeSessionId
          : titleOf(firstUserText);
    return {
      kind: 'acp-session',
      nativeSessionId,
      workspacePath: directory,
      storageRoot: root,
      provider: 'openai',
      title: sessionTitle,
      createdAt,
      updatedAt,
      lastUserMessageAt: updatedAt,
      lines: [...builder.lines],
    };
  }
}

export function createOpencodeNativeSessionSource(
  options: OpencodeNativeImportOptions,
): NativeSessionSource {
  return new OpencodeNativeSessionSource(options);
}
