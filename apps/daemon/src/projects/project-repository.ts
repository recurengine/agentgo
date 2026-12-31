import { FILE_INBOX_PROJECT_NAME } from '@agentgo/core/projects';
import type { DaemonDatabase } from '../store/index.js';

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  updatedAt: number;
  lastSelectedAt?: number;
}

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  created_at: number;
  updated_at: number;
  last_selected_at: number | null;
}

function toRecord(row: ProjectRow): ProjectRecord {
  return {
    id: String(row.id),
    name: row.name,
    path: row.path,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_selected_at === null
      ? {}
      : { lastSelectedAt: row.last_selected_at }),
  };
}

export class ProjectRepository {
  constructor(private readonly db: DaemonDatabase) {}

  /** Reuse the exact inbox root, including an earlier manual registration. */
  ensureFileInbox(path: string, now: number): string {
    const existing = this.getByPath(path);
    if (existing?.name === FILE_INBOX_PROJECT_NAME) return existing.id;
    const row = this.db.prepare(
      `INSERT INTO project (name, path, created_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at
       RETURNING id`,
    ).get(FILE_INBOX_PROJECT_NAME, path, now, now) as { id: number };
    return String(row.id);
  }

  create(record: Omit<ProjectRecord, 'id'>): string {
    this.db
      .prepare(
        `INSERT INTO project (name, path, created_at, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(record.name, record.path, record.createdAt, record.updatedAt);
    return String(this.db.prepare('SELECT last_insert_rowid() AS id').get()?.id);
  }

  get(id: string): ProjectRecord | null {
    const row = this.db.prepare('SELECT * FROM project WHERE id = ?').get(id) as
      | ProjectRow
      | undefined;
    return row === undefined ? null : toRecord(row);
  }

  getByPath(path: string): ProjectRecord | null {
    const row = this.db.prepare('SELECT * FROM project WHERE path = ?').get(path) as
      | ProjectRow
      | undefined;
    return row === undefined ? null : toRecord(row);
  }

  list(): ProjectRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM project ORDER BY created_at ASC')
      .all() as unknown as ProjectRow[];
    return rows.map(toRecord);
  }

  recordSelection(id: string, now: number): number | null {
    const result = this.db
      .prepare(
        `UPDATE project
         SET last_selected_at = MAX(
           ?,
           COALESCE((SELECT MAX(last_selected_at) FROM project), 0) + 1
         )
         WHERE id = ?`,
      )
      .run(now, id);
    if (Number(result.changes) === 0) return null;
    const row = this.db
      .prepare('SELECT last_selected_at FROM project WHERE id = ?')
      .get(id) as { last_selected_at: number } | undefined;
    return row?.last_selected_at ?? null;
  }

  delete(id: string): boolean {
    const result = this.db.prepare('DELETE FROM project WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }
}
