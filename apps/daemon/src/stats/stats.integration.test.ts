import { afterEach, describe, expect, it } from 'vitest';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { UsageGranularity } from '@agentgo/proto/daemon';
import {
  closeDatabase,
  openDatabaseAt,
  SessionRepository,
  TurnRepository,
  UsageRepository,
  type DaemonDatabase,
} from '../store/index.js';
import { expectDaemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle } from '../testing/projection.js';
import { UsageStatsService } from './index.js';

function local(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

function memoryDb(): DaemonDatabase {
  const db = openDatabaseAt(':memory:');
  new SessionRepository(db).create({
    agentId: 'claude',
    status: 'completed',
    title: '',
    activeTurnId: null,
    createdAt: 1,
    updatedAt: 1,
    endedAt: null,
    lastUserMessageAt: 1,
  });
  return db;
}

function addTurn(
  db: DaemonDatabase,
  id: string,
  agentId: string,
  providerId: string,
  modelId: string,
  createdAt: number,
): void {
  new TurnRepository(db).create({
    sessionId: '1',
    agentId,
    clientTurnId: `c-${id}`,
    status: 'completed',
    createdAt,
    endedAt: createdAt + 1,
    error: null,
    usage: null,
    snapshot: {
      turnId: id,
      modelRef: { providerId, modelId },
      effort: 'medium',
      route: 'native',
    },
  });
}

const daemons: TestDaemon[] = [];
const dbs: DaemonDatabase[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  for (const db of dbs.splice(0)) closeDatabase(db);
});

describe('[usage-statistics/long-turn] Daemon 统计服务', () => {
  it('长 turn 的 token 按响应时间分桶，回合数按开始时间', () => {
    const db = memoryDb();
    dbs.push(db);
    addTurn(db, '1', 'claude', 'anthropic', 'claude-sonnet-5', local(2026, 3, 15, 23, 50));
    const usages = new UsageRepository(db);
    usages.insert({
      sessionId: '1',
      turnId: '1',
      agentId: 'claude',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5',
      createdAt: local(2026, 3, 15, 23, 55),
      inputTokens: 100,
      cachedInputTokens: 60,
      outputTokens: 10,
      requestCount: 1,
    });
    usages.insert({
      sessionId: '1',
      turnId: '1',
      agentId: 'claude',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5',
      createdAt: local(2026, 3, 16, 0, 10),
      inputTokens: 50,
      cachedInputTokens: 0,
      outputTokens: 5,
      requestCount: 1,
    });

    const service = new UsageStatsService({
      db,
      agentName: (id) => (id === 'claude' ? 'Claude Code' : id),
      providerName: (id) => (id === 'anthropic' ? 'Anthropic' : id),
    });
    const result = service.query({
      from: local(2026, 3, 15),
      to: local(2026, 3, 17),
      granularity: 'day',
      agentIds: [],
      providerIds: [],
      modelIds: [],
    });

    expect(result.buckets).toEqual([
      {
        start: local(2026, 3, 15),
        inputCachedTokens: 60,
        inputUncachedTokens: 40,
        outputTokens: 10,
        turnCount: 1,
        modelRequestCount: 1,
      },
      {
        start: local(2026, 3, 16),
        inputCachedTokens: 0,
        inputUncachedTokens: 50,
        outputTokens: 5,
        turnCount: 0,
        modelRequestCount: 1,
      },
    ]);
    expect(result.totals).toEqual({
      inputCachedTokens: 60,
      inputUncachedTokens: 90,
      outputTokens: 15,
      turnCount: 1,
      modelRequestCount: 2,
      turnsWithUsage: 1,
    });
    expect(result.agents).toEqual([{ id: 'claude', name: 'Claude Code' }]);
    expect(result.providers).toEqual([{ id: 'anthropic', name: 'Anthropic' }]);
    expect(result.models).toEqual([{ id: 'claude-sonnet-5', name: 'claude-sonnet-5' }]);
  });

  it('facets 合并 turn 与 usage 来源，名称缺失时回退 ID', () => {
    const db = memoryDb();
    dbs.push(db);
    addTurn(db, '1', 'claude', 'anthropic', 'claude-sonnet-5', local(2026, 3, 15, 9));
    addTurn(db, '2', 'kimi', 'gone', 'kimi-k2', local(2026, 3, 15, 10));
    addTurn(db, 't3', 'open', 'acme', 'acme-1', local(2026, 3, 15, 11));

    const service = new UsageStatsService({
      db,
      agentName: (id) => (id === 'claude' ? 'Claude Code' : id),
      providerName: (id) => (id === 'anthropic' ? 'Anthropic' : id),
    });
    const result = service.query({
      from: local(2026, 3, 15),
      to: local(2026, 3, 16),
      granularity: 'day',
      agentIds: ['open'],
      providerIds: [],
      modelIds: [],
    });

    expect(result.totals.turnCount).toBe(1);
    expect(result.agents.map((facet) => facet.id)).toEqual(['claude', 'kimi', 'open']);
    expect(result.providers.map((facet) => facet.name)).toEqual(['acme', 'Anthropic', 'gone']);
    expect(result.providers.find((facet) => facet.id === 'gone')?.name).toBe('gone');
  });

  it('拒绝无效范围与超过 5000 桶的查询', () => {
    const db = memoryDb();
    dbs.push(db);
    const service = new UsageStatsService({
      db,
      agentName: (id) => id,
      providerName: (id) => id,
    });
    expect(() =>
      service.query({
        from: 10,
        to: 10,
        granularity: 'day',
        agentIds: [],
        providerIds: [],
        modelIds: [],
      }),
    ).toThrow(/invalid usage statistics range/);
    expect(() =>
      service.query({
        from: local(2020, 1, 1),
        to: local(2021, 1, 1),
        granularity: 'hour',
        agentIds: [],
        providerIds: [],
        modelIds: [],
      }),
    ).toThrow(/exceeds 5000 buckets/);
  });
});

describe('[usage-statistics/page] StatsService RPC', () => {
  it('返回 turn 合计、模型请求数与 facets', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('createSession returned no id');
    await daemon.client.startTurn({ sessionId, clientTurnId: 'stats-1', input: 'hello' });
    await waitForIdle(daemon, sessionId);

    const reply = await daemon.client.getUsageStats({
      from: BigInt(Date.now() - 86_400_000),
      to: BigInt(Date.now() + 1_000),
      granularity: UsageGranularity.DAY,
    });
    expect(reply.totals?.turnCount).toBe(1n);
    expect(reply.totals?.inputUncachedTokens).toBe(3n);
    expect(reply.totals?.outputTokens).toBe(2n);
    expect(reply.totals?.modelRequestCount).toBe(1n);
    expect(reply.totals?.turnsWithUsage).toBe(1n);
    expect(reply.buckets).toHaveLength(1);
    expect(reply.agents.map((facet) => facet.id)).toContain('fake-agent');
  });

  it('非法范围返回 invalid_argument', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    await expectDaemonBusinessCode(
      daemon.client.getUsageStats({
        from: 100n,
        to: 100n,
        granularity: UsageGranularity.DAY,
      }),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
  });
});
