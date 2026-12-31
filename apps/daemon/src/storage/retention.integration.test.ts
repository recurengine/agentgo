import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { stateDbPath } from '@agentgo/config/paths';
import { expectDaemonBusinessCode } from '../testing/errors.js';
import { startDaemon, type DaemonHandle } from '../process/index.js';
import {
  closeDatabase,
  EventRepository,
  openDatabaseAt,
  SessionRepository,
  SettingsRepository,
  TurnRepository,
  UsageRepository,
  type DaemonDatabase,
} from '../store/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { StorageSettingsService } from './index.js';

const scriptPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/fake-agent-cli/index.mjs',
);

const NOW = new Date(2026, 11, 1, 12, 0, 0, 0).getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

function at(year: number, month: number, day = 1): number {
  return new Date(year, month - 1, day, 9, 0, 0, 0).getTime();
}

function daysAgo(days: number): number {
  return Date.now() - days * DAY_MS;
}

const dbs: DaemonDatabase[] = [];
const daemons: TestDaemon[] = [];
const handles: DaemonHandle[] = [];
const homes: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  for (const handle of handles.splice(0)) await handle.close().catch(() => undefined);
  for (const db of dbs.splice(0)) closeDatabase(db);
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

function memoryDb(): DaemonDatabase {
  const db = openDatabaseAt(':memory:');
  dbs.push(db);
  addSession(db, '1', 'completed', 1);
  return db;
}

const sessionAliases = new WeakMap<DaemonDatabase, Map<string, string>>();

function resolveSessionId(db: DaemonDatabase, id: string): string {
  return sessionAliases.get(db)?.get(id) ?? id;
}

function addSession(
  db: DaemonDatabase,
  id: string,
  status: 'completed' | 'running' | 'pending' | 'ended',
  lastUserMessageAt: number,
): void {
  const createdId = new SessionRepository(db).create({
    agentId: 'fake-agent',
    status,
    title: '',
    activeTurnId: null,
    createdAt: lastUserMessageAt,
    updatedAt: lastUserMessageAt,
    endedAt: status === 'ended' ? lastUserMessageAt : null,
    lastUserMessageAt,
  });
  let aliases = sessionAliases.get(db);
  if (aliases === undefined) {
    aliases = new Map();
    sessionAliases.set(db, aliases);
  }
  aliases.set(id, createdId);
}

function addTurn(
  db: DaemonDatabase,
  sessionId: string,
  id: string,
  createdAt: number,
  status: 'completed' | 'failed' | 'canceled' | 'running' = 'completed',
): void {
  new TurnRepository(db).create({
    sessionId: resolveSessionId(db, sessionId),
    agentId: 'fake-agent',
    clientTurnId: `c-${id}`,
    status,
    createdAt,
    endedAt: status === 'running' ? null : createdAt + 1,
    error: null,
    usage: null,
  });
}

function addUsage(
  db: DaemonDatabase,
  sessionId: string,
  id: string,
  createdAt: number,
): void {
  new UsageRepository(db).insert({
    sessionId: resolveSessionId(db, sessionId),
    turnId: '1',
    agentId: 'fake-agent',
    providerId: 'fake',
    modelId: 'fake-model',
    createdAt,
    inputTokens: 10,
    cachedInputTokens: 0,
    outputTokens: 1,
    requestCount: 1,
  });
}

function addEvent(db: DaemonDatabase, sessionId: string): void {
  new EventRepository(db).appendDaemonEvent({
    sessionId: resolveSessionId(db, sessionId),
    type: 'session.status.changed',
    payload: { status: 'completed' },
    createdAt: at(2026, 1),
  });
}

function ids(db: DaemonDatabase, table: 'usage' | 'turn' | 'session' | 'event'): string[] {
  const column = table === 'event' ? 'seq' : 'id';
  return (
    db.prepare(`SELECT ${column} AS value FROM ${table} ORDER BY ${column}`).all() as Array<{
      value: string | number;
    }>
  ).map((row) => String(row.value));
}

function hasSession(db: DaemonDatabase, id: string): boolean {
  return new SessionRepository(db).get(id) !== null;
}

describe('[usage-statistics/retention-default] 默认永久保留', () => {
  it('未配置时返回永久，且不清理用量与回合', async () => {
    const db = memoryDb();
    addUsage(db, '1', 'old-usage', at(2020, 1));
    addTurn(db, '1', 'old-turn', at(2020, 1));

    const service = new StorageSettingsService({ db, now: () => NOW });
    expect(service.getSettings()).toEqual({
      usageRetentionMonths: 0,
      sessionRetentionMonths: 0,
    });
    expect(await service.runCleanup()).toEqual({
      usageCutoff: null,
      sessionCutoff: null,
      deletedUsage: 0,
      deletedTurns: 0,
      deletedSessions: 0,
    });
    expect(ids(db, 'usage')).toEqual(['1']);
    expect(ids(db, 'turn')).toEqual(['1']);
  });
});

describe('[usage-statistics/retention-scope] 清理范围', () => {
  it('删除过期用量与已结束回合，保留运行中回合与保留期内数据', async () => {
    const db = memoryDb();
    const service = new StorageSettingsService({ db, now: () => NOW });
    await service.updateSettings({ usageRetentionMonths: 3 });

    addUsage(db, '1', 'expired-usage', at(2026, 9));
    addUsage(db, '1', 'kept-usage', at(2026, 11));
    addTurn(db, '1', 'expired-turn', at(2026, 9), 'completed');
    addTurn(db, '1', 'expired-failed', at(2026, 9), 'failed');
    addTurn(db, '1', 'running-turn', at(2026, 9), 'running');
    addTurn(db, '1', 'kept-turn', at(2026, 11), 'canceled');

    const result = await service.runCleanup();

    expect(result).toEqual({
      usageCutoff: new Date(2026, 8, 1, 12, 0, 0, 0).getTime(),
      sessionCutoff: null,
      deletedUsage: 1,
      deletedTurns: 2,
      deletedSessions: 0,
    });
    expect(ids(db, 'usage')).toEqual(['2']);
    expect(ids(db, 'turn')).toEqual(['3', '4']);
  });
});

describe('[usage-statistics/retention-update] 修改后立即清理并跨重启', () => {
  it('更新为 1 个月后立即清理，并持久化到同一数据库', async () => {
    const db = memoryDb();
    addUsage(db, '1', 'two-months', at(2026, 10));
    addUsage(db, '1', 'recent', at(2026, 11, 2));
    addTurn(db, '1', 'two-months-turn', at(2026, 10), 'completed');

    const first = new StorageSettingsService({ db, now: () => NOW });
    expect(await first.updateSettings({ usageRetentionMonths: 1 })).toEqual({
      usageRetentionMonths: 1,
      sessionRetentionMonths: 0,
    });
    expect(ids(db, 'usage')).toEqual(['2']);
    expect(ids(db, 'turn')).toEqual([]);

    const restarted = new StorageSettingsService({ db, now: () => NOW });
    expect(restarted.getSettings()).toEqual({
      usageRetentionMonths: 1,
      sessionRetentionMonths: 0,
    });
  });

  it('通过 RPC 读取、部分更新并拒绝非法值', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);

    expect((await daemon.client.getStorageSettings({})).settings).toMatchObject({
      usageRetentionMonths: 0,
      sessionRetentionMonths: 0,
    });
    expect(
      (
        await daemon.client.updateStorageSettings({ usageRetentionMonths: 6 })
      ).settings,
    ).toMatchObject({ usageRetentionMonths: 6, sessionRetentionMonths: 0 });
    expect(
      (
        await daemon.client.updateStorageSettings({ sessionRetentionMonths: 12 })
      ).settings,
    ).toMatchObject({ usageRetentionMonths: 6, sessionRetentionMonths: 12 });
    expect((await daemon.client.getStorageSettings({})).settings).toMatchObject({
      usageRetentionMonths: 6,
      sessionRetentionMonths: 12,
    });

    await expectDaemonBusinessCode(
      daemon.client.updateStorageSettings({ usageRetentionMonths: 2 }),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
    await expectDaemonBusinessCode(
      daemon.client.updateStorageSettings({}),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
    expect((await daemon.client.getStorageSettings({})).settings).toMatchObject({
      usageRetentionMonths: 6,
      sessionRetentionMonths: 12,
    });
  });
});

describe('[usage-statistics/retention-forever] 永久保留', () => {
  it('0 时更新、启动与周期清理都不删除数据', async () => {
    const db = memoryDb();
    addUsage(db, '1', 'ancient', at(2020, 1));
    addTurn(db, '1', 'ancient-turn', at(2020, 1), 'completed');

    const service = new StorageSettingsService({ db, now: () => NOW });
    expect(await service.updateSettings({ usageRetentionMonths: 0 })).toEqual({
      usageRetentionMonths: 0,
      sessionRetentionMonths: 0,
    });
    expect(await service.runCleanup()).toEqual({
      usageCutoff: null,
      sessionCutoff: null,
      deletedUsage: 0,
      deletedTurns: 0,
      deletedSessions: 0,
    });
    expect(ids(db, 'usage')).toEqual(['1']);
    expect(ids(db, 'turn')).toEqual(['1']);
  });
});

describe('[usage-statistics/retention-invalid] 拒绝非法值', () => {
  it('非预设值被拒绝且回退默认值，损坏的存储值回退默认值', async () => {
    const db = memoryDb();
    const service = new StorageSettingsService({ db, now: () => NOW });
    for (const value of [-1, 2, 1.5, Number.NaN]) {
      await expect(service.updateSettings({ usageRetentionMonths: value })).rejects.toThrow(
        /invalid usage retention months/,
      );
    }
    await expect(service.updateSettings({})).rejects.toThrow(
      /at least one retention setting/,
    );
    expect(service.getSettings()).toEqual({
      usageRetentionMonths: 0,
      sessionRetentionMonths: 0,
    });

    new SettingsRepository(db).set('storage.usageRetentionMonths', 'broken');
    expect(service.getSettings().usageRetentionMonths).toBe(0);
  });
});

describe('[usage-statistics/retention-periodic] 运行期周期清理', () => {
  it('跨过清理周期后删除刚过期的数据', async () => {
    vi.useFakeTimers();
    const db = memoryDb();
    const service = new StorageSettingsService({ db, now: () => NOW });
    await service.updateSettings({ usageRetentionMonths: 1 });
    addUsage(db, '1', 'expired-later', at(2026, 10));

    service.startScheduler(1_000);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(ids(db, 'usage')).toEqual([]);
    service.close();
  });
});

function countForSession(
  db: DaemonDatabase,
  table: 'usage' | 'turn' | 'event',
  sessionId: string,
): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE session_id = ?`)
    .get(sessionId) as { count: number };
  return row.count;
}

describe('[daemon/session-retention-default] 默认永久保留', () => {
  it('未配置时不清理空闲会话', async () => {
    const db = memoryDb();
    addSession(db, 'old', 'completed', at(2020, 1));
    const service = new StorageSettingsService({ db, now: () => NOW });

    expect(service.getSettings().sessionRetentionMonths).toBe(0);
    const result = await service.runCleanup();
    expect(result.deletedSessions).toBe(0);
    expect(hasSession(db, resolveSessionId(db, 'old'))).toBe(true);
  });

  it('启动清理按已配置的保留期删除过期会话但保留磁盘文件', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agentgo-retention-'));
    homes.push(home);
    const seeded = openDatabaseAt(stateDbPath(home));
    addSession(seeded, '1', 'running', at(2025, 8));
    addTurn(seeded, '1', 'old-running', at(2025, 8), 'running');
    addUsage(seeded, '1', 'old-usage', at(2025, 8));
    addEvent(seeded, '1');
    const settings = new SettingsRepository(seeded);
    settings.set('storage.usageRetentionMonths', 3);
    settings.set('storage.sessionRetentionMonths', 3);
    closeDatabase(seeded);
    const workspace = join(home, 'workspaces', '1');
    await mkdir(workspace, { recursive: true });

    const handle = await startDaemon({
      home,
      env: {
        ...process.env,
        AGENTGO_FAKE_AGENT: scriptPath,
        FAKE_AGENT_SCENARIO: 'happy',
        AGENTGO_LOGIN_PROBE: 'off',
        AGENTGO_MODEL_PROBE: 'off',
      },
      installSignalHandlers: false,
    });
    handles.push(handle);

    expect(hasSession(handle.db, '1')).toBe(false);
    expect(countForSession(handle.db, 'usage', '1')).toBe(0);
    expect(countForSession(handle.db, 'turn', '1')).toBe(0);
    expect(countForSession(handle.db, 'event', '1')).toBe(0);
    await expect(stat(workspace)).resolves.toBeTruthy();
    expect(new StorageSettingsService({ db: handle.db }).getSettings()).toEqual({
      usageRetentionMonths: 3,
      sessionRetentionMonths: 3,
    });
  });
});

describe('[daemon/session-retention-scope] 清理范围', () => {
  it('删除过期空闲会话的数据库记录，保留运行中/近期会话与磁盘目录', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const db = daemon.handle.db;
    addSession(db, 'old-idle', 'completed', daysAgo(60));
    addTurn(db, 'old-idle', 'old-turn', daysAgo(60), 'completed');
    addUsage(db, 'old-idle', 'old-usage', daysAgo(60));
    addEvent(db, 'old-idle');
    addSession(db, 'old-ended', 'ended', daysAgo(60));
    addSession(db, 'recent-idle', 'completed', daysAgo(1));
    addSession(db, 'old-running', 'running', daysAgo(60));
    addSession(db, 'old-blocked', 'pending', daysAgo(60));
    const workspace = join(daemon.home, 'workspaces', 'old-idle');
    await mkdir(workspace, { recursive: true });

    await daemon.client.updateStorageSettings({ sessionRetentionMonths: 1 });

    expect(hasSession(db, resolveSessionId(db, 'old-idle'))).toBe(false);
    expect(hasSession(db, resolveSessionId(db, 'old-ended'))).toBe(false);
    expect(hasSession(db, resolveSessionId(db, 'recent-idle'))).toBe(true);
    expect(hasSession(db, resolveSessionId(db, 'old-running'))).toBe(true);
    expect(hasSession(db, resolveSessionId(db, 'old-blocked'))).toBe(true);
    expect(countForSession(db, 'usage', resolveSessionId(db, 'old-idle'))).toBe(0);
    expect(countForSession(db, 'turn', resolveSessionId(db, 'old-idle'))).toBe(0);
    expect(countForSession(db, 'event', resolveSessionId(db, 'old-idle'))).toBe(0);
    const tombstones = (
      db.prepare('SELECT session_id FROM session_tombstone ORDER BY session_id').all() as Array<{
        session_id: string;
      }>
    ).map((row) => String(row.session_id));
    expect(tombstones.sort()).toEqual(
      [resolveSessionId(db, 'old-ended'), resolveSessionId(db, 'old-idle')].sort(),
    );
    await expect(stat(workspace)).resolves.toBeTruthy();
  });
});

describe('[daemon/session-retention-update] 修改后立即清理并跨重启', () => {
  it('较短保留期删除过期会话，设置持久化到同一数据库', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const db = daemon.handle.db;
    addSession(db, 'five-months', 'completed', daysAgo(150));

    await daemon.client.updateStorageSettings({ sessionRetentionMonths: 6 });
    expect(hasSession(db, resolveSessionId(db, 'five-months'))).toBe(true);
    expect(new StorageSettingsService({ db }).getSettings()).toEqual({
      usageRetentionMonths: 0,
      sessionRetentionMonths: 6,
    });

    await daemon.client.updateStorageSettings({ sessionRetentionMonths: 1 });
    expect(hasSession(db, resolveSessionId(db, 'five-months'))).toBe(false);
  });
});

describe('[daemon/session-retention-forever] 永久保留', () => {
  it('0 时设置变更、启动与周期清理都不删除会话', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const db = daemon.handle.db;
    addSession(db, 'ancient', 'completed', at(2020, 1));

    await daemon.client.updateStorageSettings({ sessionRetentionMonths: 0 });
    const service = new StorageSettingsService({
      db,
      purgeSessions: (cutoff) => daemon.handle.manager.purgeExpiredSessions(cutoff),
    });
    const result = await service.runCleanup();
    expect(result.deletedSessions).toBe(0);
    expect(hasSession(db, resolveSessionId(db, 'ancient'))).toBe(true);
  });
});

describe('[daemon/session-retention-invalid] 拒绝非法值', () => {
  it('非预设值与负数被拒绝且不改变已保存值', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);

    await expectDaemonBusinessCode(
      daemon.client.updateStorageSettings({ sessionRetentionMonths: 2 }),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
    await expectDaemonBusinessCode(
      daemon.client.updateStorageSettings({ sessionRetentionMonths: -1 }),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
    expect((await daemon.client.getStorageSettings({})).settings).toMatchObject({
      usageRetentionMonths: 0,
      sessionRetentionMonths: 0,
    });
  });
});
