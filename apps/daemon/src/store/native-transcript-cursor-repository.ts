import { idParam } from './ids.js';
import type { DaemonDatabase } from './database.js';

export interface NativeTranscriptCursorKey {
  sessionId: string;
  agentId: string;
  route: 'native' | 'gateway';
  path: string;
}

export interface NativeTranscriptCursorRecord extends NativeTranscriptCursorKey {
  offset: number;
  size: number;
  updatedAt: number;
}

interface NativeTranscriptCursorRow {
  session_id: string;
  agent_id: string;
  route: string;
  path: string;
  offset: number;
  size: number;
  updated_at: number;
}

function toRecord(row: NativeTranscriptCursorRow): NativeTranscriptCursorRecord {
  return {
    sessionId: String(row.session_id),
    agentId: row.agent_id,
    route: row.route as 'native' | 'gateway',
    path: row.path,
    offset: row.offset,
    size: row.size,
    updatedAt: row.updated_at,
  };
}

export class NativeTranscriptCursorRepository {
  constructor(private readonly db: DaemonDatabase) {}

  get(key: NativeTranscriptCursorKey): NativeTranscriptCursorRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM native_transcript_cursor
         WHERE session_id = ? AND agent_id = ? AND route = ? AND path = ?`,
      )
      .get(key.sessionId, key.agentId, key.route, key.path) as
      | NativeTranscriptCursorRow
      | undefined;
    return row === undefined ? null : toRecord(row);
  }

  upsert(record: NativeTranscriptCursorRecord): void {
    this.db
      .prepare(
        `INSERT INTO native_transcript_cursor
          (session_id, agent_id, route, path, offset, size, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, agent_id, route, path) DO UPDATE SET
           offset = excluded.offset,
           size = excluded.size,
           updated_at = excluded.updated_at`,
      )
      .run(
        idParam(record.sessionId),
        record.agentId,
        record.route,
        record.path,
        record.offset,
        record.size,
        record.updatedAt,
      );
  }

  deleteForSession(sessionId: string): void {
    this.db.prepare('DELETE FROM native_transcript_cursor WHERE session_id = ?').run(sessionId);
  }
}
