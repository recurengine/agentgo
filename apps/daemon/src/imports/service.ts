import { realpathSync, statSync } from 'node:fs';
import { isFileInboxProject } from '@agentgo/core/projects';
import { NativeImportError, type NativeSessionSource } from '@agentgo/provider';
import type { AgentManager } from '../agents/index.js';
import { DaemonError } from '../errors.js';
import type { ProjectService } from '../projects/index.js';
import type { NativeContextRepository, SessionRecord } from '../store/index.js';
import type { SessionManager } from '../sessions/index.js';

type RegisteredProject = { id: string; name: string; path: string };

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const SCAN_TTL_MS = 60_000;

export interface ImportableAgent {
  id: string;
  name: string;
  version: string;
  importable: boolean;
  unavailableReason: string;
}

export interface ImportProjectView {
  key: string;
  name: string;
  path: string;
  sessionCount: number;
  updatedAt: number;
  registeredProjectId: string;
  available: boolean;
}

export interface ImportSessionView {
  id: string;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt: number;
  imported: boolean;
  importedSessionId: string;
}

export interface ImportPage<T> {
  items: T[];
  nextCursor: string;
  hasMore: boolean;
}

export interface ImportSessionReply {
  session: SessionRecord;
  created: boolean;
  projectId: string;
}

export interface NativeImportServiceOptions {
  agentManager: AgentManager;
  projects: ProjectService;
  sessions: SessionManager;
  sources: Record<string, NativeSessionSource>;
  nativeContexts: NativeContextRepository;
  now?: () => number;
  scanTtl?: number;
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined || cursor === '') return 0;
  try {
    const value: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as { o?: unknown }).o === 'number' &&
      Number.isInteger((value as { o: number }).o) &&
      (value as { o: number }).o >= 0
    ) {
      return (value as { o: number }).o;
    }
  } catch {
    // fall through
  }
  throw new DaemonError('invalid_argument', 'invalid import cursor');
}

function pageSize(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.min(Math.trunc(limit), MAX_PAGE_SIZE);
}

function paginate<T>(
  items: readonly T[],
  cursor: string | undefined,
  limit: number | undefined,
): ImportPage<T> {
  const offset = decodeCursor(cursor);
  const size = pageSize(limit);
  const page = items.slice(offset, offset + size);
  const hasMore = offset + page.length < items.length;
  return {
    items: page,
    nextCursor: hasMore && page.length > 0 ? encodeCursor(offset + page.length) : '',
    hasMore,
  };
}

/**
 * Proto `int64` timestamps require integers. Native sources may produce
 * fractional values (e.g. filesystem mtimes with sub-millisecond precision),
 * so normalize every value that crosses the wire.
 */
function millis(value: number): number {
  return Number.isFinite(value) ? Math.trunc(value) : 0;
}

function isAvailableDirectory(path: string): boolean {
  if (path === '') return false;
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function mapSourceError(error: unknown): never {
  if (error instanceof NativeImportError) {
    switch (error.code) {
      case 'unknown_agent':
        throw new DaemonError('invalid_argument', error.message);
      case 'unknown_project':
      case 'unknown_session':
        throw new DaemonError('not_found', error.message);
      case 'session_too_large':
        throw new DaemonError('failed_precondition', 'session_too_large');
      default:
        throw new DaemonError('internal', error.message);
    }
  }
  throw error;
}

/** Daemon-side orchestration for importing Agent CLI sessions. */
export class NativeImportService {
  private readonly nativeContexts: NativeContextRepository;
  private readonly now: () => number;
  private readonly scanTtl: number;
  private readonly scans = new Map<
    string,
    { at: number; promise: Promise<Awaited<ReturnType<NativeSessionSource['scan']>>> }
  >();

  constructor(private readonly options: NativeImportServiceOptions) {
    this.nativeContexts = options.nativeContexts;
    this.now = options.now ?? Date.now;
    this.scanTtl = options.scanTtl ?? SCAN_TTL_MS;
  }

  async listAgents(): Promise<ImportableAgent[]> {
    const agents = await this.options.agentManager.list(false);
    return agents
      .filter((agent) => agent.installed)
      .map((agent) => {
        const importable = this.options.sources[agent.id] !== undefined;
        return {
          id: agent.id,
          name: agent.name,
          version: agent.version,
          importable,
          unavailableReason: importable ? '' : 'unsupported_source',
        };
      });
  }

  async listProjects(
    agentId: string,
    cursor?: string,
    limit?: number,
    registeredProjectId?: string,
  ): Promise<ImportPage<ImportProjectView>> {
    const projects = await this.scan(agentId);
    const registered = this.registeredByPath();
    const matched = projects.filter((project) => {
      const record = this.registeredProject(project.path, registered);
      if (record && isFileInboxProject(record)) return false;
      return !registeredProjectId || record?.id === registeredProjectId;
    });
    const page = paginate(matched, cursor, limit);
    return {
      ...page,
      items: page.items.map((project) => {
        const record = this.registeredProject(project.path, registered);
        return {
          key: project.key,
          name: project.name,
          path: project.path,
          sessionCount: project.sessions.length,
          updatedAt: millis(project.updatedAt),
          registeredProjectId: record?.id ?? '',
          available: isAvailableDirectory(project.path),
        };
      }),
    };
  }

  async listSessions(
    agentId: string,
    projectKey: string,
    cursor?: string,
    limit?: number,
  ): Promise<ImportPage<ImportSessionView>> {
    const projects = await this.scan(agentId);
    const project = projects.find((entry) => entry.key === projectKey);
    if (project === undefined) {
      throw new DaemonError('not_found', `unknown import project: ${projectKey}`);
    }
    const page = paginate(project.sessions, cursor, limit);
    return {
      ...page,
      items: page.items.map((session) => {
        const ledger = this.nativeContexts.findByNativeSessionId(
          agentId,
          'native',
          session.id,
        );
        return {
          id: session.id,
          title: session.title,
          preview: session.preview,
          createdAt: millis(session.createdAt),
          updatedAt: millis(session.updatedAt),
          lastUserMessageAt: millis(session.lastUserMessageAt),
          imported: ledger !== null,
          importedSessionId: ledger?.sessionId ?? '',
        };
      }),
    };
  }

  async importSession(
    agentId: string,
    projectKey: string,
    nativeSessionId: string,
  ): Promise<ImportSessionReply> {
    const projects = await this.scan(agentId);
    const project = projects.find((entry) => entry.key === projectKey);
    if (project === undefined) {
      throw new DaemonError('not_found', `unknown import project: ${projectKey}`);
    }
    if (!project.sessions.some((session) => session.id === nativeSessionId)) {
      throw new DaemonError('not_found', `unknown import session: ${nativeSessionId}`);
    }
    const source = this.options.sources[agentId];
    if (source === undefined) {
      throw new DaemonError('invalid_argument', `unknown agent: ${agentId}`);
    }
    let payload;
    try {
      payload = await source.read(projectKey, nativeSessionId);
    } catch (error) {
      mapSourceError(error);
    }
    if (payload === null) {
      throw new DaemonError('not_found', `unknown import session: ${nativeSessionId}`);
    }

    let registered = this.registeredProject(project.path, this.registeredByPath());
    let bound: { projectId: string; projectPath: string } | undefined;
    if (registered === undefined && isAvailableDirectory(project.path)) {
      try {
        registered = await this.options.projects.addProject(project.path);
      } catch {
        // The directory vanished or is not a project; import without a binding.
      }
    }
    if (registered !== undefined) {
      if (isFileInboxProject(registered)) {
        throw new DaemonError('failed_precondition', 'cannot import into the file inbox root');
      }
      bound = { projectId: registered.id, projectPath: registered.path };
    }

    let result;
    try {
      result = await this.options.sessions.importNativeSession({
        agentId,
        payload,
        ...(bound === undefined ? {} : { project: bound }),
      });
    } catch (error) {
      mapSourceError(error);
    }
    return {
      session: result.session,
      created: result.created,
      projectId: bound?.projectId ?? '',
    };
  }

  private registeredByPath(): Map<string, RegisteredProject> {
    return new Map(
      this.options.projects.listRecords().map((record) => [record.path, record]),
    );
  }

  private registeredProject(
    path: string,
    registered: Map<string, RegisteredProject>,
  ): RegisteredProject | undefined {
    if (path === '') return undefined;
    const direct = registered.get(path);
    if (direct !== undefined) return direct;
    try {
      return registered.get(realpathSync(path));
    } catch {
      return undefined;
    }
  }

  private scan(agentId: string): Promise<Awaited<ReturnType<NativeSessionSource['scan']>>> {
    const source = this.options.sources[agentId];
    if (source === undefined) {
      throw new DaemonError('invalid_argument', `unknown agent: ${agentId}`);
    }
    const now = this.now();
    const cached = this.scans.get(agentId);
    if (cached !== undefined && now - cached.at < this.scanTtl) {
      return cached.promise;
    }
    const promise = source.scan().catch((error: unknown) => {
      this.scans.delete(agentId);
      mapSourceError(error);
    });
    this.scans.set(agentId, { at: now, promise });
    return promise;
  }
}
