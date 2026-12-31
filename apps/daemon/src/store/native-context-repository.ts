import { idParam } from './ids.js';
import type { NativeContextKind, NativeContextState } from '@agentgo/provider';
import type { DaemonDatabase } from './database.js';

export interface NativeContextKey {
  sessionId: string;
  agentId: string;
  route: 'native' | 'gateway';
}

export interface NativeContextRecord extends NativeContextKey {
  kind: NativeContextKind | '';
  /** Native session the AgentGo session is currently attached to (resume target). */
  nativeSessionId?: string;
  /**
   * Native session this AgentGo session was imported from. It is provenance
   * only: the import never resumes it, but duplicate imports and the
   * `imported` flag keep matching after the first turn rebinds the ledger.
   */
  sourceNativeSessionId?: string;
  agentVersion: string;
  storageRoot: string;
  workspacePath: string;
  state: NativeContextState;
  coveredThroughSeq: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

interface NativeContextRow {
  session_id: string;
  agent_id: string;
  route: string;
  kind: string;
  native_session_id: string | null;
  source_native_session_id: string | null;
  agent_version: string;
  storage_root: string;
  workspace_path: string;
  state: string;
  covered_through_seq: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

function toRecord(row: NativeContextRow): NativeContextRecord {
  return {
    sessionId: String(row.session_id),
    agentId: row.agent_id,
    route: row.route as 'native' | 'gateway',
    kind: row.kind as NativeContextKind | '',
    ...(row.native_session_id === null ? {} : { nativeSessionId: row.native_session_id }),
    ...(row.source_native_session_id === null
      ? {}
      : { sourceNativeSessionId: row.source_native_session_id }),
    agentVersion: row.agent_version,
    storageRoot: row.storage_root,
    workspacePath: row.workspace_path,
    state: row.state as NativeContextState,
    coveredThroughSeq: row.covered_through_seq,
    ...(row.last_error === null ? {} : { lastError: row.last_error }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class NativeContextRepository {
  constructor(private readonly db: DaemonDatabase) {}

  get(key: NativeContextKey): NativeContextRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM native_context
         WHERE session_id = ? AND agent_id = ? AND route = ?`,
      )
      .get(key.sessionId, key.agentId, key.route) as
      | NativeContextRow
      | undefined;
    return row === undefined ? null : toRecord(row);
  }

  /**
   * Find the AgentGo session that represents a native session, either as the
   * current resume target or as an import source. The source match keeps
   * duplicate imports idempotent after the first turn rebinds the ledger to a
   * newly created native session.
   */
  findByNativeSessionId(
    agentId: string,
    route: 'native' | 'gateway',
    nativeSessionId: string,
  ): NativeContextRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM native_context
         WHERE agent_id = ? AND route = ?
           AND (native_session_id = ? OR source_native_session_id = ?)
         ORDER BY (native_session_id = ?) DESC
         LIMIT 1`,
      )
      .get(agentId, route, nativeSessionId, nativeSessionId, nativeSessionId) as
      | NativeContextRow
      | undefined;
    return row === undefined ? null : toRecord(row);
  }

  listForSession(sessionId: string): NativeContextRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM native_context WHERE session_id = ? ORDER BY updated_at ASC',
      )
      .all(sessionId) as unknown as NativeContextRow[];
    return rows.map(toRecord);
  }

  listForSessions(sessionIds: readonly string[]): NativeContextRecord[] {
    if (sessionIds.length === 0) return [];
    const placeholders = sessionIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT * FROM native_context
         WHERE session_id IN (${placeholders})
         ORDER BY updated_at ASC`,
      )
      .all(...sessionIds) as unknown as NativeContextRow[];
    return rows.map(toRecord);
  }

  upsert(record: NativeContextRecord): void {
    this.db
      .prepare(
        `INSERT INTO native_context
          (session_id, agent_id, route, kind, native_session_id,
           source_native_session_id,
           agent_version, storage_root, workspace_path, state,
           covered_through_seq, last_error,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, agent_id, route) DO UPDATE SET
           kind = excluded.kind,
           native_session_id = excluded.native_session_id,
           source_native_session_id = COALESCE(
             excluded.source_native_session_id,
             native_context.source_native_session_id
           ),
           agent_version = excluded.agent_version,
           storage_root = excluded.storage_root,
           workspace_path = excluded.workspace_path,
           state = excluded.state,
           covered_through_seq = excluded.covered_through_seq,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      )
      .run(
        idParam(record.sessionId),
        record.agentId,
        record.route,
        record.kind,
        record.nativeSessionId ?? null,
        record.sourceNativeSessionId ?? null,
        record.agentVersion,
        record.storageRoot,
        record.workspacePath,
        record.state,
        record.coveredThroughSeq,
        record.lastError ?? null,
        record.createdAt,
        record.updatedAt,
      );
  }

  markCovered(
    key: NativeContextKey,
    coveredThroughSeq: number,
    state: NativeContextState,
    updatedAt: number,
  ): void {
    this.db
      .prepare(
        `UPDATE native_context
         SET covered_through_seq = ?, state = ?, updated_at = ?, last_error = NULL
         WHERE session_id = ? AND agent_id = ? AND route = ?`,
      )
      .run(
        coveredThroughSeq,
        state,
        updatedAt,
        key.sessionId,
        key.agentId,
        key.route,
      );
  }

  markState(
    key: NativeContextKey,
    state: NativeContextState,
    updatedAt: number,
    error?: string,
  ): void {
    this.db
      .prepare(
        `UPDATE native_context
         SET state = ?, updated_at = ?, last_error = COALESCE(?, last_error)
         WHERE session_id = ? AND agent_id = ? AND route = ?`,
      )
      .run(state, updatedAt, error ?? null, key.sessionId, key.agentId, key.route);
  }

  delete(key: NativeContextKey): void {
    this.db
      .prepare(
        'DELETE FROM native_context WHERE session_id = ? AND agent_id = ? AND route = ?',
      )
      .run(key.sessionId, key.agentId, key.route);
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare('DELETE FROM native_context WHERE session_id = ?').run(sessionId);
  }
}
