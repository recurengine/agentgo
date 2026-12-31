import type { SQLiteDatabase } from 'expo-sqlite';
import {
  CACHE_SCHEMA_VERSION,
  initializeCacheSchema,
} from '../session-cache-schema';

function asDatabase(fake: SchemaDatabase): SQLiteDatabase {
  return fake as unknown as SQLiteDatabase;
}

class SchemaDatabase {
  version: number;
  tables = new Set<string>();
  operations: string[] = [];
  failOnCreate = false;

  constructor(version: number) {
    this.version = version;
  }

  async execAsync(sql: string): Promise<void> {
    for (const raw of sql.split(';')) {
      const statement = raw.trim();
      if (statement.length === 0) continue;
      if (/^PRAGMA (journal_mode|busy_timeout)/i.test(statement)) continue;
      const drop = /^DROP TABLE IF EXISTS (\w+)/i.exec(statement);
      if (drop !== null) {
        this.tables.delete(drop[1] ?? '');
        this.operations.push(`drop:${drop[1]}`);
        continue;
      }
      const create = /^CREATE TABLE IF NOT EXISTS (\w+)/i.exec(statement);
      if (create !== null) {
        if (this.failOnCreate) throw new Error('create failed');
        this.tables.add(create[1] ?? '');
        this.operations.push(`create:${create[1]}`);
        continue;
      }
      const version = /^PRAGMA user_version = (\d+)$/i.exec(statement);
      if (version !== null) {
        this.version = Number(version[1]);
        this.operations.push(`version:${this.version}`);
      }
    }
  }

  async getFirstAsync<T>(): Promise<T | null> {
    return { user_version: this.version } as T;
  }

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    this.operations.push('BEGIN');
    const snapshot = new Set(this.tables);
    try {
      await task();
      this.operations.push('COMMIT');
    } catch (error) {
      this.tables = snapshot;
      this.operations.push('ROLLBACK');
      throw error;
    }
  }
}

describe('initializeCacheSchema', () => {
  it('新库在事务内建表并写入当前版本', async () => {
    const db = new SchemaDatabase(0);

    await initializeCacheSchema(asDatabase(db));

    expect(db.version).toBe(CACHE_SCHEMA_VERSION);
    expect([...db.tables].sort()).toEqual([
      'cache_document',
      'cache_event',
      'cache_event_meta',
      'cache_session',
      'cache_sync_meta',
    ]);
    expect(db.operations[0]).toBe('BEGIN');
    expect(db.operations.at(-2)).toBe(`version:${CACHE_SCHEMA_VERSION}`);
    expect(db.operations.at(-1)).toBe('COMMIT');
  });

  it('旧版本清空并重建缓存', async () => {
    const db = new SchemaDatabase(CACHE_SCHEMA_VERSION - 1);
    db.tables.add('cache_session');

    await initializeCacheSchema(asDatabase(db));

    expect(db.operations).toContain('drop:cache_session');
    expect(db.operations).toContain('create:cache_session');
    expect(db.version).toBe(CACHE_SCHEMA_VERSION);
  });

  it('版本高于当前代码时同样重建', async () => {
    const db = new SchemaDatabase(CACHE_SCHEMA_VERSION + 1);
    db.tables.add('cache_session');

    await initializeCacheSchema(asDatabase(db));

    expect(db.operations).toContain('drop:cache_session');
    expect(db.operations).toContain('create:cache_session');
    expect(db.version).toBe(CACHE_SCHEMA_VERSION);
  });

  it('版本一致时只确保表存在，不清空缓存', async () => {
    const db = new SchemaDatabase(CACHE_SCHEMA_VERSION);
    db.tables.add('cache_session');

    await initializeCacheSchema(asDatabase(db));

    expect(db.operations).not.toContain('BEGIN');
    expect(db.operations.some((operation) => operation.startsWith('drop:'))).toBe(false);
    expect(db.version).toBe(CACHE_SCHEMA_VERSION);
  });

  it('重建失败时回滚并保留原表结构', async () => {
    const db = new SchemaDatabase(CACHE_SCHEMA_VERSION - 1);
    db.tables.add('cache_session');
    db.failOnCreate = true;

    await expect(initializeCacheSchema(asDatabase(db))).rejects.toThrow('create failed');

    expect(db.operations.at(-1)).toBe('ROLLBACK');
    expect(db.tables.has('cache_session')).toBe(true);
    expect(db.version).toBe(CACHE_SCHEMA_VERSION - 1);
  });
});
