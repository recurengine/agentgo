import { idParam } from './ids.js';
import type { TurnStatus } from '@agentgo/core/session';
import type { TokenUsage } from '@agentgo/core/usage-stats';
import type { TurnSnapshot } from '@agentgo/llm/model';
import type { DaemonDatabase } from './database.js';

export interface TurnRecord {
  id: string;
  sessionId: string;
  agentId: string;
  clientTurnId: string;
  status: TurnStatus;
  createdAt: number;
  endedAt: number | null;
  error: { code?: string; message: string } | null;
  usage: TokenUsage | null;
  snapshot?: TurnSnapshot;
}

interface TurnRow {
  id: string;
  session_id: string;
  agent_id: string;
  client_turn_id: string;
  status: string;
  created_at: number;
  ended_at: number | null;
  error_json: string | null;
  usage_json: string | null;
  snapshot_json: string | null;
}

function toRecord(row: TurnRow): TurnRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    agentId: row.agent_id,
    clientTurnId: row.client_turn_id,
    status: row.status as TurnStatus,
    createdAt: row.created_at,
    endedAt: row.ended_at,
    error: row.error_json === null ? null : JSON.parse(row.error_json),
    usage: row.usage_json === null ? null : JSON.parse(row.usage_json),
    ...(row.snapshot_json === null
      ? {}
      : { snapshot: JSON.parse(row.snapshot_json) as TurnSnapshot }),
  };
}

export class TurnRepository {
  constructor(private readonly db: DaemonDatabase) {}


  create(record: Omit<TurnRecord, 'id'>): string {
    this.db
      .prepare(
        `INSERT INTO turn
          (session_id, agent_id, client_turn_id, status, created_at, ended_at, error_json, usage_json, snapshot_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        idParam(record.sessionId),
        record.agentId,
        record.clientTurnId,
        record.status,
        record.createdAt,
        record.endedAt,
        record.error === null ? null : JSON.stringify(record.error),
        record.usage === null ? null : JSON.stringify(record.usage),
        record.snapshot === undefined ? null : JSON.stringify(record.snapshot),
      );
    return String(this.db.prepare('SELECT last_insert_rowid() AS id').get()?.id);
  }

  updateSnapshot(id: string, snapshot: NonNullable<TurnRecord['snapshot']>): void {
    this.db
      .prepare('UPDATE turn SET snapshot_json = ? WHERE id = ?')
      .run(JSON.stringify(snapshot), idParam(id));
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM turn WHERE id = ?').run(idParam(id));
  }

  get(id: string): TurnRecord | null {
    const row = this.db.prepare('SELECT * FROM turn WHERE id = ?').get(id) as TurnRow | undefined;
    return row === undefined ? null : toRecord(row);
  }

  findByClientTurnId(sessionId: string, clientTurnId: string): TurnRecord | null {
    const row = this.db
      .prepare('SELECT * FROM turn WHERE session_id = ? AND client_turn_id = ?')
      .get(sessionId, clientTurnId) as TurnRow | undefined;
    return row === undefined ? null : toRecord(row);
  }

  updateStatus(
    id: string,
    status: TurnStatus,
    endedAt: number | null,
    error: { code?: string; message: string } | null = null,
    usage: TokenUsage | null = null,
  ): void {
    this.db
      .prepare(
        'UPDATE turn SET status = ?, ended_at = ?, error_json = ?, usage_json = ? WHERE id = ?',
      )
      .run(
        status,
        endedAt,
        error === null ? null : JSON.stringify(error),
        usage === null ? null : JSON.stringify(usage),
        idParam(id),
      );
  }

  listBySession(sessionId: string): TurnRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM turn WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as unknown as TurnRow[];
    return rows.map(toRecord);
  }

  listBetween(from: number, to: number): TurnRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM turn WHERE created_at >= ? AND created_at < ? ORDER BY created_at ASC, id ASC',
      )
      .all(from, to) as unknown as TurnRow[];
    return rows.map(toRecord);
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare('DELETE FROM turn WHERE session_id = ?').run(sessionId);
  }

  /** Delete finished turns created before `cutoff`; running turns are kept. */
  deleteEndedBefore(cutoff: number): number {
    const result = this.db
      .prepare("DELETE FROM turn WHERE created_at < ? AND status != 'running'")
      .run(cutoff);
    return Number(result.changes);
  }
}
