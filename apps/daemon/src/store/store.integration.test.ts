import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  closeDatabase,
  ensureStoreEpoch,
  openDatabaseAt,
  PermissionRepository,
  runMigrations,
  SessionRepository,
  TurnRepository,
  UsageRepository,
} from './index.js';

const dirs: string[] = [];

async function tempDb() {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-store-'));
  dirs.push(dir);
  const file = join(dir, 'state.db');
  const db = openDatabaseAt(file);
  return { dir, file, db };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('SQLite store', () => {
  it('迁移可重复执行且幂等', async () => {
    const { db } = await tempDb();
    runMigrations(db);
    runMigrations(db);
    const rows = db.prepare('SELECT version FROM _migration ORDER BY version').all();
    expect(rows).toEqual([{ version: 1 }]);
    const sessionColumns = db
      .prepare("SELECT name FROM pragma_table_info('session')")
      .all() as Array<{ name: string }>;
    const columnNames = sessionColumns.map((column) => column.name);
    expect(columnNames).toEqual(
      expect.arrayContaining([
        'title',
        'last_user_message_at',
        'desired_model_provider',
        'desired_effort',
        'desired_mode',
        'credential_ref',
        'project_id',
        'project_path',
        'git_base_branch',
        'git_base_oid',
      ]),
    );
    expect(columnNames).not.toContain('history_json');
    const eventColumns = (
      db.prepare("SELECT name FROM pragma_table_info('event')").all() as Array<{ name: string }>
    ).map((column) => column.name);
    expect(eventColumns).toEqual(
      expect.arrayContaining([
        'row_kind',
        'uuid',
        'parent_uuid',
        'timestamp',
        'native_session_id',
        'subpath',
        'is_sidechain',
        'provider',
      ]),
    );
    const eventIndexes = (
      db.prepare("SELECT name FROM pragma_index_list('event')").all() as Array<{ name: string }>
    ).map((index) => index.name);
    expect(eventIndexes).toEqual(expect.arrayContaining(['event_session_seq', 'event_line_uuid']));
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as Array<{ name: string }>;
    expect(tables.map((table) => table.name)).toEqual(
      expect.arrayContaining(['provider', 'model_request', 'project', 'session_tombstone']),
    );
    const sessionIndexes = (
      db.prepare("SELECT name FROM pragma_index_list('session')").all() as Array<{
        name: string;
      }>
    ).map((index) => index.name);
    expect(sessionIndexes).toEqual(expect.arrayContaining(['session_updated']));
    closeDatabase(db);
  });

  it('[plan-approval/event-sourced-state] 旧 plan_approval 表被拒绝', async () => {
    const { file, db } = await tempDb();
    db.exec('CREATE TABLE plan_approval (id TEXT PRIMARY KEY)');
    closeDatabase(db);
    expect(() => openDatabaseAt(file)).toThrow(/obsolete table plan_approval/);
  });

  it('[daemon/catalog-epoch-stable] store epoch 跨重启稳定、重建变化', async () => {
    const { dir, file, db } = await tempDb();
    const epoch = ensureStoreEpoch(db);
    closeDatabase(db);
    const reopened = openDatabaseAt(file);
    expect(ensureStoreEpoch(reopened)).toBe(epoch);
    closeDatabase(reopened);
    const fresh = openDatabaseAt(join(dir, 'fresh.db'));
    expect(ensureStoreEpoch(fresh)).not.toBe(epoch);
    closeDatabase(fresh);
  });

  it('[daemon/session-catalog-schema-rejected] 缺少会话目录 schema 被拒绝', async () => {
    const { file, db } = await tempDb();
    db.exec('DROP INDEX session_updated');
    db.exec('DROP TABLE session_tombstone');
    closeDatabase(db);
    expect(() => openDatabaseAt(file)).toThrow(/session_tombstone|session_updated/);
  });

  it('旧 schema 数据库拒绝启动并提示清理本地存储', async () => {
    const { dir } = await tempDb();

    const legacyFile = join(dir, 'legacy.db');
    const legacy = new DatabaseSync(legacyFile);
    legacy.exec(
      'CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)',
    );
    legacy.prepare('INSERT INTO _migrations (version, applied_at) VALUES (?, ?)').run(
      1,
      new Date().toISOString(),
    );
    legacy.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        status TEXT NOT NULL,
        history_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        ended_at INTEGER
      )
    `);
    legacy.exec('CREATE TABLE turns (id TEXT PRIMARY KEY)');
    legacy.close();

    expect(() => openDatabaseAt(legacyFile)).toThrow(/schema is outdated/);
    expect(() => openDatabaseAt(legacyFile)).toThrow(/legacy tables: _migrations, sessions, turns/);

    const staleFile = join(dir, 'stale.db');
    const stale = new DatabaseSync(staleFile);
    stale.exec(
      'CREATE TABLE _migration (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)',
    );
    stale.prepare('INSERT INTO _migration (version, applied_at) VALUES (?, ?)').run(
      1,
      new Date().toISOString(),
    );
    stale.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        status TEXT NOT NULL,
        history_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        ended_at INTEGER
      )
    `);
    stale.exec('CREATE TABLE turn (id TEXT PRIMARY KEY)');
    stale.close();

    expect(() => openDatabaseAt(staleFile)).toThrow(/schema is outdated/);
    expect(() => openDatabaseAt(staleFile)).toThrow(/last_user_message_at/);
  });

  it('[daemon/legacy-session-status-rejected] 旧状态数据库拒绝启动', async () => {
    const { file, db } = await tempDb();
    db.exec('PRAGMA ignore_check_constraints = ON');
    db.prepare(
      `INSERT INTO session (id, agent_id, status, created_at, updated_at, last_user_message_at)
       VALUES (1, 'claude', 'idle', 1, 1, 1)`,
    ).run();
    closeDatabase(db);

    expect(() => openDatabaseAt(file)).toThrow(/legacy session\.status idle/);
    expect(() => openDatabaseAt(file)).toThrow(/schema is outdated/);
  });

  it('拒绝旧 native 账本 schema', async () => {
    const { dir } = await tempDb();
    const makeCurrent = (name: string): string => {
      const file = join(dir, name);
      closeDatabase(openDatabaseAt(file));
      return file;
    };
    const mutate = (file: string, sql: string): void => {
      const db = new DatabaseSync(file);
      db.exec(sql);
      db.close();
    };

    const removed = makeCurrent('native-removed.db');
    mutate(
      removed,
      `
        ALTER TABLE native_context ADD COLUMN environment_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE native_context ADD COLUMN storage_scope TEXT NOT NULL DEFAULT 'daemon';
        ALTER TABLE native_context ADD COLUMN epoch TEXT NOT NULL DEFAULT '';
        ALTER TABLE native_context ADD COLUMN last_transfer_id TEXT;
        ALTER TABLE native_transfer ADD COLUMN environment_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE native_transcript_cursor ADD COLUMN environment_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE session ADD COLUMN lease_id TEXT;
      `,
    );
    expect(() => openDatabaseAt(removed)).toThrow(/schema is outdated/);
    expect(() => openDatabaseAt(removed)).toThrow(/removed native_context.environment_id/);
    expect(() => openDatabaseAt(removed)).toThrow(/removed session.lease_id/);

    const badKey = makeCurrent('native-bad-key.db');
    mutate(
      badKey,
      `
        DROP TABLE native_context;
        CREATE TABLE native_context (
          session_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          route TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT '',
          native_session_id TEXT,
          agent_version TEXT NOT NULL DEFAULT '',
          storage_root TEXT NOT NULL DEFAULT '',
          workspace_path TEXT NOT NULL DEFAULT '',
          state TEXT NOT NULL,
          covered_through_seq INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (session_id, agent_id)
        );
      `,
    );
    expect(() => openDatabaseAt(badKey)).toThrow(/primary key native_context/);

    const missing = makeCurrent('native-missing.db');
    mutate(missing, 'ALTER TABLE native_context DROP COLUMN covered_through_seq');
    expect(() => openDatabaseAt(missing)).toThrow(
      /missing native_context.covered_through_seq/,
    );

    const missingGitBaseline = makeCurrent('git-baseline-missing.db');
    mutate(missingGitBaseline, 'ALTER TABLE session DROP COLUMN git_base_oid');
    expect(() => openDatabaseAt(missingGitBaseline)).toThrow(
      /missing session.git_base_oid/,
    );
  });

  it('会话可创建、读取并更新', async () => {
    const { db } = await tempDb();
    const sessions = new SessionRepository(db);
    const s1 = sessions.create({
      agentId: 'fake-agent',
      status: 'completed',
      title: 'hello',
      activeTurnId: null,
      createdAt: 1,
      updatedAt: 1,
      lastUserMessageAt: 1,
      endedAt: null,
      gitBaseBranch: 'main',
      gitBaseOid: 'a'.repeat(40),
    });
    const loaded = sessions.get(s1);
    expect(loaded?.agentId).toBe('fake-agent');
    expect(loaded?.title).toBe('hello');
    expect(loaded?.gitBaseBranch).toBe('main');
    expect(loaded?.gitBaseOid).toBe('a'.repeat(40));
    if (loaded !== null) {
      loaded.title = 'updated';
      loaded.gitBaseBranch = 'dev';
      loaded.gitBaseOid = 'b'.repeat(40);
      sessions.save(loaded);
    }
    expect(sessions.get(s1)?.title).toBe('updated');
    expect(sessions.get(s1)?.gitBaseBranch).toBe('dev');
    expect(sessions.get(s1)?.gitBaseOid).toBe('b'.repeat(40));
    sessions.updateStatus(s1, 'running', 2);
    expect(sessions.get(s1)?.status).toBe('running');
    closeDatabase(db);
  });

  it('[session-chat/session-list-order] 按最后用户消息时间倒序并稳定兜底', async () => {
    const { db } = await tempDb();
    const sessions = new SessionRepository(db);
    const create = (
      createdAt: number,
      lastUserMessageAt: number,
      projectId: string,
    ): string =>
      sessions.create({
        agentId: 'fake-agent',
        status: 'completed',
        title: '',
        activeTurnId: null,
        createdAt,
        updatedAt: createdAt,
        lastUserMessageAt,
        endedAt: null,
        projectId,
      });

    const a = create(100, 900, '1');
    const b = create(300, 500, '1');
    const c = create(200, 500, '1');
    const d = create(200, 500, '2');

    expect(sessions.list().map((session) => session.id)).toEqual([a, b, c, d]);
    expect(sessions.listByProject('1').map((session) => session.id)).toEqual([a, b, c]);
    expect(sessions.countsByProject()).toEqual(
      new Map([
        ['1', 3],
        ['2', 1],
      ]),
    );
    expect(sessions.get(a)?.lastUserMessageAt).toBe(900);
    closeDatabase(db);
  });

  it('会话列表按 (updated_at, id) 降序 keyset 分页', async () => {
    const { db } = await tempDb();
    const sessions = new SessionRepository(db);
    const create = (updatedAt: number): string =>
      sessions.create({
        agentId: 'fake-agent',
        status: 'completed',
        title: '',
        activeTurnId: null,
        createdAt: 1,
        updatedAt,
        lastUserMessageAt: 1,
        endedAt: null,
      });
    const a = create(300);
    const b = create(200);
    const c = create(200);
    const first = sessions.listPage(2);
    expect(first.map((session) => session.id)).toEqual([a, c]);
    const second = sessions.listPage(2, first[1]!.updatedAt, first[1]!.id);
    expect(second.map((session) => session.id)).toEqual([b]);
    closeDatabase(db);
  });

  it('[session-chat/last-user-message-metadata-only] 元数据更新不改变最后用户消息时间', async () => {
    const { db } = await tempDb();
    const sessions = new SessionRepository(db);
    const s1 = sessions.create({
      agentId: 'fake-agent',
      status: 'completed',
      title: '',
      activeTurnId: null,
      createdAt: 100,
      updatedAt: 100,
      lastUserMessageAt: 100,
      endedAt: null,
    });

    const loaded = sessions.get(s1);
    expect(loaded).not.toBeNull();
    if (loaded !== null) {
      loaded.title = 'renamed';
      loaded.updatedAt = 200;
      sessions.save(loaded);
    }
    sessions.updateStatus(s1, 'pending', 300);

    const updated = sessions.get(s1);
    expect(updated?.updatedAt).toBe(300);
    expect(updated?.lastUserMessageAt).toBe(100);
    closeDatabase(db);
  });

  it('turns 的 (session_id, client_turn_id) 唯一', async () => {
    const { db } = await tempDb();
    const sessions = new SessionRepository(db);
    const s1 = sessions.create({
      agentId: 'a',
      status: 'completed',
      title: '',
      activeTurnId: null,
      createdAt: 1,
      updatedAt: 1,
      lastUserMessageAt: 1,
      endedAt: null,
    });
    const turns = new TurnRepository(db);
    const t1 = turns.create({
      sessionId: s1,
      agentId: 'claude',
      clientTurnId: 'c1',
      status: 'running',
      createdAt: 1,
      endedAt: null,
      error: null,
      usage: null,
    });
    expect(turns.findByClientTurnId(s1, 'c1')?.id).toBe(t1);
    expect(() =>
      turns.create({
        sessionId: s1,
        agentId: 'claude',
        clientTurnId: 'c1',
        status: 'running',
        createdAt: 2,
        endedAt: null,
        error: null,
        usage: null,
      }),
    ).toThrow();
    closeDatabase(db);
  });

  it('[usage-statistics/long-turn] usages 按响应时间查询并随 session 删除', async () => {
    const { db } = await tempDb();
    const sessions = new SessionRepository(db);
    const s1 = sessions.create({
      agentId: 'claude',
      status: 'completed',
      title: '',
      activeTurnId: null,
      createdAt: 1,
      updatedAt: 1,
      endedAt: null,
      lastUserMessageAt: 1,
    });
    const turns = new TurnRepository(db);
    const t1 = turns.create({
      sessionId: s1,
      agentId: 'claude',
      clientTurnId: 'c1',
      status: 'running',
      createdAt: 1,
      endedAt: null,
      error: null,
      usage: null,
    });
    expect(turns.get(t1)?.agentId).toBe('claude');

    const usages = new UsageRepository(db);
    usages.insert({
      sessionId: s1,
      turnId: t1,
      agentId: 'claude',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5',
      createdAt: 10,
      inputTokens: 100,
      cachedInputTokens: 60,
      outputTokens: 10,
      requestCount: 1,
    });
    usages.insert({
      sessionId: s1,
      turnId: t1,
      agentId: 'claude',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5',
      createdAt: 20,
      inputTokens: 20,
      cachedInputTokens: 0,
      outputTokens: 5,
      requestCount: 2,
    });

    expect(usages.listBetween(0, 15).map((record) => record.createdAt)).toEqual([10]);
    expect(usages.listBetween(0, 30).map((record) => record.createdAt)).toEqual([10, 20]);
    expect(usages.listByTurn(t1)).toHaveLength(2);
    usages.deleteForSession(s1);
    expect(usages.listBetween(0, 30)).toEqual([]);
    closeDatabase(db);
  });

  it('权限可创建并解决', async () => {
    const { db } = await tempDb();
    const permissions = new PermissionRepository(db);
    const p1 = permissions.create({
      sessionId: '1',
      turnId: '1',
      status: 'pending',
      request: { requestId: 'r1', kind: 'tool', detail: 'run' },
      resolution: null,
      createdAt: 1,
      resolvedAt: null,
    });
    const resolved = permissions.resolve(p1, true, 2);
    expect(resolved?.status).toBe('allowed');
    expect(permissions.resolve(p1, false, 3)).toBeNull();
    closeDatabase(db);
  });

  it('关闭后重开仍能读取数据（WAL）', async () => {
    const { db, file } = await tempDb();
    const sessions = new SessionRepository(db);
    const s1 = sessions.create({
      agentId: 'a',
      status: 'completed',
      title: '',
      activeTurnId: null,
      createdAt: 1,
      updatedAt: 1,
      lastUserMessageAt: 1,
      endedAt: null,
    });
    closeDatabase(db);
    const reopened = openDatabaseAt(file);
    expect(new SessionRepository(reopened).get(s1)?.id).toBe(s1);
    closeDatabase(reopened);
  });
});
