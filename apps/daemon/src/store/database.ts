import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from './migrations.js';

export type DaemonDatabase = DatabaseSync;

export const STORE_EPOCH_KEY = 'store.epoch';

const REQUIRED_SESSION_COLUMNS = [
  'title',
  'last_user_message_at',
  'desired_model_provider',
  'desired_mode',
  'project_id',
  'git_base_branch',
  'git_base_oid',
] as const;

const REQUIRED_EVENT_COLUMNS = [
  'row_kind',
  'uuid',
  'parent_uuid',
  'timestamp',
  'native_session_id',
  'subpath',
  'is_sidechain',
  'provider',
] as const;

const REQUIRED_TABLES = [
  'native_context',
  'native_transfer',
  'native_transcript_cursor',
  'usage',
  'session_tombstone',
] as const;

// Tables removed from the event-sourced schema. Reject stores that still carry
// them instead of leaving dead tables.
const OBSOLETE_TABLES = ['plan_approval'] as const;

interface NativeTableCheck {
  table: string;
  columns: readonly string[];
  primaryKey: readonly string[];
  removed: readonly string[];
}

// Startup must reject databases that still carry the old native ledger columns
// or composite primary keys.
const NATIVE_TABLE_CHECKS: readonly NativeTableCheck[] = [
  {
    table: 'native_context',
    columns: [
      'id',
      'session_id',
      'agent_id',
      'route',
      'kind',
      'native_session_id',
      'source_native_session_id',
      'agent_version',
      'storage_root',
      'workspace_path',
      'state',
      'covered_through_seq',
      'last_error',
      'created_at',
      'updated_at',
    ],
    primaryKey: ['id'],
    removed: ['environment_id', 'storage_scope', 'epoch', 'last_transfer_id'],
  },
  {
    table: 'native_transfer',
    columns: [
      'id',
      'session_id',
      'agent_id',
      'route',
      'source_agent_id',
      'mode',
      'strategy',
      'from_seq',
      'to_seq',
      'status',
      'marker',
      'seed_uuids_json',
      'error_json',
      'created_at',
      'completed_at',
    ],
    primaryKey: ['id'],
    removed: ['environment_id'],
  },
  {
    table: 'native_transcript_cursor',
    columns: ['id', 'session_id', 'agent_id', 'route', 'path', 'offset', 'size', 'updated_at'],
    primaryKey: ['id'],
    removed: ['environment_id'],
  },
];

const REMOVED_SESSION_COLUMNS = ['environment_id', 'lease_id', 'fencing'] as const;

// Pre-singular schema table names. A database carrying any of these was created
// before the singular rename; reject it instead of silently orphaning its data.
const LEGACY_TABLES = [
  '_migrations',
  'sessions',
  'turns',
  'usages',
  'events',
  'native_contexts',
  'native_transfers',
  'native_transcript_cursors',
  'permissions',
  'settings',
  'providers',
  'model_requests',
  'projects',
] as const;

function tableNames(db: DatabaseSync): Set<string> {
  return new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
      name: string;
    }>).map((row) => row.name),
  );
}

function tableColumns(db: DatabaseSync, table: string): Map<string, number> {
  const rows = db
    .prepare('SELECT name, pk FROM pragma_table_info(?)')
    .all(table) as Array<{ name: string; pk: number }>;
  return new Map(rows.map((row) => [row.name, row.pk]));
}

function primaryKeyColumns(columns: Map<string, number>): string[] {
  return [...columns.entries()]
    .filter(([, pk]) => pk > 0)
    .sort((left, right) => left[1] - right[1])
    .map(([name]) => name);
}

function assertNoLegacySchema(db: DatabaseSync, filePath: string): void {
  const tables = tableNames(db);
  const legacy = LEGACY_TABLES.filter((table) => tables.has(table));
  if (legacy.length === 0) return;
  db.close();
  throw new Error(
    `Daemon database schema is outdated (legacy tables: ${legacy.join(', ')}): ${filePath}. ` +
      'Delete the local Daemon database and restart Daemon to recreate it.',
  );
}

function assertCurrentSchema(db: DatabaseSync, filePath: string): void {
  const sessionColumns = new Set(
    (db.prepare("SELECT name FROM pragma_table_info('session')").all() as Array<{
      name: string;
    }>).map((row) => row.name),
  );
  const turnColumns = new Set(
    (db.prepare("SELECT name FROM pragma_table_info('turn')").all() as Array<{
      name: string;
    }>).map((row) => row.name),
  );
  const eventColumns = new Set(
    (db.prepare("SELECT name FROM pragma_table_info('event')").all() as Array<{
      name: string;
    }>).map((row) => row.name),
  );
  const eventIndexes = new Set(
    (db.prepare("SELECT name FROM pragma_index_list('event')").all() as Array<{
      name: string;
    }>).map((row) => row.name),
  );
  const sessionIndexes = new Set(
    (db.prepare("SELECT name FROM pragma_index_list('session')").all() as Array<{
      name: string;
    }>).map((row) => row.name),
  );
  const tombstoneColumns = new Set(
    (db.prepare("SELECT name FROM pragma_table_info('session_tombstone')").all() as Array<{
      name: string;
    }>).map((row) => row.name),
  );
  const legacyStatus = db
    .prepare("SELECT status FROM session WHERE status IN ('idle', 'blocked') LIMIT 1")
    .get() as { status: string } | undefined;
  const tables = tableNames(db);
  const integerPrimaryKeys = [
    'session',
    'turn',
    'usage',
    'native_context',
    'native_transfer',
    'native_transcript_cursor',
    'permission',
    'provider',
    'model_request',
    'project',
  ] as const;
  const idTypeIssues = integerPrimaryKeys.flatMap((table) => {
    if (!tables.has(table)) return [];
    const columns = db
      .prepare('SELECT name, type, pk FROM pragma_table_info(?)')
      .all(table) as Array<{ name: string; type: string; pk: number }>;
    const id = columns.find((column) => column.name === 'id');
    return id !== undefined && id.type === 'INTEGER' && id.pk === 1
      ? []
      : [`${table}.id must be INTEGER PRIMARY KEY`];
  });
  const issues: string[] = [
    ...idTypeIssues,
    ...OBSOLETE_TABLES.filter((table) => tables.has(table)).map(
      (table) => `obsolete table ${table}`,
    ),
    ...REQUIRED_SESSION_COLUMNS.filter((column) => !sessionColumns.has(column)).map(
      (column) => `missing session.${column}`,
    ),
    ...REMOVED_SESSION_COLUMNS.filter((column) => sessionColumns.has(column)).map(
      (column) => `removed session.${column}`,
    ),
    ...REQUIRED_EVENT_COLUMNS.filter((column) => !eventColumns.has(column)).map(
      (column) => `missing event.${column}`,
    ),
    ...REQUIRED_TABLES.filter((table) => !tables.has(table)).map((table) => `missing table ${table}`),
  ];
  if (!turnColumns.has('snapshot_json')) issues.push('missing turn.snapshot_json');
  if (!turnColumns.has('agent_id')) issues.push('missing turn.agent_id');
  if (!eventIndexes.has('event_line_uuid')) issues.push('missing event.event_line_uuid');
  if (!eventIndexes.has('event_daemon_type_session_seq')) {
    issues.push('missing event.event_daemon_type_session_seq');
  }
  if (!sessionIndexes.has('session_updated')) issues.push('missing session.session_updated');
  if (legacyStatus !== undefined) issues.push(`legacy session.status ${legacyStatus.status}`);
  if (!tableColumns(db, 'project').has('last_selected_at')) {
    issues.push('missing project.last_selected_at');
  }
  for (const column of ['session_id', 'deleted_at']) {
    if (!tombstoneColumns.has(column)) issues.push(`missing session_tombstone.${column}`);
  }
  for (const check of NATIVE_TABLE_CHECKS) {
    if (!tables.has(check.table)) continue;
    const columns = tableColumns(db, check.table);
    for (const column of check.columns) {
      if (!columns.has(column)) issues.push(`missing ${check.table}.${column}`);
    }
    for (const column of check.removed) {
      if (columns.has(column)) issues.push(`removed ${check.table}.${column}`);
    }
    if (primaryKeyColumns(columns).join(',') !== check.primaryKey.join(',')) {
      issues.push(`primary key ${check.table}(${check.primaryKey.join(', ')})`);
    }
  }
  if (issues.length === 0) return;
  db.close();
  throw new Error(
    `Daemon database schema is outdated (${issues.join('; ')}): ${filePath}. ` +
      'Delete the local Daemon database and restart Daemon to recreate it.',
  );
}

/** Return the persisted store epoch, creating it on first use. */
export function ensureStoreEpoch(db: DatabaseSync): string {
  const row = db
    .prepare('SELECT value_json FROM setting WHERE key = ?')
    .get(STORE_EPOCH_KEY) as { value_json: string } | undefined;
  if (row !== undefined) {
    try {
      const parsed: unknown = JSON.parse(row.value_json);
      if (typeof parsed === 'string' && parsed.length > 0) return parsed;
    } catch {
      // fall through and replace a corrupt value
    }
  }
  const epoch = randomUUID();
  db.prepare(
    `INSERT INTO setting (key, value_json) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
  ).run(STORE_EPOCH_KEY, JSON.stringify(epoch));
  return epoch;
}

export function openDatabaseAt(filePath: string): DaemonDatabase {
  if (filePath !== ':memory:') {
    mkdirSync(dirname(filePath), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  assertNoLegacySchema(db, filePath);
  runMigrations(db);
  assertCurrentSchema(db, filePath);
  ensureStoreEpoch(db);
  return db;
}

export function closeDatabase(db: DaemonDatabase): void {
  db.close();
}
