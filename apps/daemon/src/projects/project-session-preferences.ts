import type {
  SessionPreferenceField,
  SessionPreferenceValues,
} from '@agentgo/core/session-preferences';
import type { EffortLevel, ModelRef } from '@agentgo/llm/model';
import type { DaemonDatabase } from '../store/index.js';

type PreferenceScope = 'default' | 'last';

interface PreferenceRow {
  scope: PreferenceScope;
  field: SessionPreferenceField;
  value_json: string;
}

/** 项目维度的会话默认值与上次选择，按字段独立保存。 */
export class ProjectSessionPreferenceRepository {
  constructor(private readonly db: DaemonDatabase) {}

  read(projectId: string): { defaults: SessionPreferenceValues; lastUsed: SessionPreferenceValues } {
    const rows = this.db
      .prepare(
        `SELECT scope, field, value_json
         FROM project_session_preference
         WHERE project_id = ?`,
      )
      .all(projectId) as unknown as PreferenceRow[];
    const defaults: SessionPreferenceValues = {};
    const lastUsed: SessionPreferenceValues = {};
    for (const row of rows) {
      const target = row.scope === 'default' ? defaults : lastUsed;
      const value: unknown = JSON.parse(row.value_json);
      switch (row.field) {
        case 'agent':
          if (typeof value === 'string' && value.length > 0) target.agentId = value;
          break;
        case 'mode':
          if (typeof value === 'string' && value.length > 0) target.mode = value;
          break;
        case 'provider':
          if (typeof value === 'string' && value.length > 0) target.providerId = value;
          break;
        case 'model':
          if (
            typeof value === 'object' &&
            value !== null &&
            typeof (value as ModelRef).providerId === 'string' &&
            typeof (value as ModelRef).modelId === 'string'
          ) {
            target.model = value as ModelRef;
          }
          break;
        case 'effort':
          if (typeof value === 'string' && value.length > 0) {
            target.effort = value as EffortLevel;
          }
          break;
        case 'syncWorktree':
          if (typeof value === 'boolean') target.syncWorktree = value;
          break;
      }
    }
    return { defaults, lastUsed };
  }

  set(
    projectId: string,
    scope: PreferenceScope,
    field: SessionPreferenceField,
    value: string | ModelRef | boolean | undefined,
  ): void {
    if (
      value === undefined ||
      (typeof value === 'string' && value.length === 0)
    ) {
      this.db
        .prepare(
          `DELETE FROM project_session_preference
           WHERE project_id = ? AND scope = ? AND field = ?`,
        )
        .run(projectId, scope, field);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO project_session_preference (project_id, scope, field, value_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, scope, field)
         DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(projectId, scope, field, JSON.stringify(value), Date.now());
  }

  deleteProject(projectId: string): void {
    this.db.prepare('DELETE FROM project_session_preference WHERE project_id = ?').run(projectId);
  }
}
