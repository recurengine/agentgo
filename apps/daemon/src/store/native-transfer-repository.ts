import { idParam } from './ids.js';
import type { DaemonDatabase } from './database.js';

export type NativeTransferMode = 'full' | 'delta' | 'fallback';
export type NativeTransferStatus =
  | 'pending'
  | 'transferring'
  | 'injected'
  | 'committed'
  | 'failed';

export interface NativeTransferRecord {
  id: string;
  sessionId: string;
  agentId: string;
  route: 'native' | 'gateway';
  sourceAgentId: string;
  mode: NativeTransferMode;
  strategy: string;
  fromSeq: number;
  toSeq: number;
  status: NativeTransferStatus;
  marker: string;
  seedUuids: string[];
  error?: unknown;
  createdAt: number;
  completedAt: number | null;
}

interface NativeTransferRow {
  id: string;
  session_id: string;
  agent_id: string;
  route: string;
  source_agent_id: string;
  mode: string;
  strategy: string;
  from_seq: number;
  to_seq: number;
  status: string;
  marker: string;
  seed_uuids_json: string;
  error_json: string | null;
  created_at: number;
  completed_at: number | null;
}

function toRecord(row: NativeTransferRow): NativeTransferRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    agentId: row.agent_id,
    route: row.route as 'native' | 'gateway',
    sourceAgentId: row.source_agent_id,
    mode: row.mode as NativeTransferMode,
    strategy: row.strategy,
    fromSeq: row.from_seq,
    toSeq: row.to_seq,
    status: row.status as NativeTransferStatus,
    marker: row.marker,
    seedUuids: JSON.parse(row.seed_uuids_json) as string[],
    ...(row.error_json === null ? {} : { error: JSON.parse(row.error_json) as unknown }),
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

export class NativeTransferRepository {
  constructor(private readonly db: DaemonDatabase) {}


  create(record: Omit<NativeTransferRecord, 'id'>): string {
    this.db
      .prepare(
        `INSERT INTO native_transfer
          (session_id, agent_id, route, source_agent_id,
           mode, strategy, from_seq, to_seq, status, marker, seed_uuids_json,
           error_json, created_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        idParam(record.sessionId),
        record.agentId,
        record.route,
        record.sourceAgentId,
        record.mode,
        record.strategy,
        record.fromSeq,
        record.toSeq,
        record.status,
        record.marker,
        JSON.stringify(record.seedUuids),
        record.error === undefined ? null : JSON.stringify(record.error),
        record.createdAt,
        record.completedAt,
      );
    return String(this.db.prepare('SELECT last_insert_rowid() AS id').get()?.id);
  }

  updateMarker(id: string, marker: string): void {
    this.db.prepare('UPDATE native_transfer SET marker = ? WHERE id = ?').run(marker, idParam(id));
  }

  get(id: string): NativeTransferRecord | null {
    const row = this.db.prepare('SELECT * FROM native_transfer WHERE id = ?').get(id) as
      | NativeTransferRow
      | undefined;
    return row === undefined ? null : toRecord(row);
  }

  markStatus(
    id: string,
    status: NativeTransferStatus,
    input: { error?: unknown; completedAt?: number; seedUuids?: string[]; strategy?: string } = {},
  ): void {
    this.db
      .prepare(
        `UPDATE native_transfer
         SET status = ?,
             error_json = COALESCE(?, error_json),
             completed_at = COALESCE(?, completed_at),
             seed_uuids_json = COALESCE(?, seed_uuids_json),
             strategy = COALESCE(?, strategy)
         WHERE id = ?`,
      )
      .run(
        status,
        input.error === undefined ? null : JSON.stringify(input.error),
        input.completedAt ?? null,
        input.seedUuids === undefined ? null : JSON.stringify(input.seedUuids),
        input.strategy ?? null,
        id,
      );
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM native_transfer WHERE id = ?').run(idParam(id));
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare('DELETE FROM native_transfer WHERE session_id = ?').run(sessionId);
  }
}
