import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { workspaceUnavailableMessage } from '@agentgo/core/projects';
import { MemoryVault } from '@agentgo/core/testing';
import {
  AsyncQueue,
  ProviderRegistry,
  type AgentDescriptor,
  type AgentEvent,
  type AgentHealth,
  type EffortLevel,
  type ModelRef,
  type NativeContextCapabilities,
  type NativeContextRef,
  type NativeContextResumeInput,
  type NativeContextResumeResult,
  type OpenSessionInput,
  type ProviderAdapter,
  type SwitchResult,
  type TranscriptSource,
  type TurnInput,
} from '@agentgo/provider';
import {
  closeDatabase,
  EventRepository,
  NativeContextRepository,
  openDatabaseAt,
  TurnRepository,
} from '../store/index.js';
import type { DaemonDatabase } from '../store/index.js';
import { SessionManager } from './index.js';
import { NativeContextCoordinator } from './native-context.js';

const dirs: string[] = [];
const dbs: DaemonDatabase[] = [];
const managers: SessionManager[] = [];

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
  for (const db of dbs.splice(0)) closeDatabase(db);
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const NATIVE_CAPABILITIES: NativeContextCapabilities = {
  supported: true,
  resume: true,
  export: 'structured',
  seed: 'native-inject',
  persistentHome: true,
};

class FailureAdapter implements ProviderAdapter {
  readonly inputs: TurnInput[] = [];
  failOpen = false;
  missingResume = false;
  resumeCalls = 0;
  private queue = new AsyncQueue<AgentEvent>();
  private bound = false;

  constructor(readonly id: string) {}

  describe(): AgentDescriptor {
    return {
      id: this.id,
      name: this.id,
      version: '0.1.0',
      provider: 'anthropic',
      inboundProtocol: 'anthropic_messages',
      switchMode: 'perTurn',
      modes: [{ id: 'plan' }, { id: 'default' }],
      capabilities: {
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
      },
      nativeContext: NATIVE_CAPABILITIES,
    };
  }

  transcriptSource(): TranscriptSource {
    return 'daemon-synthesis';
  }

  nativeContextCapabilities(): NativeContextCapabilities {
    return NATIVE_CAPABILITIES;
  }

  async openSession(_input: OpenSessionInput): Promise<void> {
    if (this.failOpen) throw new Error('worker open failed');
  }

  async resumeNativeContext(
    _input: NativeContextResumeInput,
  ): Promise<NativeContextResumeResult> {
    this.resumeCalls += 1;
    if (this.missingResume) {
      this.missingResume = false;
      return {
        ok: false,
        code: 'native_thread_missing',
        message: 'no rollout found for thread',
      };
    }
    return { ok: true };
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    this.inputs.push(input);
    if (input.input === 'hold') {
      this.queue = new AsyncQueue<AgentEvent>();
      const queue = this.queue;
      for await (const event of queue) {
        yield event;
        if (event.type === 'completed' || event.type === 'error') return;
      }
      return;
    }
    const ref: NativeContextRef = {
      logicalSessionId: input.sessionId,
      agentId: input.agentId,
      route: 'native',
      nativeSessionId: 'failure-native-1',
      kind: 'claude-jsonl',
      workspacePath: '/tmp/failure-native',
      coveredThroughSeq: input.nativeContext?.coveredThroughSeq ?? 0,
    };
    const action = input.nativeContext === undefined
      ? this.bound
        ? 'resumed'
        : 'bound'
      : 'resumed';
    this.bound = true;
    yield { type: 'native_context', action, ref };
    yield { type: 'completed', text: 'reply' };
  }

  async respondPermission(): Promise<void> {}
  async interrupt(): Promise<void> {
    this.queue.push({ type: 'error', message: 'canceled', code: 'canceled' });
  }
  async close(): Promise<void> {
    this.queue.end();
  }
  async switchModel(_ref: ModelRef, _effort: EffortLevel): Promise<SwitchResult> {
    return { ok: true };
  }
  async health(): Promise<AgentHealth> {
    return { ok: true };
  }
}

interface SetupResult {
  manager: SessionManager;
  db: DaemonDatabase;
  adapter: FailureAdapter;
  dir: string;
}

async function setup(): Promise<SetupResult> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-start-failure-'));
  dirs.push(dir);
  const db = openDatabaseAt(join(dir, 'state.db'));
  dbs.push(db);
  const adapter = new FailureAdapter('failure-agent');
  const registry = new ProviderRegistry();
  registry.register(adapter.describe(), () => adapter);
  const manager = new SessionManager({
    home: dir,
    db,
    registry,
    vault: new MemoryVault(),
  });
  managers.push(manager);
  return { manager, db, adapter, dir };
}

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  for (let index = 0; index < 400; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(message);
}

async function waitIdle(manager: SessionManager, sessionId: string): Promise<void> {
  await waitFor(
    () => manager.getSession(sessionId).status === 'completed',
    'session did not become idle',
  );
}

function ledgerOf(db: DaemonDatabase, sessionId: string) {
  return new NativeContextRepository(db).get({
    sessionId,
    agentId: 'failure-agent',
    route: 'native',
  });
}

function eventTypes(db: DaemonDatabase, sessionId: string): string[] {
  return new EventRepository(db)
    .readAfter(sessionId, 0)
    .map((event) => event.type);
}

function interceptEmitDurable(
  manager: SessionManager,
  shouldFail: (
    type: string,
    payload: unknown,
  ) => 'before' | 'after' | null,
): { restore(): void; triggered(): boolean } {
  const mutable = manager as unknown as {
    emitDurable(sessionId: string, type: string, payload: unknown, turnId?: string): unknown;
  };
  const original = mutable.emitDurable;
  let hit = false;
  mutable.emitDurable = function (
    sessionId: string,
    type: string,
    payload: unknown,
    turnId?: string,
  ) {
    const mode = hit ? null : shouldFail(type, payload);
    if (mode === 'before') {
      hit = true;
      throw new Error(`emit failed before ${type}`);
    }
    const result = original.call(manager, sessionId, type, payload, turnId);
    if (mode === 'after') {
      hit = true;
      throw new Error(`emit failed after ${type}`);
    }
    return result;
  };
  return {
    restore: () => {
      delete (mutable as { emitDurable?: unknown }).emitDurable;
    },
    triggered: () => hit,
  };
}

describe('[session-chat/start-turn-rollback] 启动失败不留幽灵 turn', () => {
  it('缺失附件失败后无残留 running 行，同 clientTurnId 重试实际执行一次', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('failure-agent');

    await expect(
      manager.startTurn(session.id, 'c-attach', 'hello', undefined, undefined, [
        'missing-attachment',
      ]),
    ).rejects.toThrow();
    expect(new TurnRepository(db).findByClientTurnId(session.id, 'c-attach')).toBeNull();
    expect(manager.getSession(session.id).status).toBe('completed');
    expect(eventTypes(db, session.id)).not.toContain('turn.started');

    const { turn } = await manager.startTurn(session.id, 'c-attach', 'hello');
    await waitIdle(manager, session.id);
    expect(adapter.inputs.filter((input) => input.turnId === turn.id)).toHaveLength(1);
    expect(new TurnRepository(db).findByClientTurnId(session.id, 'c-attach')?.id).toBe(
      turn.id,
    );
  });

  it('模型解析失败后回滚 turn 行并可重试', async () => {
    const { manager, db } = await setup();
    const session = await manager.createSession('failure-agent');

    await expect(
      manager.startTurn(
        session.id,
        'c-model',
        'hello',
        { providerId: 'missing-provider', modelId: 'missing-model' },
        'medium',
      ),
    ).rejects.toThrow();
    expect(new TurnRepository(db).findByClientTurnId(session.id, 'c-model')).toBeNull();
    expect(manager.getSession(session.id).status).toBe('completed');

    const { turn } = await manager.startTurn(session.id, 'c-model', 'hello');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(turn.id)?.status).toBe('completed');
  });

  it('worker 初始化失败后无残留 turn 行，恢复后可重试', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('failure-agent');
    const workers = (
      manager as unknown as {
        workers: Map<string, { close(): Promise<void> }>;
      }
    ).workers;
    await workers.get(session.id)?.close();
    workers.delete(session.id);
    adapter.failOpen = true;

    await expect(manager.startTurn(session.id, 'c-worker', 'hello')).rejects.toThrow(
      'worker open failed',
    );
    expect(new TurnRepository(db).findByClientTurnId(session.id, 'c-worker')).toBeNull();
    expect(manager.getSession(session.id).status).toBe('completed');

    adapter.failOpen = false;
    const { turn } = await manager.startTurn(session.id, 'c-worker', 'hello');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(turn.id)?.status).toBe('completed');
  });

  it('原生上下文规划创建账本后失败会回滚账本与 turn 行', async () => {
    const { manager, db } = await setup();
    const session = await manager.createSession('failure-agent');
    const originalPrepare = NativeContextCoordinator.prototype.prepare;
    const spy = vi
      .spyOn(NativeContextCoordinator.prototype, 'prepare')
      .mockImplementationOnce(function (
        this: NativeContextCoordinator,
        input: Parameters<NativeContextCoordinator['prepare']>[0],
      ) {
        originalPrepare.call(this, input);
        throw new Error('native planning failed');
      });
    try {
      await expect(manager.startTurn(session.id, 'c-native', 'hello')).rejects.toThrow(
        'native planning failed',
      );
    } finally {
      spy.mockRestore();
    }
    expect(new TurnRepository(db).findByClientTurnId(session.id, 'c-native')).toBeNull();
    expect(ledgerOf(db, session.id)).toBeNull();
    expect(eventTypes(db, session.id)).not.toContain('turn.started');
    expect(manager.getSession(session.id).status).toBe('completed');

    const { turn } = await manager.startTurn(session.id, 'c-native', 'hello');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(turn.id)?.status).toBe('completed');
  });

  it('resumeNativeContext 触发重规划后失败会保留失效结论并清理新账本改动', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('failure-agent');
    await manager.startTurn(session.id, 'c-resume-1', 'hello');
    await waitIdle(manager, session.id);
    expect(ledgerOf(db, session.id)?.state).toBe('ready');

    adapter.missingResume = true;
    const originalPrepare = NativeContextCoordinator.prototype.prepare;
    let prepareCalls = 0;
    const spy = vi
      .spyOn(NativeContextCoordinator.prototype, 'prepare')
      .mockImplementation(function (
        this: NativeContextCoordinator,
        input: Parameters<NativeContextCoordinator['prepare']>[0],
      ) {
        prepareCalls += 1;
        if (prepareCalls === 2) throw new Error('re-plan failed');
        return originalPrepare.call(this, input);
      });
    try {
      await expect(manager.startTurn(session.id, 'c-resume-2', 'again')).rejects.toThrow(
        're-plan failed',
      );
    } finally {
      spy.mockRestore();
    }
    expect(prepareCalls).toBe(2);
    expect(adapter.resumeCalls).toBeGreaterThanOrEqual(1);
    expect(
      new TurnRepository(db).findByClientTurnId(session.id, 'c-resume-2'),
    ).toBeNull();
    expect(ledgerOf(db, session.id)?.state).toBe('stale');
    expect(manager.getSession(session.id).status).toBe('completed');

    const { turn } = await manager.startTurn(session.id, 'c-resume-2', 'again');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(turn.id)?.status).toBe('completed');
  });

  it('原生上下文规划创建 transfer 后保存失败会回滚 transfer 与账本', async () => {
    const { manager, db } = await setup();
    const session = await manager.createSession('failure-agent');
    await manager.startTurn(session.id, 'c-transfer-1', 'hello');
    await waitIdle(manager, session.id);
    new NativeContextRepository(db).markState(
      { sessionId: session.id, agentId: 'failure-agent', route: 'native' },
      'stale',
      Date.now(),
      'test_forces_full_seed',
    );
    const countTransfers = (): number => {
      const row = db
        .prepare('SELECT COUNT(*) AS count FROM native_transfer WHERE session_id = ?')
        .get(session.id) as { count: number } | undefined;
      return Number(row?.count ?? 0);
    };
    expect(countTransfers()).toBe(0);

    const mutable = manager as unknown as {
      saveSession?: (session: unknown) => void;
      [key: string]: unknown;
    };
    mutable.saveSession = () => {
      throw new Error('save failed');
    };
    try {
      await expect(manager.startTurn(session.id, 'c-transfer-2', 'again')).rejects.toThrow(
        'save failed',
      );
    } finally {
      delete mutable.saveSession;
    }
    expect(countTransfers()).toBe(0);
    expect(ledgerOf(db, session.id)?.state).toBe('stale');
    expect(
      new TurnRepository(db).findByClientTurnId(session.id, 'c-transfer-2'),
    ).toBeNull();
  });

  it('command 与 handoff 冲突失败后回滚 turn 行与临时状态', async () => {
    const { manager, db } = await setup();
    const session = await manager.createSession('failure-agent');
    const spy = vi
      .spyOn(NativeContextCoordinator.prototype, 'prepare')
      .mockReturnValueOnce({
        mode: 'fallback',
        delivery: 'text',
        fallbackText: 'unexpected handoff',
      });
    try {
      await expect(manager.startTurn(session.id, 'c-command', '/fake-command')).rejects.toThrow(
        'command turn cannot receive text handoff',
      );
    } finally {
      spy.mockRestore();
    }
    expect(new TurnRepository(db).findByClientTurnId(session.id, 'c-command')).toBeNull();
    expect(ledgerOf(db, session.id)).toBeNull();
    expect(eventTypes(db, session.id)).not.toContain('turn.started');
    expect(manager.getSession(session.id).status).toBe('completed');
  });

  it('保存会话失败时回滚 turn 行与原生账本', async () => {
    const { manager, db } = await setup();
    const session = await manager.createSession('failure-agent');
    const mutable = manager as unknown as {
      saveSession?: (session: unknown) => void;
      [key: string]: unknown;
    };
    mutable.saveSession = () => {
      throw new Error('save failed');
    };
    try {
      await expect(manager.startTurn(session.id, 'c-save', 'hello')).rejects.toThrow(
        'save failed',
      );
    } finally {
      delete mutable.saveSession;
    }
    expect(new TurnRepository(db).findByClientTurnId(session.id, 'c-save')).toBeNull();
    expect(ledgerOf(db, session.id)).toBeNull();
    expect(manager.getSession(session.id).status).toBe('completed');
    expect(eventTypes(db, session.id)).not.toContain('turn.started');

    const { turn } = await manager.startTurn(session.id, 'c-save', 'hello');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(turn.id)?.status).toBe('completed');
  });

  it('continuation failure clears marker and turn row', async () => {
    const { manager, db } = await setup();
    const session = await manager.createSession('failure-agent');

    await expect(
      manager.startTurn(session.id, 'plan-approval-x', 'Implement', undefined, undefined, [
        'missing-attachment',
      ], { continuation: true }),
    ).rejects.toThrow();
    expect(
      new TurnRepository(db).findByClientTurnId(session.id, 'plan-approval-x'),
    ).toBeNull();
    const continuationTurns = (
      manager as unknown as { continuationTurns: Map<string, Set<string>> }
    ).continuationTurns;
    expect(continuationTurns.get(session.id)).toBeUndefined();
  });
});

describe('[session-chat/start-turn-finalization] 已启动 turn 失败走标准终结', () => {
  it('session.status.changed 之后失败会终结 turn 并释放活动状态', async () => {
    const { manager, db } = await setup();
    const session = await manager.createSession('failure-agent');
    const intercept = interceptEmitDurable(manager, (type, payload) =>
      type === 'session.status.changed' &&
      (payload as { status?: string }).status === 'running'
        ? 'after'
        : null,
    );
    try {
      await expect(manager.startTurn(session.id, 'c-status', 'hello')).rejects.toThrow(
        'emit failed after session.status.changed',
      );
    } finally {
      intercept.restore();
    }
    expect(intercept.triggered()).toBe(true);
    const turn = new TurnRepository(db).findByClientTurnId(session.id, 'c-status');
    expect(turn?.status).toBe('failed');
    expect(turn?.error?.message).toBe('emit failed after session.status.changed');
    expect(manager.getSession(session.id).status).toBe('completed');
    expect(eventTypes(db, session.id)).not.toContain('turn.started');
    expect(eventTypes(db, session.id)).toContain('turn.failed');

    const next = await manager.startTurn(session.id, 'c-status-next', 'hello');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(next.turn.id)?.status).toBe('completed');
  });

  it('turn.started 发布之后失败会终结 turn 并保留启动事件', async () => {
    const { manager, db } = await setup();
    const session = await manager.createSession('failure-agent');
    const intercept = interceptEmitDurable(manager, (type) =>
      type === 'turn.started' ? 'after' : null,
    );
    try {
      await expect(manager.startTurn(session.id, 'c-started', 'hello')).rejects.toThrow(
        'emit failed after turn.started',
      );
    } finally {
      intercept.restore();
    }
    expect(intercept.triggered()).toBe(true);
    const turn = new TurnRepository(db).findByClientTurnId(session.id, 'c-started');
    expect(turn?.status).toBe('failed');
    expect(turn?.error?.message).toBe('emit failed after turn.started');
    const events = new EventRepository(db).readAfter(session.id, 0);
    expect(
      events.some((event) => event.type === 'turn.started' && event.turnId === turn?.id),
    ).toBe(true);
    expect(
      events.some((event) => event.type === 'turn.failed' && event.turnId === turn?.id),
    ).toBe(true);
    expect(manager.getSession(session.id).status).toBe('completed');

    const next = await manager.startTurn(session.id, 'c-started-next', 'hello');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(next.turn.id)?.status).toBe('completed');
  });
});

describe('[session-chat/restart-continuation-rollback] restart 续跑失败清理预留记录', () => {
  it('预留 continuation turn 启动失败后无 running 行，会话可继续使用', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('failure-agent');
    await manager.startTurn(session.id, 'c-hold', 'hold');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    const originalPrepare = NativeContextCoordinator.prototype.prepare;
    const spy = vi
      .spyOn(NativeContextCoordinator.prototype, 'prepare')
      .mockImplementationOnce(function (
        this: NativeContextCoordinator,
        input: Parameters<NativeContextCoordinator['prepare']>[0],
      ) {
        originalPrepare.call(this, input);
        throw new Error('restart planning failed');
      });
    try {
      await expect(manager.setSessionMode(session.id, 'default')).rejects.toThrow(
        'restart planning failed',
      );
    } finally {
      spy.mockRestore();
    }
    await waitFor(
      () => manager.getSession(session.id).status === 'completed',
      'session did not become idle',
    );
    const turns = new TurnRepository(db).listBySession(session.id);
    expect(turns.filter((turn) => turn.status === 'running')).toHaveLength(0);
    const continuation = turns.filter((turn) => turn.clientTurnId.startsWith('restart-'));
    expect(continuation).toHaveLength(1);
    expect(continuation[0]?.status).toBe('failed');
    expect(manager.getSession(session.id).desiredMode).toBe('default');

    const next = await manager.startTurn(session.id, 'c-after-restart', 'next');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(next.turn.id)?.status).toBe('completed');
  });
});

describe('[session-chat/start-turn-workspace-unavailable] 工作目录不可用拒绝发送', () => {
  it('目录缺失时以 failed_precondition 拒绝且不产生副作用', async () => {
    const { manager, db, dir } = await setup();
    const missing = join(dir, 'moved-away');
    const session = await manager.createSession('failure-agent', undefined, undefined, {
      projectId: '1',
      projectPath: missing,
    });
    const before = manager.getSession(session.id);
    const beforeEvents = eventTypes(db, session.id);

    await expect(manager.startTurn(session.id, 'c-missing', 'hello')).rejects.toMatchObject({
      code: 'failed_precondition',
      message: workspaceUnavailableMessage('not_found', missing),
    });

    expect(new TurnRepository(db).findByClientTurnId(session.id, 'c-missing')).toBeNull();
    expect(eventTypes(db, session.id)).toEqual(beforeEvents);
    const after = manager.getSession(session.id);
    expect(after.status).toBe('completed');
    expect(after.lastUserMessageAt).toBe(before.lastUserMessageAt);
    expect(ledgerOf(db, session.id)).toBeNull();
  });

  it('[session-chat/start-turn-workspace-restored] 目录恢复后可再次发送', async () => {
    const { manager, db, dir } = await setup();
    const restored = join(dir, 'restored-project');
    const session = await manager.createSession('failure-agent', undefined, undefined, {
      projectId: '1',
      projectPath: restored,
    });

    await expect(manager.startTurn(session.id, 'c-restore-1', 'hello')).rejects.toThrow(
      'workspace directory is unavailable',
    );
    await mkdir(restored, { recursive: true });
    const { turn } = await manager.startTurn(session.id, 'c-restore-2', 'hello');
    await waitIdle(manager, session.id);
    expect(new TurnRepository(db).get(turn.id)?.status).toBe('completed');
  });

  it('[session-chat/start-turn-managed-workspace] 自管工作目录缺失时按需创建并正常受理', async () => {
    const { manager, db, dir } = await setup();
    const session = await manager.createSession('failure-agent');
    const managed = join(dir, 'workspaces', session.id);
    await rm(managed, { recursive: true, force: true });
    const workers = (
      manager as unknown as {
        workers: Map<string, { close(): Promise<void> }>;
      }
    ).workers;
    await workers.get(session.id)?.close();
    workers.delete(session.id);
    expect(existsSync(managed)).toBe(false);

    const { turn } = await manager.startTurn(session.id, 'c-managed', 'hello');
    await waitIdle(manager, session.id);
    expect(existsSync(managed)).toBe(true);
    expect(new TurnRepository(db).get(turn.id)?.status).toBe('completed');
  });
});
