import type { DaemonDatabase } from './database.js';

interface SettingsRow {
  key: string;
  value_json: string;
}

export class SettingsRepository {
  constructor(private readonly db: DaemonDatabase) {}

  get<T>(key: string): T | null {
    const row = this.db.prepare('SELECT * FROM setting WHERE key = ?').get(key) as
      | SettingsRow
      | undefined;
    return row === undefined ? null : (JSON.parse(row.value_json) as T);
  }

  set(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO setting (key, value_json) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(key, JSON.stringify(value));
  }

  delete(key: string): void {
    this.db.prepare('DELETE FROM setting WHERE key = ?').run(key);
  }
}
