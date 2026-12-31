import {
  SESSION_CACHE_MAX_BYTES,
  type MobileEvent,
  type MobileSession,
  type MobileSessionChange,
} from '@agentgo/core/mobile';

export interface CachedSessionRow {
  sessionId: string;
  updatedAt: number;
  dataJson: string;
}

export interface CachedEventRow {
  seq: number;
  createdAt: number;
  dataJson: string;
}

export interface SessionCacheSyncMeta {
  afterUpdatedAt?: number;
  afterSessionId?: string;
  storeEpoch: string;
}

export interface SessionCacheStore {
  loadSessions(profileKey: string): Promise<CachedSessionRow[]>;
  loadSession(profileKey: string, sessionId: string): Promise<CachedSessionRow | null>;
  applySessionChanges(
    profileKey: string,
    upserts: readonly CachedSessionRow[],
    deletes: readonly string[],
    meta: SessionCacheSyncMeta,
  ): Promise<void>;
  /** 全量替换会话快照行；不修改同步游标。 */
  replaceSessionSnapshots(profileKey: string, rows: readonly CachedSessionRow[]): Promise<void>;
  loadSyncMeta(profileKey: string): Promise<SessionCacheSyncMeta | null>;
  saveStoreEpoch(profileKey: string, epoch: string): Promise<void>;
  loadDocument(profileKey: string, key: string): Promise<string | null>;
  saveDocument(profileKey: string, key: string, dataJson: string): Promise<void>;
  deleteDocument(profileKey: string, key: string): Promise<void>;
  loadEvents(
    profileKey: string,
    sessionId: string,
  ): Promise<{ events: CachedEventRow[]; lastSeq: number; firstSeq: number }>;
  loadEventsPage(
    profileKey: string,
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): Promise<{ events: CachedEventRow[]; lastSeq: number; firstSeq: number }>;
  appendEvents(
    profileKey: string,
    sessionId: string,
    events: readonly CachedEventRow[],
    lastSeq: number,
    firstSeq: number,
  ): Promise<void>;
  replaceEvents(
    profileKey: string,
    sessionId: string,
    events: readonly CachedEventRow[],
    lastSeq: number,
    firstSeq: number,
  ): Promise<void>;
  deleteEvents(profileKey: string, sessionId: string): Promise<void>;
  touchSession(profileKey: string, sessionId: string, at: number): Promise<void>;
  listSessionEventSizes(
    profileKey: string,
  ): Promise<Array<{ sessionId: string; bytes: number; lastAccess: number }>>;
  resetProfile(profileKey: string): Promise<void>;
  close(): Promise<void>;
}

/** Key a cache profile by server + computer so computers/accounts never mix. */
export function sessionCacheProfileKey(serverUrl: string, computerId: string): string {
  return `${serverUrl}::${computerId}`;
}

/**
 * High-level session/event cache. Storage is pluggable: expo-sqlite on device,
 * the in-memory store in tests.
 */
export class SessionCache {
  private readonly pins = new Map<string, Set<string>>();

  constructor(
    private readonly store: SessionCacheStore,
    private readonly maxBytes = SESSION_CACHE_MAX_BYTES,
  ) {}

  async loadSessions(profileKey: string): Promise<MobileSession[]> {
    const rows = await this.store.loadSessions(profileKey);
    return rows.flatMap((row) => {
      const session = parseJson<MobileSession>(row.dataJson);
      return session === null ? [] : [session];
    });
  }

  async loadSession(profileKey: string, sessionId: string): Promise<MobileSession | null> {
    const row = await this.store.loadSession(profileKey, sessionId);
    return row === null ? null : parseJson<MobileSession>(row.dataJson);
  }

  async applySessionChanges(
    profileKey: string,
    changes: readonly MobileSessionChange[],
    meta: SessionCacheSyncMeta,
  ): Promise<void> {
    const upserts: CachedSessionRow[] = [];
    const deletes: string[] = [];
    for (const change of changes) {
      if (change.kind === 'deletion') {
        deletes.push(change.sessionId);
        continue;
      }
      upserts.push({
        sessionId: change.session.id,
        updatedAt: change.changedAt,
        dataJson: JSON.stringify(change.session),
      });
    }
    await this.store.applySessionChanges(profileKey, upserts, deletes, meta);
  }

  /**
   * 下拉刷新拿到全量会话快照后整体替换缓存行，用于刷新 Git 状态等运行时字段。
   * 不推进目录同步游标；下一次增量会幂等重放。
   */
  async replaceSessionSnapshots(
    profileKey: string,
    sessions: readonly MobileSession[],
  ): Promise<void> {
    await this.store.replaceSessionSnapshots(
      profileKey,
      sessions.map((session) => ({
        sessionId: session.id,
        updatedAt: session.updatedAt,
        dataJson: JSON.stringify(session),
      })),
    );
  }

  /**
   * 把权威会话带回的 Git 字段写到同工作区的所有本地会话。Daemon 按工作区
   * 给出同一个值，因此不需要再逐个请求；省略字段表示该工作区当前没有状态。
   */
  async propagateWorkspaceGit(
    profileKey: string,
    sources: readonly MobileSession[],
  ): Promise<void> {
    const byWorkspace = new Map<
      string,
      { gitStatus?: MobileSession['gitStatus']; gitBranch?: string }
    >();
    for (const session of sources) {
      if (session.projectPath === undefined) continue;
      byWorkspace.set(session.projectPath, {
        ...(session.gitStatus === undefined ? {} : { gitStatus: session.gitStatus }),
        ...(session.gitBranch === undefined ? {} : { gitBranch: session.gitBranch }),
      });
    }
    if (byWorkspace.size === 0) return;
    const rows = await this.store.loadSessions(profileKey);
    let changed = false;
    const nextRows = rows.flatMap((row) => {
      const session = parseJson<MobileSession>(row.dataJson);
      if (session === null) return [row];
      const update =
        session.projectPath === undefined
          ? undefined
          : byWorkspace.get(session.projectPath);
      if (update === undefined) return [row];
      const next: MobileSession = { ...session };
      if (update.gitStatus === undefined) delete next.gitStatus;
      else next.gitStatus = update.gitStatus;
      if (update.gitBranch === undefined) delete next.gitBranch;
      else next.gitBranch = update.gitBranch;
      if (JSON.stringify(next) === row.dataJson) return [row];
      changed = true;
      return [{ ...row, dataJson: JSON.stringify(next) }];
    });
    if (changed) await this.store.replaceSessionSnapshots(profileKey, nextRows);
  }

  loadSyncMeta(profileKey: string): Promise<SessionCacheSyncMeta | null> {
    return this.store.loadSyncMeta(profileKey);
  }

  async loadStoreEpoch(profileKey: string): Promise<string | null> {
    const meta = await this.store.loadSyncMeta(profileKey);
    return meta?.storeEpoch ?? null;
  }

  saveStoreEpoch(profileKey: string, epoch: string): Promise<void> {
    return this.store.saveStoreEpoch(profileKey, epoch);
  }

  async loadDocument<T>(profileKey: string, key: string): Promise<T | null> {
    const json = await this.store.loadDocument(profileKey, key);
    return json === null ? null : parseJson<T>(json);
  }

  async saveDocument(profileKey: string, key: string, value: unknown): Promise<void> {
    await this.store.saveDocument(profileKey, key, JSON.stringify(value));
  }

  deleteDocument(profileKey: string, key: string): Promise<void> {
    return this.store.deleteDocument(profileKey, key);
  }

  async loadEvents(
    profileKey: string,
    sessionId: string,
  ): Promise<{ events: MobileEvent[]; lastSeq: number; firstSeq: number }> {
    const stored = await this.store.loadEvents(profileKey, sessionId);
    return {
      events: stored.events.flatMap((row) => {
        const event = parseJson<MobileEvent>(row.dataJson);
        return event === null ? [] : [event];
      }),
      lastSeq: stored.lastSeq,
      firstSeq: stored.firstSeq,
    };
  }

  async loadEventsPage(
    profileKey: string,
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): Promise<{ events: MobileEvent[]; lastSeq: number; firstSeq: number }> {
    const stored = await this.store.loadEventsPage(profileKey, sessionId, afterSeq, limit);
    return {
      events: stored.events.flatMap((row) => {
        const event = parseJson<MobileEvent>(row.dataJson);
        return event === null ? [] : [event];
      }),
      lastSeq: stored.lastSeq,
      firstSeq: stored.firstSeq,
    };
  }

  async appendEvents(
    profileKey: string,
    sessionId: string,
    events: readonly MobileEvent[],
    lastSeq: number,
    firstSeq: number,
  ): Promise<void> {
    await this.store.appendEvents(profileKey, sessionId, toRows(events), lastSeq, firstSeq);
  }

  async replaceEvents(
    profileKey: string,
    sessionId: string,
    events: readonly MobileEvent[],
    lastSeq: number,
    firstSeq: number,
  ): Promise<void> {
    await this.store.replaceEvents(profileKey, sessionId, toRows(events), lastSeq, firstSeq);
  }

  deleteEvents(profileKey: string, sessionId: string): Promise<void> {
    return this.store.deleteEvents(profileKey, sessionId);
  }

  touchSession(profileKey: string, sessionId: string): Promise<void> {
    return this.store.touchSession(profileKey, sessionId, Date.now());
  }

  pinSession(profileKey: string, sessionId: string): void {
    const pinned = this.pins.get(profileKey) ?? new Set<string>();
    pinned.add(sessionId);
    this.pins.set(profileKey, pinned);
  }

  unpinSession(profileKey: string, sessionId: string): void {
    const pinned = this.pins.get(profileKey);
    if (pinned === undefined) return;
    pinned.delete(sessionId);
    if (pinned.size === 0) this.pins.delete(profileKey);
  }

  /** Evict whole least-recently-used sessions until the logical budget fits. */
  async enforceBudget(profileKey: string): Promise<void> {
    const sizes = await this.store.listSessionEventSizes(profileKey);
    let total = sizes.reduce((sum, entry) => sum + entry.bytes, 0);
    if (total <= this.maxBytes) return;
    const pinned = this.pins.get(profileKey) ?? new Set<string>();
    const candidates = sizes
      .filter((entry) => !pinned.has(entry.sessionId))
      .sort((left, right) => left.lastAccess - right.lastAccess);
    for (const candidate of candidates) {
      if (total <= this.maxBytes) break;
      await this.store.deleteEvents(profileKey, candidate.sessionId);
      total -= candidate.bytes;
    }
  }

  resetProfile(profileKey: string): Promise<void> {
    this.pins.delete(profileKey);
    return this.store.resetProfile(profileKey);
  }

  close(): Promise<void> {
    return this.store.close();
  }
}

function toRows(events: readonly MobileEvent[]): CachedEventRow[] {
  return events.map((event) => ({
    seq: event.seq,
    createdAt: event.createdAt,
    dataJson: JSON.stringify(event),
  }));
}

function parseJson<T>(json: string): T | null {
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

interface MemoryEventMeta {
  lastSeq: number;
  firstSeq: number;
  lastAccess: number;
  bytes: number;
}

/** In-memory store used by Jest, where the native SQLite module is unavailable. */
export class MemorySessionCacheStore implements SessionCacheStore {
  private readonly sessions = new Map<string, Map<string, CachedSessionRow>>();
  private readonly syncMeta = new Map<string, SessionCacheSyncMeta>();
  private readonly events = new Map<string, Map<string, Map<number, CachedEventRow>>>();
  private readonly eventMeta = new Map<string, Map<string, MemoryEventMeta>>();
  private readonly documents = new Map<string, Map<string, string>>();

  async loadSessions(profileKey: string): Promise<CachedSessionRow[]> {
    return [...(this.sessions.get(profileKey)?.values() ?? [])].sort(
      (left, right) => left.updatedAt - right.updatedAt,
    );
  }

  async loadSession(profileKey: string, sessionId: string): Promise<CachedSessionRow | null> {
    return this.sessions.get(profileKey)?.get(sessionId) ?? null;
  }

  async applySessionChanges(
    profileKey: string,
    upserts: readonly CachedSessionRow[],
    deletes: readonly string[],
    meta: SessionCacheSyncMeta,
  ): Promise<void> {
    const sessions = this.sessions.get(profileKey) ?? new Map<string, CachedSessionRow>();
    this.sessions.set(profileKey, sessions);
    for (const upsert of upserts) sessions.set(upsert.sessionId, { ...upsert });
    for (const sessionId of deletes) {
      sessions.delete(sessionId);
      this.events.get(profileKey)?.delete(sessionId);
      this.eventMeta.get(profileKey)?.delete(sessionId);
    }
    this.syncMeta.set(profileKey, { ...meta });
  }

  async replaceSessionSnapshots(
    profileKey: string,
    rows: readonly CachedSessionRow[],
  ): Promise<void> {
    const sessions = new Map<string, CachedSessionRow>();
    for (const row of rows) sessions.set(row.sessionId, { ...row });
    this.sessions.set(profileKey, sessions);
  }

  async loadSyncMeta(profileKey: string): Promise<SessionCacheSyncMeta | null> {
    const meta = this.syncMeta.get(profileKey);
    return meta === undefined ? null : { ...meta };
  }

  async saveStoreEpoch(profileKey: string, epoch: string): Promise<void> {
    const current = this.syncMeta.get(profileKey);
    this.syncMeta.set(profileKey, {
      ...(current?.afterUpdatedAt === undefined
        ? {}
        : { afterUpdatedAt: current.afterUpdatedAt }),
      ...(current?.afterSessionId === undefined
        ? {}
        : { afterSessionId: current.afterSessionId }),
      storeEpoch: epoch,
    });
  }

  async loadDocument(profileKey: string, key: string): Promise<string | null> {
    return this.documents.get(profileKey)?.get(key) ?? null;
  }

  async saveDocument(profileKey: string, key: string, dataJson: string): Promise<void> {
    const documents = this.documents.get(profileKey) ?? new Map<string, string>();
    this.documents.set(profileKey, documents);
    documents.set(key, dataJson);
  }

  async deleteDocument(profileKey: string, key: string): Promise<void> {
    this.documents.get(profileKey)?.delete(key);
  }

  async loadEvents(
    profileKey: string,
    sessionId: string,
  ): Promise<{ events: CachedEventRow[]; lastSeq: number; firstSeq: number }> {
    const rows = [...(this.events.get(profileKey)?.get(sessionId)?.values() ?? [])].sort(
      (left, right) => left.seq - right.seq,
    );
    const meta = this.eventMeta.get(profileKey)?.get(sessionId);
    return {
      events: rows,
      lastSeq: meta?.lastSeq ?? 0,
      firstSeq: meta?.firstSeq ?? 0,
    };
  }

  async loadEventsPage(
    profileKey: string,
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): Promise<{ events: CachedEventRow[]; lastSeq: number; firstSeq: number }> {
    const rows = [...(this.events.get(profileKey)?.get(sessionId)?.values() ?? [])]
      .filter((row) => row.seq > afterSeq)
      .sort((left, right) => left.seq - right.seq)
      .slice(0, Math.max(1, Math.floor(limit)));
    const meta = this.eventMeta.get(profileKey)?.get(sessionId);
    return {
      events: rows,
      lastSeq: meta?.lastSeq ?? 0,
      firstSeq: meta?.firstSeq ?? 0,
    };
  }

  async appendEvents(
    profileKey: string,
    sessionId: string,
    events: readonly CachedEventRow[],
    lastSeq: number,
    firstSeq: number,
  ): Promise<void> {
    const profiles = this.events.get(profileKey) ?? new Map<string, Map<number, CachedEventRow>>();
    this.events.set(profileKey, profiles);
    const rows = profiles.get(sessionId) ?? new Map<number, CachedEventRow>();
    profiles.set(sessionId, rows);
    for (const event of events) rows.set(event.seq, { ...event });
    const meta = this.eventMeta.get(profileKey) ?? new Map<string, MemoryEventMeta>();
    this.eventMeta.set(profileKey, meta);
    const current = meta.get(sessionId);
    meta.set(sessionId, {
      lastSeq: Math.max(current?.lastSeq ?? 0, lastSeq),
      firstSeq: firstSeq > 0 ? firstSeq : (current?.firstSeq ?? 0),
      lastAccess: Date.now(),
      bytes: [...rows.values()].reduce((sum, row) => sum + row.dataJson.length, 0),
    });
  }

  async replaceEvents(
    profileKey: string,
    sessionId: string,
    events: readonly CachedEventRow[],
    lastSeq: number,
    firstSeq: number,
  ): Promise<void> {
    this.events.get(profileKey)?.delete(sessionId);
    this.eventMeta.get(profileKey)?.delete(sessionId);
    await this.appendEvents(profileKey, sessionId, events, lastSeq, firstSeq);
  }

  async deleteEvents(profileKey: string, sessionId: string): Promise<void> {
    this.events.get(profileKey)?.delete(sessionId);
    this.eventMeta.get(profileKey)?.delete(sessionId);
  }

  async touchSession(profileKey: string, sessionId: string, at: number): Promise<void> {
    const meta = this.eventMeta.get(profileKey) ?? new Map<string, MemoryEventMeta>();
    this.eventMeta.set(profileKey, meta);
    const current = meta.get(sessionId);
    meta.set(sessionId, {
      lastSeq: current?.lastSeq ?? 0,
      firstSeq: current?.firstSeq ?? 0,
      lastAccess: at,
      bytes: current?.bytes ?? 0,
    });
  }

  async listSessionEventSizes(
    profileKey: string,
  ): Promise<Array<{ sessionId: string; bytes: number; lastAccess: number }>> {
    return [...(this.eventMeta.get(profileKey)?.entries() ?? [])].map(
      ([sessionId, meta]) => ({
        sessionId,
        bytes: meta.bytes,
        lastAccess: meta.lastAccess,
      }),
    );
  }

  async resetProfile(profileKey: string): Promise<void> {
    this.sessions.delete(profileKey);
    this.syncMeta.delete(profileKey);
    this.events.delete(profileKey);
    this.eventMeta.delete(profileKey);
    this.documents.delete(profileKey);
  }

  async close(): Promise<void> {}
}
