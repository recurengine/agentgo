import type {
  MobileEvent,
  MobileSession,
  MobileSessionChangesPage,
  MobileSessionEventsPage,
  MobileSessionEventsParams,
} from '@agentgo/core/mobile';
import type { SessionCache } from './session-cache.js';

export interface CatalogSyncRelay {
  listSessionChanges(params: {
    afterUpdatedAt?: number;
    afterSessionId?: string;
    limit?: number;
  }): Promise<MobileSessionChangesPage>;
}

export interface SessionListRelay {
  request<T>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>;
}

interface SessionListPage {
  sessions?: MobileSession[];
  hasMore?: boolean;
  nextUpdatedAt?: number;
  nextSessionId?: string;
}

/** 逐页取完会话列表；不依赖单次响应返回全部会话。 */
export async function listAllSessions(
  relay: SessionListRelay,
): Promise<MobileSession[]> {
  const sessions = new Map<string, MobileSession>();
  let beforeUpdatedAt: number | undefined;
  let beforeSessionId: string | undefined;
  while (true) {
    const page = await relay.request<SessionListPage>('list_sessions', {
      ...(beforeUpdatedAt === undefined ? {} : { beforeUpdatedAt }),
      ...(beforeSessionId === undefined ? {} : { beforeSessionId }),
    });
    for (const session of page.sessions ?? []) sessions.set(session.id, session);
    if (page.hasMore !== true) return [...sessions.values()];
    if (page.nextUpdatedAt === undefined || page.nextSessionId === undefined) {
      throw new Error('session list pagination made no progress');
    }
    beforeUpdatedAt = page.nextUpdatedAt;
    beforeSessionId = page.nextSessionId;
  }
}

export interface EventPullRelay {
  listSessionEvents(
    sessionId: string,
    params?: MobileSessionEventsParams,
  ): Promise<MobileSessionEventsPage>;
}

const CATALOG_PAGE_SIZE = 200;
/**
 * 单页事件数。不能只按条数取大页：长 transcript 里的 tool_result 单条可达数 MB，
 * 500 条一页曾达到 20MB，导致中继断线、拉取在游标前进前反复失败。小页保证每页
 * 传输可控，失败时也能从已落库的游标继续；小事件多时最多放大到 50 条。
 */
const INITIAL_EVENT_PAGE_SIZE = 20;
const MIN_EVENT_PAGE_SIZE = 1;
const MAX_EVENT_PAGE_SIZE = 50;
const TARGET_EVENT_PAGE_BYTES = 4 * 1024 * 1024;

function estimateEventBytes(events: readonly MobileEvent[]): number {
  let bytes = 0;
  for (const event of events) bytes += event.payloadJson.length * 2;
  return bytes;
}

function clampEventPageSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return INITIAL_EVENT_PAGE_SIZE;
  return Math.max(
    MIN_EVENT_PAGE_SIZE,
    Math.min(MAX_EVENT_PAGE_SIZE, Math.floor(value)),
  );
}

function nextEventPageSize(
  pageSize: number,
  events: readonly MobileEvent[],
): number {
  const bytes = estimateEventBytes(events);
  if (bytes > TARGET_EVENT_PAGE_BYTES) {
    return Math.max(MIN_EVENT_PAGE_SIZE, Math.floor(pageSize / 2));
  }
  if (bytes < TARGET_EVENT_PAGE_BYTES / 2) {
    return Math.min(MAX_EVENT_PAGE_SIZE, pageSize * 2);
  }
  return pageSize;
}

/**
 * Shrink the next older-page size after a failed fetch. A page that times out
 * may contain multi-MB tool results; retrying the same size would keep hitting
 * the same oversized page forever.
 */
export function smallerEventPageSize(current: number | undefined): number {
  return Math.max(MIN_EVENT_PAGE_SIZE, Math.floor(clampEventPageSize(current) / 2));
}

/**
 * Pull session catalog changes from the last local cursor, merge them into the
 * cache and return the cached session list. Resets the profile once if the
 * daemon store epoch changed.
 */
export async function syncCatalog(
  relay: CatalogSyncRelay,
  cache: SessionCache,
  profileKey: string,
): Promise<MobileSession[]> {
  const meta = await cache.loadSyncMeta(profileKey);
  let afterUpdatedAt = meta?.afterUpdatedAt;
  let afterSessionId = meta?.afterSessionId;
  let expectedEpoch = meta?.storeEpoch;
  let reset = false;

  while (true) {
    const page = await relay.listSessionChanges({
      ...(afterUpdatedAt === undefined ? {} : { afterUpdatedAt }),
      ...(afterSessionId === undefined ? {} : { afterSessionId }),
      limit: CATALOG_PAGE_SIZE,
    });
    if (expectedEpoch !== undefined && page.storeEpoch !== expectedEpoch) {
      if (reset) throw new Error('session cache epoch changed repeatedly');
      reset = true;
      await cache.resetProfile(profileKey);
      afterUpdatedAt = undefined;
      afterSessionId = undefined;
      expectedEpoch = page.storeEpoch;
      continue;
    }
    expectedEpoch = page.storeEpoch;
    const nextUpdatedAt = page.nextUpdatedAt ?? afterUpdatedAt;
    const nextSessionId = page.nextSessionId ?? afterSessionId;
    await cache.applySessionChanges(profileKey, page.changes, {
      ...(nextUpdatedAt === undefined ? {} : { afterUpdatedAt: nextUpdatedAt }),
      ...(nextSessionId === undefined ? {} : { afterSessionId: nextSessionId }),
      storeEpoch: page.storeEpoch,
    });
    await cache.propagateWorkspaceGit(
      profileKey,
      page.changes.flatMap((change) => (change.kind === 'session' ? [change.session] : [])),
    );
    const progressed =
      nextUpdatedAt !== afterUpdatedAt || nextSessionId !== afterSessionId;
    afterUpdatedAt = nextUpdatedAt;
    afterSessionId = nextSessionId;
    if (!page.hasMore) break;
    if (page.changes.length === 0 && !progressed) {
      throw new Error('session catalog pagination made no progress');
    }
  }
  return cache.loadSessions(profileKey);
}

interface WorkspaceGitRelay {
  request<T>(method: string, params?: Record<string, unknown>): Promise<T>;
}

function workspaceGitSignature(session: MobileSession): string {
  return JSON.stringify({ status: session.gitStatus, branch: session.gitBranch });
}

/**
 * 旧缓存可能在同一工作区留下不一致的 Git 字段。发现冲突时向 Daemon 取一个
 * 会话的权威结果并写回整组；一致时不发请求。
 */
export async function reconcileWorkspaceGit(
  relay: WorkspaceGitRelay,
  cache: SessionCache,
  profileKey: string,
  sessions: readonly MobileSession[],
): Promise<MobileSession[]> {
  const byWorkspace = new Map<string, MobileSession[]>();
  for (const session of sessions) {
    if (session.projectPath === undefined) continue;
    const list = byWorkspace.get(session.projectPath);
    if (list === undefined) byWorkspace.set(session.projectPath, [session]);
    else list.push(session);
  }
  let changed = false;
  for (const group of byWorkspace.values()) {
    if (group.length < 2) continue;
    const signature = workspaceGitSignature(group[0]!);
    if (group.every((session) => workspaceGitSignature(session) === signature)) continue;
    const freshest = group.reduce((best, session) =>
      session.updatedAt > best.updatedAt ? session : best,
    );
    try {
      const result = await relay.request<{ session?: MobileSession }>('get_session', {
        sessionId: freshest.id,
      });
      if (result.session !== undefined) {
        await cache.propagateWorkspaceGit(profileKey, [result.session]);
        changed = true;
      }
    } catch {
      // 冲突修复失败不阻断已经成功的目录同步，下次刷新再试。
    }
  }
  return changed ? cache.loadSessions(profileKey) : [...sessions];
}

export interface PullSessionEventsOptions {
  /** Called with each page right before it is appended to the cache. */
  onEvents?: (events: readonly MobileEvent[]) => void;
  /** Called with each page's cursors for callers tracking the session window. */
  onPage?: (page: { lastSeq: number; firstSeq: number }) => void;
  /** Returning false stops the pull before the next page is fetched. */
  shouldContinue?: () => boolean;
}

/**
 * Pull durable events from the local cursor to the target sequence, appending
 * each page to the cache when one is available. An empty page advances the
 * cursor to the daemon's lastSeq (events in between were deleted) and ends the
 * round. An optional predicate stops the pull once its screen has gone away.
 * Without a cache the same bounded, byte-adaptive pagination still applies.
 */
export async function pullSessionEvents(
  relay: EventPullRelay,
  cache: SessionCache | null,
  profileKey: string | null,
  sessionId: string,
  afterSeq: number,
  targetSeq: number,
  options: PullSessionEventsOptions = {},
): Promise<number> {
  let cursor = afterSeq;
  let target = Math.max(targetSeq, afterSeq);
  let pageSize = INITIAL_EVENT_PAGE_SIZE;
  const shouldContinue = (): boolean => options.shouldContinue?.() ?? true;
  while (cursor < target) {
    if (!shouldContinue()) break;
    const page = await relay.listSessionEvents(sessionId, {
      afterSeq: cursor,
      limit: pageSize,
    });
    options.onPage?.(page);
    if (!shouldContinue()) break;
    if (page.events.length === 0) {
      const next = Math.max(cursor, page.lastSeq);
      if (cache !== null && profileKey !== null) {
        await cache.appendEvents(profileKey, sessionId, [], next, page.firstSeq);
      }
      cursor = next;
      break;
    }
    options.onEvents?.(page.events);
    const last = page.events.at(-1)!;
    cursor = last.seq;
    target = Math.max(target, page.lastSeq);
    if (cache !== null && profileKey !== null) {
      await cache.appendEvents(
        profileKey,
        sessionId,
        page.events,
        cursor,
        page.firstSeq,
      );
    }
    pageSize = nextEventPageSize(pageSize, page.events);
  }
  if (shouldContinue() && cache !== null && profileKey !== null) {
    try {
      await cache.enforceBudget(profileKey);
    } catch {
      // Cache budget enforcement is best effort.
    }
  }
  return cursor;
}

export interface LoadOlderEventPageOptions {
  /** Starts at 20 and adapts to 1–50 for the next page. One request, no loop. */
  pageSize?: number;
  /** Highest seq already applied/cached; cache metadata never moves backwards. */
  localLastSeq?: number;
  /**
   * Replace the cached session window with this page instead of appending.
   * Used when a stale cached window must jump straight to the latest page.
   */
  replaceCache?: boolean;
  /** Checked after the response and before the cache write. */
  shouldContinue?: () => boolean;
}

export interface OlderEventPageResult {
  /** Ascending events with seq < beforeSeq. */
  events: MobileEvent[];
  /** Daemon head at read time. */
  lastSeq: number;
  /** Earliest durable seq in the session at read time; 0 when unknown/empty. */
  firstSeq: number;
  /** Adaptive size for the next scroll-back page. */
  nextPageSize: number;
}

/**
 * Fetch exactly one page of durable history older than `beforeSeq`.
 * The cache high-water mark only advances to the largest stored seq; the
 * daemon head (`page.lastSeq`) can be ahead of the cached rows.
 */
export async function pullSessionEventsBefore(
  relay: EventPullRelay,
  cache: SessionCache | null,
  profileKey: string | null,
  sessionId: string,
  beforeSeq: number,
  options: LoadOlderEventPageOptions = {},
): Promise<OlderEventPageResult> {
  const pageSize = clampEventPageSize(options.pageSize);
  const page = await relay.listSessionEvents(sessionId, { beforeSeq, limit: pageSize });
  const shouldContinue = (): boolean => options.shouldContinue?.() ?? true;
  if (shouldContinue() && cache !== null && profileKey !== null) {
    if (options.replaceCache === true) {
      const highestStored = page.events.at(-1)?.seq ?? 0;
      await cache.replaceEvents(
        profileKey,
        sessionId,
        page.events,
        highestStored,
        page.firstSeq,
      );
    } else {
      const highestStored = Math.max(
        options.localLastSeq ?? 0,
        page.events.at(-1)?.seq ?? 0,
      );
      await cache.appendEvents(
        profileKey,
        sessionId,
        page.events,
        highestStored,
        page.firstSeq,
      );
    }
    try {
      await cache.enforceBudget(profileKey);
    } catch {
      // Cache budget enforcement is best effort.
    }
  }
  return {
    events: page.events,
    lastSeq: page.lastSeq,
    firstSeq: page.firstSeq,
    nextPageSize: nextEventPageSize(pageSize, page.events),
  };
}
