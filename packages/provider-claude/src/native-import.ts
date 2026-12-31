import { lstatSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { isRecord } from '@agentgo/core/json';
import {
  NativeImportError,
  parseJsonLines as parseLines,
  previewOf,
  readChunk,
  safeSegment,
  titleOf,
  type NativeImportPayload,
  type NativeImportProject,
  type NativeImportSessionSummary,
  type NativeSessionSource,
} from '@agentgo/provider';
import { claudeProjectKey, claudeProjectsRoot } from './transcript-path.js';

/** Metadata chunks read from each end of a transcript during scans. */
const META_CHUNK_BYTES = 256 * 1024;

export interface ClaudeNativeImportOptions {
  configDir: string | null;
  homeDir: string;
}

interface SessionMeta {
  sessionId: string;
  /** Where the session started; later `cwd` changes (e.g. `cd`) are ignored. */
  cwd: string;
  version: string;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt: number;
}

function timestamp(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function userText(line: Record<string, unknown>): string {
  if (line.type !== 'user' || line.isMeta === true) return '';
  const message = isRecord(line.message) ? line.message : isRecord(line) ? line : {};
  const content = message.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (block): block is { type: 'text'; text: string } =>
        isRecord(block) && block.type === 'text' && typeof block.text === 'string',
    )
    .map((block) => block.text)
    .join('\n')
    .trim();
}

function mergeSide(meta: SessionMeta, lines: readonly Record<string, unknown>[]): void {
  for (const line of lines) {
    if (typeof line.sessionId === 'string' && line.sessionId !== '') {
      meta.sessionId = line.sessionId;
    }
    if (typeof line.cwd === 'string' && line.cwd !== '' && meta.cwd === '') {
      meta.cwd = line.cwd;
    }
    if (typeof line.version === 'string' && line.version !== '') meta.version = line.version;
    if (line.type === 'ai-title' && typeof line.aiTitle === 'string' && line.aiTitle !== '') {
      meta.title = line.aiTitle;
    }
    const ts = timestamp(line.timestamp);
    if (ts !== undefined) {
      if (meta.createdAt === 0 || ts < meta.createdAt) meta.createdAt = ts;
      if (ts > meta.updatedAt) meta.updatedAt = ts;
    }
    if (line.type === 'user') {
      const text = userText(line);
      if (text !== '') {
        if (meta.preview === '') meta.preview = previewOf(text);
        if (meta.title === '') meta.title = titleOf(text);
      }
      if (ts !== undefined && ts > meta.lastUserMessageAt) {
        meta.lastUserMessageAt = ts;
      }
    }
  }
}

/**
 * Pick the native project's workspace path. A transcript's `cwd` can change
 * mid-session (e.g. the CLI moves into a subdirectory), so the last cwd is not
 * a reliable project path. Claude names the project directory from the cwd
 * where sessions started, so prefer an initial cwd that maps back to that
 * directory key, then fall back to the most common initial cwd.
 */
function projectPathFor(projectKey: string, sessionCwds: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const cwd of sessionCwds) counts.set(cwd, (counts.get(cwd) ?? 0) + 1);
  let fallback = '';
  let fallbackCount = 0;
  for (const [cwd, count] of counts) {
    if (claudeProjectKey(cwd) === projectKey) return cwd;
    if (count > fallbackCount) {
      fallback = cwd;
      fallbackCount = count;
    }
  }
  return fallback;
}

function readSessionMeta(path: string, fallbackSessionId: string): SessionMeta {
  const stat = statSync(path);
  const meta: SessionMeta = {
    sessionId: fallbackSessionId,
    cwd: '',
    version: '',
    title: '',
    preview: '',
    createdAt: 0,
    updatedAt: 0,
    lastUserMessageAt: 0,
  };
  const head = readChunk(path, 0, META_CHUNK_BYTES);
  mergeSide(meta, parseLines(head));
  if (stat.size > META_CHUNK_BYTES) {
    const tail = readChunk(path, Math.max(0, stat.size - META_CHUNK_BYTES), META_CHUNK_BYTES);
    // Drop the first tail line: it may have been cut at the chunk boundary.
    const firstBreak = tail.indexOf('\n');
    mergeSide(meta, parseLines(firstBreak >= 0 ? tail.slice(firstBreak + 1) : ''));
  }
  // stat times carry sub-millisecond precision on some filesystems; proto int64
  // fields require integers, so round before exposing them.
  if (meta.createdAt === 0) {
    meta.createdAt = Math.round(stat.birthtimeMs || stat.mtimeMs);
  }
  if (meta.updatedAt === 0) meta.updatedAt = Math.round(stat.mtimeMs);
  if (meta.lastUserMessageAt === 0) meta.lastUserMessageAt = meta.updatedAt;
  if (meta.title === '') meta.title = meta.preview;
  return meta;
}

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function listSubagentFiles(projectDir: string, nativeSessionId: string): string[] {
  const dir = join(projectDir, nativeSessionId, 'subagents');
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
      .map((entry) => join(dir, entry.name));
  } catch {
    return [];
  }
}

export class ClaudeNativeSessionSource implements NativeSessionSource {
  readonly agentId = 'claude';

  constructor(private readonly options: ClaudeNativeImportOptions) {}

  private get root(): string {
    return claudeProjectsRoot(this.options.configDir, this.options.homeDir);
  }

  async scan(): Promise<NativeImportProject[]> {
    let entries;
    try {
      entries = readdirSync(this.root, { withFileTypes: true });
    } catch {
      return [];
    }
    const projects: NativeImportProject[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !safeSegment(entry.name)) continue;
      const projectDir = join(this.root, entry.name);
      let files;
      try {
        files = readdirSync(projectDir, { withFileTypes: true });
      } catch {
        continue;
      }
      const sessions: NativeImportSessionSummary[] = [];
      const sessionCwds: string[] = [];
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        const path = join(projectDir, file.name);
        const fallbackId = file.name.slice(0, -'.jsonl'.length);
        if (!safeSegment(fallbackId)) continue;
        try {
          const meta = readSessionMeta(path, fallbackId);
          if (meta.cwd !== '') sessionCwds.push(meta.cwd);
          sessions.push({
            id: fallbackId,
            title: meta.title === '' ? fallbackId : meta.title,
            preview: meta.preview,
            createdAt: meta.createdAt,
            updatedAt: meta.updatedAt,
            lastUserMessageAt: meta.lastUserMessageAt,
          });
        } catch {
          // Skip unreadable sessions; one bad file must not fail the page.
        }
      }
      if (sessions.length === 0) continue;
      const projectPath = projectPathFor(entry.name, sessionCwds);
      sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
      const updatedAt = sessions[0]?.updatedAt ?? 0;
      projects.push({
        key: entry.name,
        path: projectPath,
        name: projectPath === '' ? entry.name : basename(projectPath),
        updatedAt,
        sessions,
      });
    }
    projects.sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
    return projects;
  }

  async read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null> {
    if (!safeSegment(projectKey) || !safeSegment(nativeSessionId)) {
      throw new NativeImportError('unknown_session', 'invalid native session reference');
    }
    const root = this.root;
    const projectDir = join(root, projectKey);
    if (!resolve(projectDir).startsWith(`${resolve(root)}${sep}`)) {
      throw new NativeImportError('unknown_project', 'project is outside the Claude root');
    }
    if (!isDirectory(projectDir)) {
      throw new NativeImportError('unknown_project', 'project is not readable');
    }
    const main = join(projectDir, `${nativeSessionId}.jsonl`);
    if (!isRegularFile(main)) return null;
    const meta = readSessionMeta(main, nativeSessionId);
    const files = [
      { path: main, nativeSessionId, provider: 'anthropic' },
      ...listSubagentFiles(projectDir, nativeSessionId).map((path) => ({
        path,
        nativeSessionId,
        provider: 'anthropic',
        subpath: `subagents/${basename(path, '.jsonl')}`,
      })),
    ];
    return {
      kind: 'claude-jsonl',
      nativeSessionId,
      workspacePath: meta.cwd,
      storageRoot: root,
      provider: 'anthropic',
      title: meta.title === '' ? nativeSessionId : meta.title,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      lastUserMessageAt: meta.lastUserMessageAt,
      ...(meta.version === '' ? {} : { agentVersion: meta.version }),
      files,
    };
  }
}

export function createClaudeNativeSessionSource(
  options: ClaudeNativeImportOptions,
): NativeSessionSource {
  return new ClaudeNativeSessionSource(options);
}
