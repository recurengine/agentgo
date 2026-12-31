import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import {
  SessionCache,
  type CachedEventRow,
  type CachedSessionRow,
  type SessionCacheStore,
  type SessionCacheSyncMeta,
} from './session-cache.js';
import { initializeCacheSchema } from './session-cache-schema.js';

/** Wait before retrying a write that lost the race between connections. */
const WRITE_RETRY_DELAY_MS = 150;

interface SyncMetaRow {
  after_updated_at: number | null;
  after_session_id: string | null;
  store_epoch: string;
}

interface EventRow {
  seq: number;
  data_json: string;
  created_at: number;
}

function isDatabaseLocked(error: unknown): boolean {
  return error instanceof Error && /database is locked/i.test(error.message);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class SqliteSessionCacheStore implements SessionCacheStore {
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly db: SQLiteDatabase) {}

  /**
   * Serialize every write on the shared connection. expo-sqlite executes
   * `withExclusiveTransactionAsync` on a second connection and aborts other
   * writes with "database is locked" while that transaction is active, so the
   * cache keeps all writes on one connection and queues transactions instead.
   * A transient SQLITE_BUSY is retried once as a safety net.
   */
  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      try {
        return await task();
      } catch (error) {
        if (!isDatabaseLocked(error)) throw error;
        await delay(WRITE_RETRY_DELAY_MS);
        return task();
      }
    };
    const result = this.writeChain.then(run);
    this.writeChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async loadSessions(profileKey: string): Promise<CachedSessionRow[]> {
    const rows = await this.db.getAllAsync<{
      session_id: string;
      updated_at: number;
      data_json: string;
    }>(
      `SELECT session_id, updated_at, data_json FROM cache_session
       WHERE profile_key = ? ORDER BY updated_at ASC, session_id ASC`,
      profileKey,
    );
    return rows.map((row) => ({
      sessionId: row.session_id,
      updatedAt: row.updated_at,
      dataJson: row.data_json,
    }));
  }

  async loadSession(
    profileKey: string,
    sessionId: string,
  ): Promise<CachedSessionRow | null> {
    const row = await this.db.getFirstAsync<{
      session_id: string;
      updated_at: number;
      data_json: string;
    }>(
      `SELECT session_id, updated_at, data_json FROM cache_session
       WHERE profile_key = ? AND session_id = ?`,
      profileKey,
      sessionId,
    );
    if (row === null) return null;
    return {
      sessionId: row.session_id,
      updatedAt: row.updated_at,
      dataJson: row.data_json,
    };
  }

  async applySessionChanges(
    profileKey: string,
    upserts: readonly CachedSessionRow[],
    deletes: readonly string[],
    meta: SessionCacheSyncMeta,
  ): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.withTransactionAsync(async () => {
        for (const upsert of upserts) {
          await this.db.runAsync(
            `INSERT INTO cache_session(profile_key, session_id, updated_at, data_json)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(profile_key, session_id) DO UPDATE SET
               updated_at = excluded.updated_at,
               data_json = excluded.data_json`,
            profileKey,
            upsert.sessionId,
            upsert.updatedAt,
            upsert.dataJson,
          );
        }
        for (const sessionId of deletes) {
          await this.db.runAsync(
            'DELETE FROM cache_session WHERE profile_key = ? AND session_id = ?',
            profileKey,
            sessionId,
          );
          await this.db.runAsync(
            'DELETE FROM cache_event WHERE profile_key = ? AND session_id = ?',
            profileKey,
            sessionId,
          );
          await this.db.runAsync(
            'DELETE FROM cache_event_meta WHERE profile_key = ? AND session_id = ?',
            profileKey,
            sessionId,
          );
        }
        await this.db.runAsync(
          `INSERT INTO cache_sync_meta(
             profile_key, after_updated_at, after_session_id, store_epoch, updated_at
           ) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(profile_key) DO UPDATE SET
             after_updated_at = excluded.after_updated_at,
             after_session_id = excluded.after_session_id,
             store_epoch = excluded.store_epoch,
             updated_at = excluded.updated_at`,
          profileKey,
          meta.afterUpdatedAt ?? null,
          meta.afterSessionId ?? null,
          meta.storeEpoch,
          Date.now(),
        );
      }),
    );
  }

  async replaceSessionSnapshots(
    profileKey: string,
    rows: readonly CachedSessionRow[],
  ): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.withTransactionAsync(async () => {
        await this.db.runAsync(
          'DELETE FROM cache_session WHERE profile_key = ?',
          profileKey,
        );
        for (const row of rows) {
          await this.db.runAsync(
            `INSERT INTO cache_session(profile_key, session_id, updated_at, data_json)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(profile_key, session_id) DO UPDATE SET
               updated_at = excluded.updated_at,
               data_json = excluded.data_json`,
            profileKey,
            row.sessionId,
            row.updatedAt,
            row.dataJson,
          );
        }
      }),
    );
  }

  async loadSyncMeta(profileKey: string): Promise<SessionCacheSyncMeta | null> {
    const row = await this.db.getFirstAsync<SyncMetaRow>(
      `SELECT after_updated_at, after_session_id, store_epoch
       FROM cache_sync_meta WHERE profile_key = ?`,
      profileKey,
    );
    if (row === null) return null;
    return {
      ...(row.after_updated_at === null
        ? {}
        : { afterUpdatedAt: row.after_updated_at }),
      ...(row.after_session_id === null ? {} : { afterSessionId: row.after_session_id }),
      storeEpoch: row.store_epoch,
    };
  }

  async saveStoreEpoch(profileKey: string, epoch: string): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.runAsync(
        `INSERT INTO cache_sync_meta(
           profile_key, after_updated_at, after_session_id, store_epoch, updated_at
         ) VALUES (?, NULL, NULL, ?, ?)
         ON CONFLICT(profile_key) DO UPDATE SET store_epoch = excluded.store_epoch`,
        profileKey,
        epoch,
        Date.now(),
      ),
    );
  }

  async loadDocument(profileKey: string, key: string): Promise<string | null> {
    const row = await this.db.getFirstAsync<{ data_json: string }>(
      `SELECT data_json FROM cache_document
       WHERE profile_key = ? AND cache_key = ?`,
      profileKey,
      key,
    );
    return row?.data_json ?? null;
  }

  async saveDocument(profileKey: string, key: string, dataJson: string): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.runAsync(
        `INSERT INTO cache_document(profile_key, cache_key, data_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(profile_key, cache_key) DO UPDATE SET
           data_json = excluded.data_json,
           updated_at = excluded.updated_at`,
        profileKey,
        key,
        dataJson,
        Date.now(),
      ),
    );
  }

  async deleteDocument(profileKey: string, key: string): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.runAsync(
        'DELETE FROM cache_document WHERE profile_key = ? AND cache_key = ?',
        profileKey,
        key,
      ),
    );
  }

  async loadEvents(
    profileKey: string,
    sessionId: string,
  ): Promise<{ events: CachedEventRow[]; lastSeq: number; firstSeq: number }> {
    const rows = await this.db.getAllAsync<EventRow>(
      `SELECT seq, data_json, created_at FROM cache_event
       WHERE profile_key = ? AND session_id = ? ORDER BY seq ASC`,
      profileKey,
      sessionId,
    );
    const meta = await this.db.getFirstAsync<{ last_seq: number; first_seq: number }>(
      `SELECT last_seq, first_seq FROM cache_event_meta
       WHERE profile_key = ? AND session_id = ?`,
      profileKey,
      sessionId,
    );
    return {
      events: rows.map((row) => ({
        seq: row.seq,
        createdAt: row.created_at,
        dataJson: row.data_json,
      })),
      lastSeq: meta?.last_seq ?? 0,
      firstSeq: meta?.first_seq ?? 0,
    };
  }

  async loadEventsPage(
    profileKey: string,
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): Promise<{ events: CachedEventRow[]; lastSeq: number; firstSeq: number }> {
    const rows = await this.db.getAllAsync<EventRow>(
      `SELECT seq, data_json, created_at FROM cache_event
       WHERE profile_key = ? AND session_id = ? AND seq > ?
       ORDER BY seq ASC LIMIT ?`,
      profileKey,
      sessionId,
      afterSeq,
      Math.max(1, Math.floor(limit)),
    );
    const meta = await this.db.getFirstAsync<{ last_seq: number; first_seq: number }>(
      `SELECT last_seq, first_seq FROM cache_event_meta
       WHERE profile_key = ? AND session_id = ?`,
      profileKey,
      sessionId,
    );
    return {
      events: rows.map((row) => ({
        seq: row.seq,
        createdAt: row.created_at,
        dataJson: row.data_json,
      })),
      lastSeq: meta?.last_seq ?? 0,
      firstSeq: meta?.first_seq ?? 0,
    };
  }

  async appendEvents(
    profileKey: string,
    sessionId: string,
    events: readonly CachedEventRow[],
    lastSeq: number,
    firstSeq: number,
  ): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.withTransactionAsync(async () => {
        await appendInTransaction(this.db, profileKey, sessionId, events, lastSeq, firstSeq);
      }),
    );
  }

  async replaceEvents(
    profileKey: string,
    sessionId: string,
    events: readonly CachedEventRow[],
    lastSeq: number,
    firstSeq: number,
  ): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.withTransactionAsync(async () => {
        await this.db.runAsync(
          'DELETE FROM cache_event WHERE profile_key = ? AND session_id = ?',
          profileKey,
          sessionId,
        );
        await this.db.runAsync(
          'DELETE FROM cache_event_meta WHERE profile_key = ? AND session_id = ?',
          profileKey,
          sessionId,
        );
        await appendInTransaction(this.db, profileKey, sessionId, events, lastSeq, firstSeq);
      }),
    );
  }

  async deleteEvents(profileKey: string, sessionId: string): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.withTransactionAsync(async () => {
        await this.db.runAsync(
          'DELETE FROM cache_event WHERE profile_key = ? AND session_id = ?',
          profileKey,
          sessionId,
        );
        await this.db.runAsync(
          'DELETE FROM cache_event_meta WHERE profile_key = ? AND session_id = ?',
          profileKey,
          sessionId,
        );
      }),
    );
  }

  async touchSession(profileKey: string, sessionId: string, at: number): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.runAsync(
        `INSERT INTO cache_event_meta(profile_key, session_id, last_seq, first_seq, last_access, bytes)
         VALUES (?, ?, 0, 0, ?, 0)
         ON CONFLICT(profile_key, session_id) DO UPDATE SET
           last_access = excluded.last_access`,
        profileKey,
        sessionId,
        at,
      ),
    );
  }

  async listSessionEventSizes(
    profileKey: string,
  ): Promise<Array<{ sessionId: string; bytes: number; lastAccess: number }>> {
    const rows = await this.db.getAllAsync<{
      session_id: string;
      bytes: number;
      last_access: number;
    }>(
      `SELECT session_id, bytes, last_access FROM cache_event_meta
       WHERE profile_key = ?`,
      profileKey,
    );
    return rows.map((row) => ({
      sessionId: row.session_id,
      bytes: row.bytes,
      lastAccess: row.last_access,
    }));
  }

  async resetProfile(profileKey: string): Promise<void> {
    await this.enqueueWrite(() =>
      this.db.withTransactionAsync(async () => {
        for (const table of [
          'cache_session',
          'cache_sync_meta',
          'cache_event',
          'cache_event_meta',
          'cache_document',
        ]) {
          await this.db.runAsync(`DELETE FROM ${table} WHERE profile_key = ?`, profileKey);
        }
      }),
    );
  }

  async close(): Promise<void> {
    await this.writeChain;
    await this.db.closeAsync();
  }
}

/** Match SQLite's length(text): count Unicode code points, not UTF-16 units. */
function sqliteTextLength(value: string): number {
  let length = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    // JSON strings are well-formed UTF-16; skip the low half of a surrogate pair.
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    length += 1;
  }
  return length;
}

async function appendInTransaction(
  txn: SQLiteDatabase,
  profileKey: string,
  sessionId: string,
  events: readonly CachedEventRow[],
  lastSeq: number,
  firstSeq: number,
): Promise<void> {
  for (const event of events) {
    await txn.runAsync(
      `INSERT OR REPLACE INTO cache_event(
         profile_key, session_id, seq, data_json, created_at
       ) VALUES (?, ?, ?, ?, ?)`,
      profileKey,
      sessionId,
      event.seq,
      event.dataJson,
      event.createdAt,
    );
  }
  let addedBytes = 0;
  for (const event of events) addedBytes += sqliteTextLength(event.dataJson);
  await txn.runAsync(
    `INSERT INTO cache_event_meta(
       profile_key, session_id, last_seq, first_seq, last_access, bytes
     )
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_key, session_id) DO UPDATE SET
       last_seq = MAX(cache_event_meta.last_seq, excluded.last_seq),
       first_seq = CASE
         WHEN excluded.first_seq > 0 THEN excluded.first_seq
         ELSE cache_event_meta.first_seq
       END,
       last_access = excluded.last_access,
       bytes = cache_event_meta.bytes + excluded.bytes`,
    profileKey,
    sessionId,
    lastSeq,
    Math.max(0, firstSeq),
    Date.now(),
    addedBytes,
  );
}

/** Open the shared plaintext session cache database. */
export async function openSessionCache(): Promise<SessionCache> {
  const db = await openDatabaseAsync('agentgo-cache.db');
  await initializeCacheSchema(db);
  return new SessionCache(new SqliteSessionCacheStore(db));
}
