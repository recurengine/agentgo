import type { CustomProvider } from '@agentgo/llm/model';
import type { DaemonDatabase } from './database.js';

interface ProviderRow {
  id: string;
  provider_key: string;
  name: string;
  config_json: string;
  created_at: number;
  updated_at: number;
}

export class ProviderRepository {
  constructor(private readonly db: DaemonDatabase) {}

  list(): CustomProvider[] {
    const rows = this.db
      .prepare('SELECT * FROM provider ORDER BY created_at ASC')
      .all() as unknown as ProviderRow[];
    return rows.map((row) => JSON.parse(row.config_json) as CustomProvider);
  }

  get(providerId: string): CustomProvider | null {
    const row = this.db.prepare('SELECT * FROM provider WHERE provider_key = ?').get(providerId) as
      | ProviderRow
      | undefined;
    return row === undefined ? null : (JSON.parse(row.config_json) as CustomProvider);
  }

  upsert(provider: CustomProvider, now: number): void {
    this.db
      .prepare(
        `INSERT INTO provider (provider_key, name, config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(provider_key) DO UPDATE SET
           name = excluded.name,
           config_json = excluded.config_json,
           updated_at = excluded.updated_at`,
      )
      .run(provider.providerId, provider.name, JSON.stringify(provider), now, now);
  }

  delete(providerId: string): boolean {
    const result = this.db.prepare('DELETE FROM provider WHERE provider_key = ?').run(providerId);
    return Number(result.changes) > 0;
  }
}
