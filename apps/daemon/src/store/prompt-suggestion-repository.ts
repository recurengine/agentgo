import { idParam, rowEntityId } from './ids.js';
import type { DaemonDatabase } from './database.js';

export interface PromptSuggestionRecord {
  sessionId: string;
  turnId: string;
  suggestion: string;
  createdAt: number;
}

interface PromptSuggestionRow {
  session_id: number | bigint;
  created_at: number;
  turn_id: number | bigint;
  suggestion: string;
}

function toRecord(row: PromptSuggestionRow): PromptSuggestionRecord {
  return {
    sessionId: rowEntityId(row.session_id),
    turnId: rowEntityId(row.turn_id),
    suggestion: row.suggestion,
    createdAt: row.created_at,
  };
}

export class PromptSuggestionRepository {
  constructor(private readonly db: DaemonDatabase) {}

  get(sessionId: string): PromptSuggestionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM prompt_suggestion WHERE session_id = ?')
      .get(idParam(sessionId)) as PromptSuggestionRow | undefined;
    return row === undefined ? null : toRecord(row);
  }

  set(record: PromptSuggestionRecord): void {
    this.db
      .prepare(
        `INSERT INTO prompt_suggestion (session_id, created_at, turn_id, suggestion)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           created_at = excluded.created_at,
           turn_id = excluded.turn_id,
           suggestion = excluded.suggestion`,
      )
      .run(
        idParam(record.sessionId),
        record.createdAt,
        idParam(record.turnId),
        record.suggestion,
      );
  }

  delete(sessionId: string): void {
    this.db
      .prepare('DELETE FROM prompt_suggestion WHERE session_id = ?')
      .run(idParam(sessionId));
  }
}
