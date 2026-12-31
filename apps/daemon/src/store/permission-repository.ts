import { idParam } from './ids.js';
import type { DaemonDatabase } from './database.js';

export type PermissionStatus = 'pending' | 'allowed' | 'denied';

export interface PermissionRecord {
  id: string;
  sessionId: string;
  turnId: string;
  status: PermissionStatus;
  request: { requestId: string; kind: string; detail: string };
  resolution: { allow: boolean } | null;
  createdAt: number;
  resolvedAt: number | null;
}

interface PermissionRow {
  id: string;
  session_id: string;
  turn_id: string;
  status: string;
  request_json: string;
  resolution_json: string | null;
  created_at: number;
  resolved_at: number | null;
}

function toRecord(row: PermissionRow): PermissionRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    turnId: String(row.turn_id),
    status: row.status as PermissionStatus,
    request: JSON.parse(row.request_json),
    resolution: row.resolution_json === null ? null : JSON.parse(row.resolution_json),
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

export class PermissionRepository {
  constructor(private readonly db: DaemonDatabase) {}


  create(record: Omit<PermissionRecord, 'id'>): string {
    this.db
      .prepare(
        `INSERT INTO permission (session_id, turn_id, status, request_json, resolution_json, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        idParam(record.sessionId),
        idParam(record.turnId),
        record.status,
        JSON.stringify(record.request),
        record.resolution === null ? null : JSON.stringify(record.resolution),
        record.createdAt,
        record.resolvedAt,
      );
    return String(this.db.prepare('SELECT last_insert_rowid() AS id').get()?.id);
  }

  get(id: string): PermissionRecord | null {
    const row = this.db.prepare('SELECT * FROM permission WHERE id = ?').get(id) as
      | PermissionRow
      | undefined;
    return row === undefined ? null : toRecord(row);
  }

  resolve(id: string, allow: boolean, resolvedAt: number): PermissionRecord | null {
    const record = this.get(id);
    if (record === null || record.status !== 'pending') return null;
    const status: PermissionStatus = allow ? 'allowed' : 'denied';
    this.db
      .prepare(
        'UPDATE permission SET status = ?, resolution_json = ?, resolved_at = ? WHERE id = ?',
      )
      .run(status, JSON.stringify({ allow }), resolvedAt, idParam(id));
    return { ...record, status, resolution: { allow }, resolvedAt };
  }

  listPending(sessionId: string): PermissionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM permission WHERE session_id = ? AND status = 'pending' ORDER BY created_at ASC`,
      )
      .all(sessionId) as unknown as PermissionRow[];
    return rows.map(toRecord);
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare('DELETE FROM permission WHERE session_id = ?').run(sessionId);
  }
}
