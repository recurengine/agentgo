import type { SQLiteDatabase } from 'expo-sqlite';

/** Current schema version of the rebuildable mobile cache database. */
export const CACHE_SCHEMA_VERSION = 4;

const CONNECTION_PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
`;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cache_session (
  profile_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (profile_key, session_id)
);
CREATE INDEX IF NOT EXISTS cache_session_updated
  ON cache_session(profile_key, updated_at, session_id);
CREATE TABLE IF NOT EXISTS cache_sync_meta (
  profile_key TEXT PRIMARY KEY,
  after_updated_at INTEGER,
  after_session_id TEXT,
  store_epoch TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cache_event (
  profile_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (profile_key, session_id, seq)
);
CREATE TABLE IF NOT EXISTS cache_event_meta (
  profile_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  last_seq INTEGER NOT NULL,
  first_seq INTEGER NOT NULL DEFAULT 0,
  last_access INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (profile_key, session_id)
);
CREATE INDEX IF NOT EXISTS cache_event_meta_access
  ON cache_event_meta(profile_key, last_access);
CREATE TABLE IF NOT EXISTS cache_document (
  profile_key TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (profile_key, cache_key)
);
`;

const RESET_SQL = `
DROP TABLE IF EXISTS cache_session;
DROP TABLE IF EXISTS cache_event;
DROP TABLE IF EXISTS cache_event_meta;
DROP TABLE IF EXISTS cache_sync_meta;
DROP TABLE IF EXISTS cache_document;
`;

/** Ensure the disposable cache schema matches this client; rebuild it on any version mismatch. */
export async function initializeCacheSchema(db: SQLiteDatabase): Promise<void> {
  await db.execAsync(CONNECTION_PRAGMAS);
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  if ((row?.user_version ?? 0) === CACHE_SCHEMA_VERSION) {
    await db.execAsync(SCHEMA_SQL);
    return;
  }
  await db.withTransactionAsync(async () => {
    await db.execAsync(RESET_SQL);
    await db.execAsync(SCHEMA_SQL);
    await db.execAsync(`PRAGMA user_version = ${CACHE_SCHEMA_VERSION}`);
  });
}
