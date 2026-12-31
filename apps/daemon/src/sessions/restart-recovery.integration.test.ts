import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import { stateDbPath } from '@agentgo/config/paths';
import { createDaemonClient } from '@agentgo/client/daemon';
import { SessionStatus } from '@agentgo/proto/daemon';
import { startDaemon } from '../process/index.js';
import { startTestDaemon } from '../testing/daemon.js';
import {
  closeDatabase,
  EventRepository,
  NativeContextRepository,
  openDatabaseAt,
  PermissionRepository,
  SessionRepository,
  TurnRepository,
} from '../store/index.js';
import { reconcileInterruptedTurns } from './recovery.js';
import { PlanApprovalTracker } from './plan-approval-tracker.js';

const homes: string[] = [];
const fakeAgentScript = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/fake-agent-cli/index.mjs',
);

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-recovery-test-'));
  homes.push(home);
  return home;
}

function seedInterrupted(home: string): { sessionId: string; turnId: string; now: number } {
  const now = Date.now();
  const db = openDatabaseAt(stateDbPath(home));
  const sessions = new SessionRepository(db);
  const turns = new TurnRepository(db);
  const permissions = new PermissionRepository(db);
  const events = new EventRepository(db);
  const nativeContexts = new NativeContextRepository(db);
  const sessionId = sessions.create({
    agentId: 'fake-agent',
    status: 'running',
    activeTurnId: null,
    title: 'Recovery',
    createdAt: now - 1_000,
    updatedAt: now - 1_000,
    lastUserMessageAt: now - 1_000,
    endedAt: null,
  });
  const turnId = turns.create({
    sessionId,
    agentId: 'fake-agent',
    clientTurnId: 'client-recovery',
    status: 'running',
    createdAt: now - 900,
    endedAt: null,
    error: null,
    usage: null,
  });
  permissions.create({
    sessionId,
    turnId,
    status: 'pending',
    request: { requestId: 'request-1', kind: 'command', detail: 'rm -rf' },
    resolution: null,
    createdAt: now - 800,
    resolvedAt: null,
  });
  events.appendDaemonEvent({
    sessionId,
    turnId,
    type: 'plan.approval.requested',
    payload: {
      approvalId: 'approval-recovery',
      placement: 'post_turn',
      plan: '1. recover',
      options: [{ id: 'implement', kind: 'approve', targetMode: 'default' }],
      turnId,
    },
    createdAt: now - 750,
  });
  nativeContexts.upsert({
    sessionId,
    agentId: 'fake-agent',
    route: 'native',
    kind: '',
    agentVersion: '1.0.0',
    storageRoot: home,
    workspacePath: home,
    state: 'ready',
    coveredThroughSeq: 0,
    createdAt: now - 700,
    updatedAt: now - 700,
  });
  closeDatabase(db);
  return { sessionId, turnId, now };
}

function runRecovery(home: string): { emitted: string[]; sessionId: string; turnId: string } {
  const db = openDatabaseAt(stateDbPath(home));
  const sessions = new SessionRepository(db);
  const turns = new TurnRepository(db);
  const permissions = new PermissionRepository(db);
  const nativeContexts = new NativeContextRepository(db);
  const events = new EventRepository(db);
  const emitted: string[] = [];
  const now = Date.now();
  const sessionId = sessions.list()[0]?.id ?? '';
  const turnId = turns.listBySession(sessionId)[0]?.id ?? '';
  reconcileInterruptedTurns({
    sessions,
    save: (session) => sessions.save(session),
    turns,
    permissions,
    planApprovals: new PlanApprovalTracker(events),
    nativeContexts,
    now: () => now,
    emit: (sessionId, type, payload, turnId) => {
      events.appendDaemonEvent({
        sessionId,
        ...(turnId === undefined ? {} : { turnId }),
        type,
        payload,
        createdAt: now,
      });
      emitted.push(type);
    },
  });
  closeDatabase(db);
  return { emitted, sessionId, turnId };
}

describe('[daemon/interrupted-turn-recovered] 启动收敛中断 turn', () => {
  it('running/blocked 会话收敛为 failed turn、resolved permission、stale ledger 与 idle', async () => {
    const home = await tempHome();
    const seeded = seedInterrupted(home);
    const result = runRecovery(home);
    expect(result.emitted).toEqual([
      'plan.approval.resolved',
      'turn.failed',
      'permission.resolved',
      'session.status.changed',
    ]);

    const db = openDatabaseAt(stateDbPath(home));
    try {
      const session = new SessionRepository(db).get(result.sessionId);
      expect(session?.status).toBe('completed');
      expect(session?.activeTurnId).toBeNull();
      const turn = new TurnRepository(db).get(result.turnId);
      expect(turn?.status).toBe('failed');
      expect(turn?.error?.code).toBe('daemon_restarted');
      const permission = new PermissionRepository(db).get('1');
      expect(permission?.status).toBe('denied');
      expect(permission?.resolution).toEqual({ allow: false });
      const context = new NativeContextRepository(db).get({
        sessionId: result.sessionId,
        agentId: 'fake-agent',
        route: 'native',
      });
      expect(context?.state).toBe('stale');
      expect(context?.lastError).toBe('daemon_restarted');
      const rows = new EventRepository(db).readAfter(result.sessionId, 0);
      expect(rows.map((event) => event.type)).toEqual([
        'plan.approval.requested',
        'plan.approval.resolved',
        'turn.failed',
        'permission.resolved',
        'session.status.changed',
      ]);
      expect(rows.find((event) => event.type === 'plan.approval.resolved')?.payload).toMatchObject({
        approvalId: 'approval-recovery',
        status: 'canceled',
        error: 'daemon_restarted',
      });
    } finally {
      closeDatabase(db);
    }

    const second = runRecovery(home);
    expect(second.emitted).toEqual([]);
  });
});

function seedResolvedApproval(home: string): {
  sessionId: string;
  approvalId: string;
  resultTurnId: string;
} {
  const now = Date.now();
  const db = openDatabaseAt(stateDbPath(home));
  const sessions = new SessionRepository(db);
  const events = new EventRepository(db);
  const sessionId = sessions.create({
    agentId: 'fake-agent',
    status: 'completed',
    activeTurnId: null,
    title: 'Resolved approval',
    createdAt: now - 2_000,
    updatedAt: now - 1_000,
    lastUserMessageAt: now - 2_000,
    endedAt: null,
  });
  const planTurnId = '1';
  const resultTurnId = '2';
  const approvalId = 'approval-done';
  events.appendDaemonEvent({
    sessionId,
    turnId: planTurnId,
    type: 'plan.approval.requested',
    payload: {
      approvalId,
      placement: 'post_turn',
      plan: '1. implement',
      options: [{ id: 'implement', kind: 'approve', targetMode: 'default' }],
      turnId: planTurnId,
    },
    createdAt: now - 900,
  });
  events.appendDaemonEvent({
    sessionId,
    turnId: resultTurnId,
    type: 'plan.approval.resolved',
    payload: {
      approvalId,
      optionId: 'implement',
      status: 'approved',
      mode: 'default',
      turnId: resultTurnId,
    },
    createdAt: now - 800,
  });
  closeDatabase(db);
  return { sessionId, approvalId, resultTurnId };
}

describe('[plan-approval/event-sourced-state] 跨重启重建已处理审批', () => {
  it('重建的 resolved 记录保持幂等响应，不重复写事件', async () => {
    const home = await tempHome();
    const seeded = seedResolvedApproval(home);
    const handle = await startDaemon({
      home,
      env: {
        ...process.env,
        AGENTGO_FAKE_AGENT: fakeAgentScript,
        FAKE_AGENT_SCENARIO: 'happy',
        AGENTGO_GATEWAY_ALLOW_LOOPBACK: '1',
        AGENTGO_LOGIN_PROBE: 'off',
        AGENTGO_MODEL_PROBE: 'off',
      },
      vault: new MemoryVault(),
      installSignalHandlers: false,
    });
    try {
      const client = createDaemonClient({
        baseUrl: `http://127.0.0.1:${handle.endpoint.port}`,
        token: handle.endpoint.token,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const reply = await client.respondPlanApproval({
          sessionId: seeded.sessionId,
          approvalId: seeded.approvalId,
          optionId: 'implement',
          feedback: '',
        });
        expect(reply.accepted).toBe(true);
        expect(reply.turnId).toBe(seeded.resultTurnId);
      }
    } finally {
      await handle.close();
    }

    const db = openDatabaseAt(stateDbPath(home));
    try {
      const resolvedEvents = new EventRepository(db)
        .readAfter(seeded.sessionId, 0)
        .filter((event) => event.type === 'plan.approval.resolved');
      expect(resolvedEvents).toHaveLength(1);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('[daemon/interrupted-turn-recovered] 启动接线', () => {
  it('Daemon 在遗留 running 会话上启动后直接提供 idle 会话', async () => {
    const home = await tempHome();
    seedInterrupted(home);
    const handle = await startDaemon({
      home,
      env: {
        ...process.env,
        AGENTGO_FAKE_AGENT: fakeAgentScript,
        FAKE_AGENT_SCENARIO: 'happy',
        AGENTGO_GATEWAY_ALLOW_LOOPBACK: '1',
        AGENTGO_LOGIN_PROBE: 'off',
        AGENTGO_MODEL_PROBE: 'off',
      },
      vault: new MemoryVault(),
      installSignalHandlers: false,
    });
    try {
      const client = createDaemonClient({
        baseUrl: `http://127.0.0.1:${handle.endpoint.port}`,
        token: handle.endpoint.token,
      });
      const response = await client.getSession({ sessionId: '1' });
      expect(response.session?.status).toBe(SessionStatus.COMPLETED);
    } finally {
      await handle.close();
    }
  });
});

describe('[daemon/shutdown-finalizes-turn] 优雅退出终结活跃 turn', () => {
  it('shutdown 写入 canceled 终态并将会话置为 idle', async () => {
    const testDaemon = await startTestDaemon('slow');
    try {
      const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
      const sessionId = created.session?.id;
      expect(sessionId).toBeDefined();
      if (sessionId === undefined) return;
      const started = await testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'shutdown-turn',
        input: 'slow',
      });
      const turnId = started.turn?.id;
      expect(turnId).toBeDefined();

      await testDaemon.handle.close();

      const db = openDatabaseAt(stateDbPath(testDaemon.home));
      try {
        expect(new SessionRepository(db).get(sessionId)?.status).toBe('completed');
        expect(new TurnRepository(db).get(turnId as string)?.status).toBe('canceled');
        const eventTypes = new EventRepository(db)
          .readAfter(sessionId, 0)
          .map((event) => event.type);
        expect(eventTypes).toContain('turn.canceled');
      } finally {
        closeDatabase(db);
      }
    } finally {
      await testDaemon.cleanup();
    }
  });
});
