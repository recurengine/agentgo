import { join } from 'node:path';
import {
  NativeImportError,
  NativeImportLineBuilder,
  type NativeImportPayload,
  type NativeImportProject,
  type NativeImportSessionSummary,
  type NativeSessionSource,
} from '@agentgo/provider';
import {
  buildAcpUpdateLines,
  listAcpSessions,
  loadAcpSession,
  type AcpSessionEntry,
} from './acp.js';
import { findKimiWire } from '../compaction/kimi.js';
import { kimiCompactionSummary } from '../compaction/records.js';
import {
  cleanUserText,
  isAbsoluteLike,
  isDirectory,
  isRecord,
  jsonString,
  nameFromPath,
  previewOf,
  readTextFile,
  textFromContent,
  timestamp,
  titleOf,
  truncate,
} from './helpers.js';

const SCAN_TTL_MS = 60_000;

export interface KimiNativeImportOptions {
  kimiHome: string;
  /** Test seam for the ACP binary. */
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  timeout?: number;
}

interface LocalEntry {
  id: string;
  cwd: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

function normalizeLocalEntry(value: unknown): LocalEntry | null {
  if (!isRecord(value)) return null;
  const id =
    typeof value.sessionId === 'string'
      ? value.sessionId
      : typeof value.id === 'string'
        ? value.id
        : '';
  const cwdCandidates = [value.cwd, value.workDir, value.projectPath, value.projectRoot, value.path];
  const cwd = cwdCandidates.find(
    (candidate): candidate is string => typeof candidate === 'string' && candidate !== '',
  );
  if (id === '' || cwd === undefined || !isAbsoluteLike(cwd)) return null;
  const time = isRecord(value.time) ? value.time : undefined;
  const createdAt =
    timestamp(value.createdAt) ??
    timestamp(value.created) ??
    timestamp(value.startTime) ??
    timestamp(time?.created) ??
    0;
  const updatedAt =
    timestamp(value.updatedAt) ??
    timestamp(value.lastUpdated) ??
    timestamp(value.lastUpdatedAt) ??
    timestamp(time?.updated) ??
    createdAt;
  return {
    id,
    cwd,
    title: typeof value.title === 'string' ? value.title : '',
    createdAt,
    updatedAt,
  };
}

function localEntries(home: string): LocalEntry[] {
  const path = join(home, 'sessions', '.index-cache', 'scan.json');
  let value: unknown;
  try {
    value = JSON.parse(readTextFile(path, 8 * 1024 * 1024));
  } catch {
    return [];
  }
  if (!isRecord(value)) return [];
  const sessions = value.sessions;
  const values = Array.isArray(sessions)
    ? sessions
    : isRecord(sessions)
      ? Object.values(sessions)
      : [];
  return values
    .map(normalizeLocalEntry)
    .filter((entry): entry is LocalEntry => entry !== null);
}

function wireTimestamp(line: Record<string, unknown>): number | undefined {
  return timestamp(line.time);
}

function buildWireLines(path: string, sessionId: string, start: number): NativeImportLineBuilder | null {
  let raw: string;
  try {
    raw = readTextFile(path, 64 * 1024 * 1024);
  } catch {
    return null;
  }
  const builder = new NativeImportLineBuilder({
    nativeSessionId: sessionId,
    provider: 'moonshot',
    start,
  });
  let parsed = 0;
  for (const text of raw.split('\n')) {
    if (text.trim() === '') continue;
    let record: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(text);
      if (!isRecord(value)) continue;
      record = value;
    } catch {
      continue;
    }
    parsed += 1;
    const ts = wireTimestamp(record);
    const meta = ts === undefined ? {} : { timestamp: ts };
    if (record.type === 'context.apply_compaction') {
      builder.compaction(kimiCompactionSummary(record), meta);
      continue;
    }
    if (record.type === 'context.append_message') {
      const message = isRecord(record.message) ? record.message : undefined;
      if (message?.role !== 'user') continue;
      const origin = isRecord(message.origin) ? message.origin.kind : undefined;
      if (origin !== undefined && origin !== 'user') continue;
      const body = cleanUserText(textFromContent(message.content));
      if (body !== '') {
        builder.userText(body, {
          ...meta,
          ...(typeof message.id === 'string' ? { id: message.id } : {}),
        });
      }
      continue;
    }
    if (record.type !== 'context.append_loop_event') continue;
    const event = isRecord(record.event) ? record.event : undefined;
    if (event === undefined) continue;
    if (event.type === 'content.part') {
      const part = isRecord(event.part) ? event.part : undefined;
      if (part === undefined) continue;
      const eventMeta = {
        ...meta,
        ...(typeof event.uuid === 'string' ? { id: event.uuid } : {}),
      };
      if (part.type === 'think') {
        const think = typeof part.think === 'string' ? part.think.trim() : '';
        if (think !== '') builder.thinking(think, eventMeta);
      } else if (part.type === 'text') {
        const text = textFromContent(part).trim();
        if (text !== '') builder.assistantText(text, eventMeta);
      }
      continue;
    }
    if (event.type === 'tool.call') {
      const id =
        typeof event.toolCallId === 'string'
          ? event.toolCallId
          : typeof event.uuid === 'string'
            ? event.uuid
            : `kimi-tool-${String(record.time ?? '')}`;
      builder.toolUse(
        {
          id,
          name: typeof event.name === 'string' ? event.name : 'tool',
          input: event.args ?? {},
        },
        meta,
      );
      continue;
    }
    if (event.type === 'tool.result') {
      const id = typeof event.toolCallId === 'string' ? event.toolCallId : '';
      if (id === '') continue;
      const result = isRecord(event.result) ? event.result : { output: event.result };
      const output = result.output ?? result.content;
      const text =
        typeof output === 'string'
          ? output
          : output === undefined
            ? jsonString(result)
            : textFromContent(output) || jsonString(output);
      builder.toolResult(
        {
          toolUseId: id,
          content: truncate(text),
          ...(result.isError === true ? { isError: true } : {}),
        },
        meta,
      );
    }
  }
  return parsed > 0 && builder.lines.length > 0 ? builder : null;
}

export class KimiNativeSessionSource implements NativeSessionSource {
  readonly agentId = 'kimi';
  private cached: { at: number; projects: NativeImportProject[] } | null = null;

  constructor(private readonly options: KimiNativeImportOptions) {}

  private acpOptions(cwd: string) {
    return {
      command: this.options.command ?? 'kimi',
      args: this.options.args ?? ['acp'],
      cwd,
      spawnCwd: isDirectory(cwd) ? cwd : this.options.kimiHome,
      env: this.options.env ?? process.env,
      ...(this.options.timeout === undefined ? {} : { timeout: this.options.timeout }),
    };
  }

  async scan(): Promise<NativeImportProject[]> {
    const now = Date.now();
    if (this.cached !== null && now - this.cached.at < SCAN_TTL_MS) {
      return this.cached.projects;
    }
    let acp: AcpSessionEntry[] = [];
    try {
      acp = await listAcpSessions(this.acpOptions(this.options.kimiHome));
    } catch {
      // Local index remains usable when the CLI cannot be started.
    }
    const local = localEntries(this.options.kimiHome);
    const localByCwd = new Map(local.map((entry) => [`${entry.cwd}\0${entry.id}`, entry]));
    const projects = new Map<string, NativeImportProject>();
    const projectFor = (cwd: string): NativeImportProject => {
      let project = projects.get(cwd);
      if (project === undefined) {
        project = {
          key: cwd,
          path: cwd,
          name: nameFromPath(cwd),
          updatedAt: 0,
          sessions: [],
        };
        projects.set(cwd, project);
      }
      return project;
    };

    const seen = new Set<string>();
    for (const entry of acp) {
      seen.add(`${entry.cwd}\0${entry.sessionId}`);
      const localEntry = localByCwd.get(`${entry.cwd}\0${entry.sessionId}`);
      const title =
        entry.title !== ''
          ? entry.title
          : localEntry?.title !== undefined && localEntry.title !== ''
            ? localEntry.title
            : entry.sessionId;
      const updatedAt = Math.max(
        entry.updatedAt,
        localEntry?.updatedAt ?? 0,
      );
      const summary: NativeImportSessionSummary = {
        id: entry.sessionId,
        title,
        preview: previewOf(title),
        createdAt: localEntry?.createdAt ?? updatedAt,
        updatedAt,
        lastUserMessageAt: updatedAt,
      };
      const project = projectFor(entry.cwd);
      project.sessions.push(summary);
      if (updatedAt > project.updatedAt) project.updatedAt = updatedAt;
    }
    for (const entry of local) {
      if (seen.has(`${entry.cwd}\0${entry.id}`)) continue;
      const summary: NativeImportSessionSummary = {
        id: entry.id,
        title: entry.title === '' ? entry.id : entry.title,
        preview: previewOf(entry.title),
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        lastUserMessageAt: entry.updatedAt,
      };
      const project = projectFor(entry.cwd);
      project.sessions.push(summary);
      if (summary.updatedAt > project.updatedAt) project.updatedAt = summary.updatedAt;
    }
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
      throw new NativeImportError('unknown_project', 'invalid Kimi project key');
    }
    if (!/^[A-Za-z0-9._-]+$/.test(nativeSessionId)) {
      throw new NativeImportError('unknown_session', 'invalid Kimi session id');
    }
    const projects = await this.scan();
    const project = projects.find((entry) => entry.key === projectKey);
    const summary = project?.sessions.find((entry) => entry.id === nativeSessionId);
    if (project === undefined || summary === undefined) return null;

    const wirePath = findKimiWire(this.options.kimiHome, nativeSessionId);
    let builder =
      wirePath === null
        ? null
        : buildWireLines(wirePath, nativeSessionId, summary.createdAt);
    if (builder === null) {
      let updates: Record<string, unknown>[] = [];
      try {
        updates = (
          await loadAcpSession({
            ...this.acpOptions(projectKey),
            sessionId: nativeSessionId,
          })
        ).updates;
      } catch {
        // Kimi may only support resume for some versions; bind it anyway.
      }
      builder = buildAcpUpdateLines(updates, {
        nativeSessionId,
        provider: 'moonshot',
        start: summary.createdAt,
      });
    }
    const firstUser = builder.lines.find((line) => line.entry.type === 'user');
    const fallbackTitle =
      firstUser === undefined
        ? summary.title
        : titleOf(String((firstUser.entry.message as { content?: unknown } | undefined)?.content ?? ''));
    return {
      kind: 'acp-session',
      nativeSessionId,
      workspacePath: projectKey,
      storageRoot: this.options.kimiHome,
      provider: 'moonshot',
      title: summary.title === '' || summary.title === nativeSessionId ? fallbackTitle : summary.title,
      createdAt: summary.createdAt,
      updatedAt: summary.updatedAt,
      lastUserMessageAt: summary.lastUserMessageAt,
      lines: [...builder.lines],
    };
  }
}

export function createKimiNativeSessionSource(
  options: KimiNativeImportOptions,
): NativeSessionSource {
  return new KimiNativeSessionSource(options);
}
