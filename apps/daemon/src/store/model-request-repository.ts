import { idParam } from './ids.js';
import type { DaemonDatabase } from './database.js';

interface ModelRequestRow {
  session_id: string;
  client_request_id: string;
  response_json: string;
  created_at: number;
}

export class ModelRequestRepository {
  constructor(private readonly db: DaemonDatabase) {}

  find(sessionId: string, clientRequestId: string): unknown | null {
    const row = this.db
      .prepare('SELECT * FROM model_request WHERE session_id = ? AND client_request_id = ?')
      .get(sessionId, clientRequestId) as ModelRequestRow | undefined;
    return row === undefined ? null : (JSON.parse(row.response_json) as unknown);
  }

  save(sessionId: string, clientRequestId: string, response: unknown, now: number): void {
    this.db
      .prepare(
        `INSERT INTO model_request (session_id, client_request_id, response_json, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id, client_request_id) DO NOTHING`,
      )
      .run(idParam(sessionId), clientRequestId, JSON.stringify(response), now);
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare('DELETE FROM model_request WHERE session_id = ?').run(sessionId);
  }
}
