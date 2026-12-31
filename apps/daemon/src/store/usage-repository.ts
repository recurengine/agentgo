import type { DaemonDatabase } from './database.js';
import { idParam } from './ids.js';

/** One observable model response attributed to a turn. */
export interface UsageRecord {
  id: string;
  sessionId: string;
  turnId: string;
  agentId: string;
  providerId: string;
  modelId: string;
  createdAt: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  requestCount: number;
}

interface UsageRow {
  id: string;
  session_id: string;
  turn_id: string;
  agent_id: string;
  provider_id: string;
  model_id: string;
  created_at: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  request_count: number;
}

function toRecord(row: UsageRow): UsageRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    turnId: String(row.turn_id),
    agentId: row.agent_id,
    providerId: row.provider_id,
    modelId: row.model_id,
    createdAt: row.created_at,
    inputTokens: row.input_tokens,
    cachedInputTokens: row.cached_input_tokens,
    outputTokens: row.output_tokens,
    requestCount: row.request_count,
  };
}

export class UsageRepository {
  constructor(private readonly db: DaemonDatabase) {}


  insert(record: Omit<UsageRecord, 'id'>): void {
    this.db
      .prepare(
        `INSERT INTO usage
          (session_id, turn_id, agent_id, provider_id, model_id, created_at,
           input_tokens, cached_input_tokens, output_tokens, request_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        idParam(record.sessionId),
        idParam(record.turnId),
        record.agentId,
        record.providerId,
        record.modelId,
        record.createdAt,
        record.inputTokens,
        record.cachedInputTokens,
        record.outputTokens,
        record.requestCount,
      );
  }

  listBetween(from: number, to: number): UsageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM usage
         WHERE created_at >= ? AND created_at < ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(from, to) as unknown as UsageRow[];
    return rows.map(toRecord);
  }

  listByTurn(turnId: string): UsageRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM usage WHERE turn_id = ? ORDER BY created_at ASC, id ASC')
      .all(turnId) as unknown as UsageRow[];
    return rows.map(toRecord);
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare('DELETE FROM usage WHERE session_id = ?').run(sessionId);
  }

  /** Delete usage rows created before `cutoff`; returns the deleted row count. */
  deleteBefore(cutoff: number): number {
    const result = this.db
      .prepare('DELETE FROM usage WHERE created_at < ?')
      .run(cutoff);
    return Number(result.changes);
  }
}
