import { idParam } from './ids.js';
import type { SessionState, SessionStatus } from '@agentgo/core/session';
import type { EffortLevel, ModelRef } from '@agentgo/llm/model';
import type { DaemonDatabase } from './database.js';

export interface SessionRecord extends SessionState {
  title: string;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt: number;
  endedAt: number | null;
  desiredModel?: ModelRef;
  desiredEffort?: EffortLevel;
  desiredMode?: string;
  desiredSource?: 'user' | 'default' | 'migration' | 'agent_observed' | 'plan_approval';
  desiredAt?: number;
  credentialRef?: string | null;
  projectId?: string;
  projectPath?: string;
  gitBaseBranch?: string;
  gitBaseOid?: string;
}

interface SessionRow {
  id: string;
  agent_id: string;
  status: string;
  title: string;
  created_at: number;
  updated_at: number;
  last_user_message_at: number;
  ended_at: number | null;
  desired_model_provider: string | null;
  desired_model_id: string | null;
  desired_effort: string | null;
  desired_mode: string | null;
  desired_source: string | null;
  desired_at: number | null;
  credential_ref: string | null;
  project_id: string | null;
  project_path: string | null;
  git_base_branch: string | null;
  git_base_oid: string | null;
}

function toRecord(row: SessionRow): SessionRecord {
  return {
    id: String(row.id),
    agentId: row.agent_id,
    status: row.status as SessionStatus,
    title: row.title,
    activeTurnId: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUserMessageAt: row.last_user_message_at,
    endedAt: row.ended_at,
    ...(row.desired_model_provider !== null && row.desired_model_id !== null
      ? { desiredModel: { providerId: row.desired_model_provider, modelId: row.desired_model_id } }
      : {}),
    ...(row.desired_effort !== null ? { desiredEffort: row.desired_effort as EffortLevel } : {}),
    ...(row.desired_mode !== null ? { desiredMode: row.desired_mode } : {}),
    ...(row.desired_source !== null
      ? {
          desiredSource: row.desired_source as
            | 'user'
            | 'default'
            | 'migration'
            | 'agent_observed'
            | 'plan_approval',
        }
      : {}),
    ...(row.desired_at !== null ? { desiredAt: row.desired_at } : {}),
    credentialRef: row.credential_ref,
    ...(row.project_id === null ? {} : { projectId: String(row.project_id) }),
    ...(row.project_path === null ? {} : { projectPath: row.project_path }),
    ...(row.git_base_branch === null ? {} : { gitBaseBranch: row.git_base_branch }),
    ...(row.git_base_oid === null ? {} : { gitBaseOid: row.git_base_oid }),
  };
}

export class SessionRepository {
  constructor(private readonly db: DaemonDatabase) {}


  create(record: Omit<SessionRecord, 'id'>): string {
    this.db
      .prepare(
        `INSERT INTO session
          (agent_id, status, title, created_at, updated_at, last_user_message_at, ended_at,
           desired_model_provider, desired_model_id, desired_effort, desired_mode, desired_source, desired_at, credential_ref,
           project_id, project_path, git_base_branch, git_base_oid)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.agentId,
        record.status,
        record.title,
        record.createdAt,
        record.updatedAt,
        record.lastUserMessageAt,
        record.endedAt,
        record.desiredModel?.providerId ?? null,
        record.desiredModel?.modelId ?? null,
        record.desiredEffort ?? null,
        record.desiredMode ?? null,
        record.desiredSource ?? null,
        record.desiredAt ?? null,
        record.credentialRef ?? null,
        record.projectId === undefined ? null : idParam(record.projectId),
        record.projectPath ?? null,
        record.gitBaseBranch ?? null,
        record.gitBaseOid ?? null,
      );
    return String(this.db.prepare('SELECT last_insert_rowid() AS id').get()?.id);
  }

  get(id: string): SessionRecord | null {
    const row = this.db.prepare('SELECT * FROM session WHERE id = ?').get(id) as
      | SessionRow
      | undefined;
    return row === undefined ? null : toRecord(row);
  }

  save(record: SessionRecord): void {
    this.db
      .prepare(
        `UPDATE session
         SET agent_id = ?, status = ?, title = ?, updated_at = ?, last_user_message_at = ?, ended_at = ?,
             desired_model_provider = ?, desired_model_id = ?, desired_effort = ?,
             desired_mode = ?, desired_source = ?, desired_at = ?, credential_ref = ?,
             project_id = ?, project_path = ?, git_base_branch = ?, git_base_oid = ?
         WHERE id = ?`,
      )
      .run(
        record.agentId,
        record.status,
        record.title,
        record.updatedAt,
        record.lastUserMessageAt,
        record.endedAt,
        record.desiredModel?.providerId ?? null,
        record.desiredModel?.modelId ?? null,
        record.desiredEffort ?? null,
        record.desiredMode ?? null,
        record.desiredSource ?? null,
        record.desiredAt ?? null,
        record.credentialRef ?? null,
        record.projectId === undefined ? null : idParam(record.projectId),
        record.projectPath ?? null,
        record.gitBaseBranch ?? null,
        record.gitBaseOid ?? null,
        idParam(record.id),
      );
  }

  updateStatus(id: string, status: SessionStatus, updatedAt: number): void {
    this.db
      .prepare('UPDATE session SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, updatedAt, idParam(id));
  }

  list(): SessionRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM session ORDER BY last_user_message_at DESC, created_at DESC, id ASC',
      )
      .all() as unknown as SessionRow[];
    return rows.map(toRecord);
  }

  /** 按 (updated_at, id) 降序取一页；游标为排他的上一页末尾。 */
  listPage(
    limit: number,
    beforeUpdatedAt?: number,
    beforeSessionId?: string,
  ): SessionRecord[] {
    const rows =
      beforeUpdatedAt === undefined || beforeSessionId === undefined
        ? (this.db
            .prepare(
              'SELECT * FROM session ORDER BY updated_at DESC, id DESC LIMIT ?',
            )
            .all(limit) as unknown as SessionRow[])
        : (this.db
            .prepare(
              `SELECT * FROM session
               WHERE updated_at < ? OR (updated_at = ? AND id < ?)
               ORDER BY updated_at DESC, id DESC LIMIT ?`,
            )
            .all(beforeUpdatedAt, beforeUpdatedAt, idParam(beforeSessionId), limit) as unknown as SessionRow[]);
    return rows.map(toRecord);
  }

  /** Sessions whose catalog change time is after the composite cursor. */
  listChangedAfter(
    afterUpdatedAt = 0,
    afterSessionId = '',
    limit = 200,
  ): SessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM session
         WHERE updated_at > ? OR (updated_at = ? AND id > ?)
         ORDER BY updated_at ASC, id ASC
         LIMIT ?`,
      )
      .all(afterUpdatedAt, afterUpdatedAt, afterSessionId, limit) as unknown as SessionRow[];
    return rows.map(toRecord);
  }

  /** Persist deletion tombstones for sessions that were removed. */
  recordTombstones(sessionIds: readonly string[], deletedAt: number): void {
    const statement = this.db.prepare(
      `INSERT INTO session_tombstone (session_id, deleted_at) VALUES (?, ?)
       ON CONFLICT(session_id) DO UPDATE SET deleted_at = excluded.deleted_at`,
    );
    for (const sessionId of sessionIds) statement.run(idParam(sessionId), deletedAt);
  }

  /** Deletion tombstones in the same composite cursor space as sessions. */
  listTombstonesAfter(
    afterDeletedAt = 0,
    afterSessionId = '',
    limit = 200,
  ): Array<{ sessionId: string; deletedAt: number }> {
    const rows = this.db
      .prepare(
        `SELECT session_id, deleted_at FROM session_tombstone
         WHERE deleted_at > ? OR (deleted_at = ? AND session_id > ?)
         ORDER BY deleted_at ASC, session_id ASC
         LIMIT ?`,
      )
      .all(afterDeletedAt, afterDeletedAt, afterSessionId, limit) as Array<{
      session_id: string;
      deleted_at: number;
    }>;
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      deletedAt: row.deleted_at,
    }));
  }

  maxUpdatedAt(): number {
    const row = this.db
      .prepare('SELECT MAX(updated_at) AS value FROM session')
      .get() as { value: number | null } | undefined;
    return row?.value ?? 0;
  }

  maxTombstoneAt(): number {
    const row = this.db
      .prepare('SELECT MAX(deleted_at) AS value FROM session_tombstone')
      .get() as { value: number | null } | undefined;
    return row?.value ?? 0;
  }

  /** 指定工作区的全部会话，用于计算工作区共用的 Git 基线。 */
  listByWorkspacePaths(paths: readonly string[]): SessionRecord[] {
    if (paths.length === 0) return [];
    const placeholders = paths.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT * FROM session WHERE project_path IN (${placeholders}) ORDER BY created_at ASC, id ASC`,
      )
      .all(...paths) as unknown as SessionRow[];
    return rows.map(toRecord);
  }

  listByProject(projectId: string): SessionRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM session WHERE project_id = ? ORDER BY last_user_message_at DESC, created_at DESC, id ASC',
      )
      .all(projectId) as unknown as SessionRow[];
    return rows.map(toRecord);
  }

  /**
   * Sessions that are safe to purge in a retention pass: not running/pending
   * and without user activity since `cutoff`.
   */
  listRetentionCandidatesBefore(cutoff: number): SessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM session
         WHERE status NOT IN ('running', 'pending') AND last_user_message_at < ?
         ORDER BY last_user_message_at ASC, id ASC`,
      )
      .all(cutoff) as unknown as SessionRow[];
    return rows.map(toRecord);
  }

  /** 当前处于运行中或待确认状态的会话数量。 */
  countActiveByStatus(): { running: number; pending: number } {
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) AS count FROM session
         WHERE status IN ('running', 'pending')
         GROUP BY status`,
      )
      .all() as unknown as Array<{ status: string; count: number }>;
    const counts = { running: 0, pending: 0 };
    for (const row of rows) {
      if (row.status === 'running') counts.running = row.count;
      else if (row.status === 'pending') counts.pending = row.count;
    }
    return counts;
  }

  countByProject(projectId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM session WHERE project_id = ?')
      .get(projectId) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  countsByProject(): Map<string, number> {
    const rows = this.db
      .prepare(
        'SELECT project_id, COUNT(*) AS count FROM session WHERE project_id IS NOT NULL GROUP BY project_id',
      )
      .all() as unknown as Array<{ project_id: string | number; count: number }>;
    return new Map(rows.map((row) => [String(row.project_id), row.count]));
  }

  clearProject(projectId: string, updatedAt: number): number {
    const result = this.db
      .prepare(
        'UPDATE session SET project_id = NULL, git_base_branch = NULL, git_base_oid = NULL, updated_at = ? WHERE project_id = ?',
      )
      .run(updatedAt, idParam(projectId));
    return Number(result.changes);
  }

  delete(id: string): boolean {
    const result = this.db.prepare('DELETE FROM session WHERE id = ?').run(idParam(id));
    return Number(result.changes) > 0;
  }
}
