import { join } from 'node:path';
import {
  NativeImportError,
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
import {
  buildChatLines,
  metadataFromMessages,
  parseChatFile,
  type ParsedChat,
} from './gemini.js';
import {
  isAbsoluteLike,
  isDirectory,
  isRegularFile,
  listDirectories,
  listFiles,
  previewOf,
  titleOf,
} from './helpers.js';
import { readTextFile } from './helpers.js';
import { isRecord } from './helpers.js';

const SCAN_TTL_MS = 60_000;

export interface QwenNativeImportOptions {
  qwenHome: string;
  /** Test seam for the ACP binary. */
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  timeout?: number;
}

export function sanitizeCwd(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

interface LocalSession {
  chat: ParsedChat;
  file: string;
  cwd: string;
}

export class QwenNativeSessionSource implements NativeSessionSource {
  readonly agentId = 'qwen';
  private cached: { at: number; projects: NativeImportProject[] } | null = null;

  constructor(private readonly options: QwenNativeImportOptions) {}

  private get root(): string {
    return this.options.qwenHome;
  }

  private acpOptions(cwd: string) {
    return {
      command: this.options.command ?? 'qwen',
      args: this.options.args ?? ['--acp'],
      cwd,
      spawnCwd: isDirectory(cwd) ? cwd : this.options.qwenHome,
      env: this.options.env ?? process.env,
      ...(this.options.timeout === undefined ? {} : { timeout: this.options.timeout }),
    };
  }

  private async acpSessions(): Promise<AcpSessionEntry[]> {
    try {
      return await listAcpSessions(this.acpOptions(this.root));
    } catch {
      return [];
    }
  }

  private runtimeCwd(chatsDir: string, sessionId: string): string | undefined {
    for (const name of [`${sessionId}.runtime.json`, `${sessionId}.json`]) {
      const path = join(chatsDir, name);
      if (!isRegularFile(path)) continue;
      try {
        const value: unknown = JSON.parse(readTextFile(path, 1024 * 1024));
        if (isRecord(value) && typeof value.workDir === 'string' && value.workDir !== '') {
          return value.workDir;
        }
      } catch {
        // not a runtime sidecar
      }
    }
    return undefined;
  }

  private localSessions(acpById: Map<string, AcpSessionEntry>): LocalSession[] {
    const sessions: LocalSession[] = [];
    const projectsDir = join(this.root, 'projects');
    for (const dirName of listDirectories(projectsDir)) {
      const chatsDir = join(projectsDir, dirName, 'chats');
      if (!isDirectory(chatsDir)) continue;
      for (const name of listFiles(chatsDir)) {
        if (!name.endsWith('.jsonl') || name.endsWith('.runtime.jsonl')) continue;
        let chat: ParsedChat;
        try {
          chat = parseChatFile(join(chatsDir, name));
        } catch {
          continue;
        }
        const cwd =
          acpById.get(chat.sessionId)?.cwd ??
          this.runtimeCwd(chatsDir, chat.sessionId) ??
          undefined;
        if (cwd === undefined || !isAbsoluteLike(cwd)) continue;
        sessions.push({ chat, file: join(chatsDir, name), cwd });
      }
    }
    return sessions;
  }

  private summary(
    chat: ParsedChat,
    titleHint: string | undefined,
  ): NativeImportSessionSummary {
    const meta = metadataFromMessages(chat.messages);
    const titleSource =
      titleHint !== undefined && titleHint !== ''
        ? titleHint
        : meta.firstUserText === ''
          ? chat.sessionId
          : titleOf(meta.firstUserText);
    return {
      id: chat.sessionId,
      title: titleSource,
      preview: previewOf(meta.firstUserText),
      createdAt: chat.createdAt === 0 ? chat.updatedAt : chat.createdAt,
      updatedAt: chat.updatedAt,
      lastUserMessageAt:
        meta.lastUserMessageAt === 0 ? chat.updatedAt : meta.lastUserMessageAt,
    };
  }

  async scan(): Promise<NativeImportProject[]> {
    const now = Date.now();
    if (this.cached !== null && now - this.cached.at < SCAN_TTL_MS) {
      return this.cached.projects;
    }
    const acp = await this.acpSessions();
    const acpById = new Map(acp.map((entry) => [entry.sessionId, entry]));
    const local = this.localSessions(acpById);
    const localById = new Map(local.map((entry) => [entry.chat.sessionId, entry]));
    const projects = new Map<string, NativeImportProject>();

    const projectFor = (cwd: string): NativeImportProject => {
      let project = projects.get(cwd);
      if (project === undefined) {
        project = {
          key: cwd,
          path: cwd,
          name: cwd.split('/').filter(Boolean).pop() ?? cwd,
          updatedAt: 0,
          sessions: [],
        };
        projects.set(cwd, project);
      }
      return project;
    };

    for (const entry of local) {
      const project = projectFor(entry.cwd);
      const summary = this.summary(entry.chat, acpById.get(entry.chat.sessionId)?.title);
      project.sessions.push(summary);
      if (summary.updatedAt > project.updatedAt) project.updatedAt = summary.updatedAt;
    }
    for (const entry of acp) {
      if (localById.has(entry.sessionId)) continue;
      const project = projectFor(entry.cwd);
      const title = entry.title === '' ? entry.sessionId : entry.title;
      const summary: NativeImportSessionSummary = {
        id: entry.sessionId,
        title,
        preview: title,
        createdAt: entry.updatedAt,
        updatedAt: entry.updatedAt,
        lastUserMessageAt: entry.updatedAt,
      };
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

  private localChat(projectKey: string, nativeSessionId: string): ParsedChat | null {
    const chatsDir = join(this.root, 'projects', sanitizeCwd(projectKey), 'chats');
    for (const name of listFiles(chatsDir, '.jsonl')) {
      if (name.endsWith('.runtime.jsonl')) continue;
      try {
        const chat = parseChatFile(join(chatsDir, name));
        if (chat.sessionId === nativeSessionId) return chat;
      } catch {
        // try the next chat file
      }
    }
    return null;
  }

  async read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null> {
    if (!isAbsoluteLike(projectKey)) {
      throw new NativeImportError('unknown_project', 'invalid Qwen project key');
    }
    if (!/^[A-Za-z0-9._-]+$/.test(nativeSessionId)) {
      throw new NativeImportError('unknown_session', 'invalid Qwen session id');
    }
    const projects = await this.scan();
    const project = projects.find((entry) => entry.key === projectKey);
    const summary = project?.sessions.find((entry) => entry.id === nativeSessionId);
    if (project === undefined || summary === undefined) return null;

    const chat = this.localChat(projectKey, nativeSessionId);
    if (chat !== null) {
      const builder = buildChatLines(chat, {
        nativeSessionId,
        provider: 'qwen',
        start: chat.createdAt === 0 ? chat.updatedAt : chat.createdAt,
      });
      const meta = metadataFromMessages(chat.messages);
      return {
        kind: 'acp-session',
        nativeSessionId,
        workspacePath: projectKey,
        storageRoot: this.root,
        provider: 'qwen',
        title: summary.title,
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        lastUserMessageAt:
          meta.lastUserMessageAt === 0
            ? summary.lastUserMessageAt
            : meta.lastUserMessageAt,
        lines: [...builder.lines],
      };
    }

    let updates: Record<string, unknown>[] = [];
    try {
      updates = (
        await loadAcpSession({
          ...this.acpOptions(projectKey),
          sessionId: nativeSessionId,
        })
      ).updates;
    } catch {
      // Resume-only import: keep the session bound even when replay fails.
    }
    const builder = buildAcpUpdateLines(updates, {
      nativeSessionId,
      provider: 'qwen',
      start: summary.createdAt,
    });
    return {
      kind: 'acp-session',
      nativeSessionId,
      workspacePath: projectKey,
      storageRoot: this.root,
      provider: 'qwen',
      title: summary.title,
      createdAt: summary.createdAt,
      updatedAt: summary.updatedAt,
      lastUserMessageAt: summary.lastUserMessageAt,
      lines: [...builder.lines],
    };
  }
}

export function createQwenNativeSessionSource(
  options: QwenNativeImportOptions,
): NativeSessionSource {
  return new QwenNativeSessionSource(options);
}
