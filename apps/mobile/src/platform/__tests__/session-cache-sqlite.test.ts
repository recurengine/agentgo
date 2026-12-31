import type { SQLiteDatabase } from 'expo-sqlite';
import { sessionCacheProfileKey } from '../session-cache';
import { SqliteSessionCacheStore } from '../session-cache-sqlite';

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(),
}));

const profile = sessionCacheProfileKey('http://server', 'computer-1');

function asDatabase(fake: FakeDatabase): SQLiteDatabase {
  return fake as unknown as SQLiteDatabase;
}

function writeTable(sql: string): string {
  const match = /(?:INSERT INTO|DELETE FROM|UPDATE)\s+(\w+)/i.exec(sql);
  return match?.[1] ?? 'unknown';
}

/**
 * Minimal single-connection SQLite stand-in. `hold()` blocks the first write
 * until `release()` so a test can observe whether other writes leapfrog an
 * open transaction.
 */
class FakeDatabase {
  readonly operations: string[] = [];
  busyFailures = 0;
  failWith: string | null = null;
  holdFirstWrite = false;
  private gate: Promise<void> = Promise.resolve();
  private releaseGate: (() => void) | null = null;

  hold(): void {
    this.holdFirstWrite = true;
    this.gate = new Promise((resolve) => {
      this.releaseGate = resolve;
    });
  }

  release(): void {
    this.holdFirstWrite = false;
    this.releaseGate?.();
    this.releaseGate = null;
  }

  async execAsync(_sql: string): Promise<void> {}

  async runAsync(sql: string): Promise<{ changes: number }> {
    if (this.busyFailures > 0) {
      this.busyFailures -= 1;
      throw new Error('database is locked');
    }
    if (this.failWith !== null) throw new Error(this.failWith);
    this.operations.push(`run:${writeTable(sql)}`);
    if (this.holdFirstWrite) {
      this.holdFirstWrite = false;
      await this.gate;
    }
    return { changes: 1 };
  }

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    this.operations.push('BEGIN');
    try {
      await task();
      this.operations.push('COMMIT');
    } catch (error) {
      this.operations.push('ROLLBACK');
      throw error;
    }
  }

  async getAllAsync(): Promise<unknown[]> {
    return [];
  }

  async getFirstAsync(): Promise<null> {
    return null;
  }

  async closeAsync(): Promise<void> {
    this.operations.push('close');
  }
}

describe('SqliteSessionCacheStore', () => {
  it('写入串行执行，事务进行中不会插入其他写', async () => {
    const db = new FakeDatabase();
    const store = new SqliteSessionCacheStore(asDatabase(db));
    db.hold();

    const transaction = store.applySessionChanges(
      profile,
      [{ sessionId: 'a', updatedAt: 1, dataJson: '{}' }],
      [],
      { storeEpoch: 'epoch-1' },
    );
    const document = store.saveDocument(profile, 'catalog.projects.v1', '{}');

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(db.operations).toContain('run:cache_session');
    expect(db.operations).not.toContain('run:cache_document');

    db.release();
    await Promise.all([transaction, document]);

    const commit = db.operations.indexOf('COMMIT');
    const savedDocument = db.operations.indexOf('run:cache_document');
    expect(commit).toBeGreaterThan(-1);
    expect(savedDocument).toBeGreaterThan(commit);
  });

  it('database is locked 时重试一次后成功', async () => {
    const db = new FakeDatabase();
    db.busyFailures = 1;
    const store = new SqliteSessionCacheStore(asDatabase(db));

    await store.saveStoreEpoch(profile, 'epoch-1');

    expect(db.busyFailures).toBe(0);
    expect(db.operations).toContain('run:cache_sync_meta');
  });

  it('其他写入错误不重试', async () => {
    const db = new FakeDatabase();
    db.failWith = 'disk full';
    const store = new SqliteSessionCacheStore(asDatabase(db));

    await expect(store.saveStoreEpoch(profile, 'epoch-1')).rejects.toThrow('disk full');
    expect(db.operations).toEqual([]);
  });
});
