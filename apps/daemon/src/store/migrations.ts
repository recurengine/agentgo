import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';

declare const __AGENTGO_SCHEMA_DIR__: string;

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const migrationName = /^(\d{4})_([a-z0-9_]+)\.sql$/;

// 发布包在构建时注入相对打包入口的 schema 目录；源码和测试位于 src/store，回到 daemon 根目录读取。
function schemaDirectory(): string {
  if (typeof __AGENTGO_SCHEMA_DIR__ === 'string') {
    return fileURLToPath(new URL(__AGENTGO_SCHEMA_DIR__, import.meta.url));
  }
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'schema');
}

// 按编号读取并校验全部迁移；新增 SQL 文件不需要修改代码或清单。
export function readMigrations(directory: string): Migration[] {
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.'))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const migrations: Migration[] = [];
  for (const entry of entries) {
    const match = migrationName.exec(entry.name);
    if (!entry.isFile() || !match) {
      throw new Error(
        `schema directory ${directory}: invalid migration file ${JSON.stringify(entry.name)}; want NNNN_description.sql`,
      );
    }
    const version = Number(match[1]);
    const want = migrations.length + 1;
    if (want === 1 && entry.name !== '0001_init.sql') {
      throw new Error(`schema directory ${directory}: first migration must be 0001_init.sql, got ${entry.name}`);
    }
    if (version !== want) {
      throw new Error(
        `schema directory ${directory}: migration ${entry.name} has version ${version}, want ${want} (versions must be consecutive)`,
      );
    }
    const sql = readFileSync(join(directory, entry.name), 'utf8');
    if (sql.trim() === '') {
      throw new Error(`schema directory ${directory}: migration ${entry.name} is empty`);
    }
    migrations.push({ version, name: entry.name, sql });
  }
  if (migrations.length === 0) {
    throw new Error(`schema directory ${directory}: no migrations`);
  }
  return migrations;
}

const migrations = readMigrations(schemaDirectory());

export function runMigrations(db: DatabaseSync): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS _migration (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)',
  );
  const applied = new Set(
    (db.prepare('SELECT version FROM _migration').all() as Array<{ version: number }>).map(
      (row) => row.version,
    ),
  );
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO _migration (version, applied_at) VALUES (?, ?)').run(
        migration.version,
        new Date().toISOString(),
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
