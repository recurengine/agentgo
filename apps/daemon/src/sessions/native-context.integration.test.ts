import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import type {
  AgentDescriptor,
  AgentEvent,
  AgentHealth,
  EffortLevel,
  ModelRef,
  NativeContextCapabilities,
  NativeContextRef,
  NativeContextResumeInput,
  NativeContextResumeResult,
  NativeImportPayload,
  OpenSessionInput,
  ProviderAdapter,
  SwitchResult,
  TranscriptSource,
  TurnInput,
} from '@agentgo/provider';
import { ProviderRegistry } from '@agentgo/provider';
import {
  EventRepository,
  closeDatabase,
  NativeContextRepository,
  openDatabaseAt,
  type AppendLineInput,
} from '../store/index.js';
import type { DaemonDatabase } from '../store/index.js';
import { SessionManager } from './index.js';

const dirs: string[] = [];
const dbs: DaemonDatabase[] = [];
const sessions: SessionManager[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((manager) => manager.shutdown()));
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

const ACP_CAPABILITIES: NativeContextCapabilities = {
  ...NATIVE_CAPABILITIES,
  seed: 'acp-prompt',
};

const JSONL_CAPABILITIES: NativeContextCapabilities = {
  ...NATIVE_CAPABILITIES,
  seed: 'native-jsonl',
};

const RESET_CAPABILITIES: NativeContextCapabilities = {
  ...NATIVE_CAPABILITIES,
  resetCommands: ['clear', 'new'],
};

const TEXT_CAPABILITIES: NativeContextCapabilities = {
  ...NATIVE_CAPABILITIES,
  supported: false,
};

class NativeAdapter implements ProviderAdapter {
  static instances: NativeAdapter[] = [];
  readonly inputs: TurnInput[] = [];
  missingResume = false;
  resumeCalls = 0;
  autoCompaction: { summary?: string } | null = null;
  private bound = false;

  constructor(
    readonly id: string,
    readonly providerFamily: string,
    private readonly nativeId: string,
    private readonly capabilities: NativeContextCapabilities = NATIVE_CAPABILITIES,
  ) {
    NativeAdapter.instances.push(this);
  }

  describe(): AgentDescriptor {
    return {
      id: this.id,
      name: this.id,
      version: '0.1.0',
      provider: this.providerFamily,
      inboundProtocol: 'anthropic_messages',
      switchMode: 'perTurn',
      capabilities: { toolCalling: true, vision: false, reasoning: false, modelSwitch: true },
      nativeContext: this.capabilities,
    };
  }

  transcriptSource(): TranscriptSource {
    return 'daemon-synthesis';
  }

  nativeContextCapabilities(): NativeContextCapabilities {
    return this.capabilities;
  }

  async openSession(_input: OpenSessionInput): Promise<void> {}

  async resumeNativeContext(
    _input: NativeContextResumeInput,
  ): Promise<NativeContextResumeResult> {
    this.resumeCalls += 1;
    if (this.missingResume) {
      this.missingResume = false;
      return {
        ok: false,
        code: 'native_thread_missing',
        message: 'no rollout found for thread id native-a-1',
      };
    }
    return { ok: true };
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    this.inputs.push(input);
    const ref: NativeContextRef = {
      logicalSessionId: input.sessionId,
      agentId: input.agentId,
      route: 'native',
      nativeSessionId: input.nativeContext?.nativeSessionId ?? this.nativeId,
      kind: this.capabilities.seed === 'acp-prompt' ? 'acp-session' : 'claude-jsonl',
      workspacePath: '/tmp/native-work',
      coveredThroughSeq: input.nativeContext?.coveredThroughSeq ?? 0,
    };
    const action = input.nativeContext === undefined ? (this.bound ? 'resumed' : 'bound') : 'resumed';
    this.bound = true;
    yield { type: 'native_context', action, ref };
    if (this.autoCompaction !== null) {
      yield { type: 'delta', text: 'before-compaction-output ' };
      yield this.autoCompaction.summary === undefined
        ? { type: 'context_compaction' }
        : { type: 'context_compaction', summary: this.autoCompaction.summary };
      yield { type: 'delta', text: 'after-compaction-output' };
      yield { type: 'completed', text: '' };
      return;
    }
    yield { type: 'completed', text: 'reply' };
  }

  async respondPermission(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async close(): Promise<void> {}
  async switchModel(_ref: ModelRef, _effort: EffortLevel): Promise<SwitchResult> {
    return { ok: true };
  }
  async health(): Promise<AgentHealth> {
    return { ok: true };
  }
}

function makeRegistry(): ProviderRegistry {
  NativeAdapter.instances = [];
  const registry = new ProviderRegistry();
  const register = (id: string, provider: string, nativeId: string, capabilities: NativeContextCapabilities): void => {
    registry.register(
      new NativeAdapter(id, provider, nativeId, capabilities).describe(),
      () => new NativeAdapter(id, provider, nativeId, capabilities),
    );
  };
  register('native-a', 'anthropic', 'native-a-1', NATIVE_CAPABILITIES);
  register('native-b', 'openai', 'native-b-1', NATIVE_CAPABILITIES);
  register('native-acp', 'qwen', 'native-acp-1', ACP_CAPABILITIES);
  register('native-jsonl', 'anthropic', 'native-jsonl-1', JSONL_CAPABILITIES);
  register('native-reset', 'anthropic', 'native-reset-1', RESET_CAPABILITIES);
  register('native-text', 'openai', 'native-text-1', TEXT_CAPABILITIES);
  const registerAutoCompacting = (
    id: string,
    provider: string,
    nativeId: string,
    summary?: string,
  ): void => {
    const script = summary === undefined ? {} : { summary };
    registry.register(
      new NativeAdapter(id, provider, nativeId, NATIVE_CAPABILITIES).describe(),
      () => {
        const created = new NativeAdapter(id, provider, nativeId, NATIVE_CAPABILITIES);
        created.autoCompaction = script;
        return created;
      },
    );
  };
  registerAutoCompacting('native-auto', 'openai', 'native-auto-1', 'Auto compaction summary.');
  registerAutoCompacting('native-auto-nosummary', 'openai', 'native-auto-nosummary-1');
  NativeAdapter.instances = [];
  return registry;
}

async function makeManager(db: DaemonDatabase, home: string): Promise<SessionManager> {
  const manager = new SessionManager({
    home,
    db,
    registry: makeRegistry(),
    vault: new MemoryVault(),
  });
  sessions.push(manager);
  return manager;
}

async function waitIdle(manager: SessionManager, sessionId: string): Promise<void> {
  for (let index = 0; index < 1_000; index += 1) {
    if (manager.getSession(sessionId).status === 'completed') return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('session did not become idle');
}

async function tempDbAndHome(): Promise<{ db: DaemonDatabase; home: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-native-context-'));
  dirs.push(dir);
  const db = openDatabaseAt(join(dir, 'state.db'));
  dbs.push(db);
  return { db, home: dir };
}

function adapter(id: string): NativeAdapter {
  const found = NativeAdapter.instances.filter((candidate) => candidate.id === id).at(-1);
  if (found === undefined) throw new Error(`adapter not created: ${id}`);
  return found;
}

describe('[session-chat/native-authority-normal-turn] 原生会话作为模型上下文', () => {
  it('第二轮使用原生引用而不是文本 handoff', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');

    await manager.startTurn(session.id, 'c-1', 'hello');
    await waitIdle(manager, session.id);
    const first = adapter('native-a');
    expect(first.inputs[0]?.nativeContext).toBeUndefined();
    expect(first.inputs[0]?.context).toBeUndefined();
    expect(first.inputs[0]?.input).toBe('hello');

    await manager.startTurn(session.id, 'c-2', 'again');
    await waitIdle(manager, session.id);
    expect(first.inputs[1]?.nativeContext).toMatchObject({
      nativeSessionId: 'native-a-1',
      agentId: 'native-a',
      route: 'native',
    });
    expect(first.inputs[1]?.context).toBeUndefined();
    expect(first.inputs[1]?.input).toBe('again');

    const ledger = new NativeContextRepository(db).get({
      sessionId: session.id,
      agentId: 'native-a',
      route: 'native',
    });
    expect(ledger).toMatchObject({ state: 'ready', kind: 'claude-jsonl' });
    expect(ledger?.coveredThroughSeq ?? 0).toBeGreaterThan(0);
    expect(ledger?.coveredThroughSeq ?? 0).toBeLessThanOrEqual(manager.lastSeq(session.id));
  });
});

describe('[session-chat/native-resume-preflight] 预检同轮重建', () => {
  it('rollout 缺失时同一轮全量播种且不产生失败 turn', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');

    await manager.startTurn(session.id, 'c-1', 'hello');
    await waitIdle(manager, session.id);

    const native = adapter('native-a');
    native.missingResume = true;

    await manager.startTurn(session.id, 'c-2', 'again');
    await waitIdle(manager, session.id);

    expect(native.resumeCalls).toBe(1);
    expect(native.inputs[1]?.nativeContext).toBeUndefined();
    expect(native.inputs[1]?.context).toMatchObject({ mode: 'seed', fromSeq: 0 });
    expect(native.inputs[1]?.input).toBe('again');
    expect(startedPayload(manager, session.id, 'c-2')).toMatchObject({
      context: { mode: 'seed' },
    });

    const events = manager.listEvents(session.id, { afterSeq: 0, limit: 10_000 }).events;
    expect(events.filter((event) => event.type === 'turn.failed')).toHaveLength(0);
    expect(
      events.filter(
        (event) =>
          event.type === 'turn.started' &&
          (event.payload as { clientTurnId?: string }).clientTurnId === 'c-2',
      ),
    ).toHaveLength(1);
    expect(ledgerFor(db, session.id, 'native-a')?.state).toBe('ready');

    await manager.startTurn(session.id, 'c-3', 'third');
    await waitIdle(manager, session.id);
    expect(native.inputs[2]?.nativeContext).toMatchObject({
      nativeSessionId: 'native-a-1',
    });
  });
});

describe('[session-chat/agent-switch-native-seed] 切换后结构化播种', () => {
  it('目标首轮收到 ContextBundle 且后续从原生引用继续', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');

    await manager.startTurn(session.id, 'c-1', 'hello');
    await waitIdle(manager, session.id);
    await manager.startTurn(session.id, 'c-2', 'again');
    await waitIdle(manager, session.id);

    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-3', 'third');
    await waitIdle(manager, session.id);
    const switched = adapter('native-b');
    expect(switched.inputs[0]?.nativeContext).toBeUndefined();
    expect(switched.inputs[0]?.context).toMatchObject({ mode: 'seed', fromSeq: 0 });
    expect(JSON.stringify(switched.inputs[0]?.context?.entries)).toContain('hello');
    expect(switched.inputs[0]?.input).toBe('third');

    await manager.startTurn(session.id, 'c-4', 'fourth');
    await waitIdle(manager, session.id);
    expect(switched.inputs[1]?.nativeContext).toMatchObject({ nativeSessionId: 'native-b-1' });
    expect(switched.inputs[1]?.context).toBeUndefined();
  });
});

describe('[session-chat/native-resume-restart] 重启后恢复原生会话', () => {
  it('Daemon 重启后从账本恢复，不注入文本 handoff', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'hello');
    await waitIdle(manager, session.id);
    await manager.shutdown();

    const restarted = await makeManager(db, home);
    await restarted.startTurn(session.id, 'c-2', 'again');
    await waitIdle(restarted, session.id);
    const adapterAfterRestart = adapter('native-a');
    expect(adapterAfterRestart.inputs[0]?.nativeContext).toMatchObject({
      nativeSessionId: 'native-a-1',
      agentId: 'native-a',
    });
    expect(adapterAfterRestart.inputs[0]?.context).toBeUndefined();
    expect(adapterAfterRestart.inputs[0]?.input).toBe('again');
  });
});

describe('[session-chat/switch-back-delta] 切回旧 Agent 只注入增量', () => {
  it('切回恢复旧原生会话并携带覆盖水位后的 delta', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');

    await manager.startTurn(session.id, 'c-1', 'hello');
    await waitIdle(manager, session.id);
    await manager.startTurn(session.id, 'c-2', 'again');
    await waitIdle(manager, session.id);

    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-3', 'third');
    await waitIdle(manager, session.id);

    await manager.setSessionAgent(session.id, 'native-a');
    await manager.startTurn(session.id, 'c-4', 'fourth');
    await waitIdle(manager, session.id);
    const back = adapter('native-a');
    expect(back.inputs[0]?.nativeContext).toMatchObject({ nativeSessionId: 'native-a-1' });
    expect(back.inputs[0]?.context?.mode).toBe('delta');
    const delta = JSON.stringify(back.inputs[0]?.context?.entries);
    expect(delta).toContain('third');
    expect(delta).not.toContain('hello');
    expect(back.inputs[0]?.input).toBe('fourth');

    const ledger = new NativeContextRepository(db).get({
      sessionId: session.id,
      agentId: 'native-a',
      route: 'native',
    });
    expect(ledger?.coveredThroughSeq).toBeGreaterThan(0);
    expect(ledger?.coveredThroughSeq).toBeLessThanOrEqual(manager.lastSeq(session.id));
  });
});

const SEED_CASES = [
  { agentId: 'native-jsonl', sourceId: 'source-jsonl', nativeId: 'native-jsonl-1' },
  { agentId: 'native-a', sourceId: 'source-inject', nativeId: 'native-a-1' },
  { agentId: 'native-acp', sourceId: 'source-acp', nativeId: 'native-acp-1' },
] as const;

async function importDetachedSession(
  manager: SessionManager,
  agentId: string,
  sourceId: string,
): Promise<string> {
  const payload: NativeImportPayload = {
    kind:
      agentId === 'native-acp'
        ? 'acp-session'
        : agentId === 'native-a'
          ? 'codex-thread'
          : 'claude-jsonl',
    nativeSessionId: sourceId,
    workspacePath: '/tmp/import-work',
    storageRoot: '/tmp/import-root',
    provider: 'anthropic',
    title: 'imported session',
    createdAt: 1,
    updatedAt: 2,
    lastUserMessageAt: 2,
    lines: [
      {
        nativeSessionId: sourceId,
        provider: 'anthropic',
        createdAt: 1,
        entry: {
          type: 'user',
          uuid: `u-${sourceId}`,
          parentUuid: null,
          timestamp: '2026-01-01T00:00:00.000Z',
          message: { role: 'user', content: 'imported question' },
        },
      },
      {
        nativeSessionId: sourceId,
        provider: 'anthropic',
        createdAt: 2,
        entry: {
          type: 'assistant',
          uuid: `a-${sourceId}`,
          parentUuid: `u-${sourceId}`,
          timestamp: '2026-01-01T00:00:01.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'imported answer' }] },
        },
      },
    ],
  };
  const result = await manager.importNativeSession({ agentId, payload });
  return result.session.id;
}

describe('[agent-session-import/first-turn-new-native] 导入会话首次发送新建原生会话', () => {
  it.each(SEED_CASES)('$agentId：全量播种并重绑新的 native id', async ({
    agentId,
    sourceId,
    nativeId,
  }) => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const sessionId = await importDetachedSession(manager, agentId, sourceId);

    await manager.startTurn(sessionId, 'c-1', 'hello');
    await waitIdle(manager, sessionId);

    const worker = adapter(agentId);
    expect(worker.resumeCalls).toBe(0);
    expect(worker.inputs[0]?.nativeContext).toBeUndefined();
    expect(worker.inputs[0]?.context).toMatchObject({ mode: 'seed', fromSeq: 0 });
    expect(worker.inputs[0]?.context?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'user', text: 'imported question' }),
      ]),
    );
    // The seed carries the imported history only; the new prompt is the turn
    // input and must not be duplicated into the bundle.
    expect(JSON.stringify(worker.inputs[0]?.context?.entries)).not.toContain('hello');

    expect(ledgerFor(db, sessionId, agentId)).toMatchObject({
      nativeSessionId: nativeId,
      sourceNativeSessionId: sourceId,
      state: 'ready',
    });

    await manager.startTurn(sessionId, 'c-2', 'again');
    await waitIdle(manager, sessionId);
    expect(worker.inputs[1]?.nativeContext).toMatchObject({ nativeSessionId: nativeId });
    expect(worker.inputs[1]?.context).toBeUndefined();
    expect(ledgerFor(db, sessionId, agentId)?.sourceNativeSessionId).toBe(sourceId);
  });
});

describe('[agent-session-import/import-while-source-active] 来源 CLI 会话仍被占用', () => {
  it('首次发送不 resume 来源会话，只新建并播种', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const sourceId = 'source-active';
    const sessionId = await importDetachedSession(manager, 'native-a', sourceId);

    await manager.startTurn(sessionId, 'c-1', 'hello');
    await waitIdle(manager, sessionId);

    const worker = adapter('native-a');
    expect(worker.resumeCalls).toBe(0);
    expect(worker.inputs[0]?.nativeContext).toBeUndefined();
    expect(worker.inputs[0]?.context).toMatchObject({ mode: 'seed', fromSeq: 0 });
    expect(JSON.stringify(worker.inputs[0])).not.toContain(sourceId);
    expect(ledgerFor(db, sessionId, 'native-a')?.sourceNativeSessionId).toBe(sourceId);
  });
});

function ledgerFor(
  db: DaemonDatabase,
  sessionId: string,
  agentId: string,
): ReturnType<NativeContextRepository['get']> {
  return new NativeContextRepository(db).get({
    sessionId,
    agentId,
    route: 'native',
  });
}

function startedPayload(
  manager: SessionManager,
  sessionId: string,
  clientTurnId: string,
): unknown {
  const events = manager.listEvents(sessionId, { afterSeq: 0, limit: 10_000 }).events;
  return events.find(
    (event) =>
      event.type === 'turn.started' &&
      (event.payload as { clientTurnId?: string }).clientTurnId === clientTurnId,
  )?.payload;
}

describe('[session-chat/slash-command-out-of-band] out-of-band 命令首轮', () => {
  it('切换后第一条命令仍收到 seed，输入不被改写', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha');
    await waitIdle(manager, session.id);
    await manager.setSessionAgent(session.id, 'native-b');

    await manager.startTurn(session.id, 'c-2', '/init');
    await waitIdle(manager, session.id);

    const switched = adapter('native-b');
    expect(switched.inputs[0]?.command).toBe(true);
    expect(switched.inputs[0]?.input).toBe('/init');
    expect(switched.inputs[0]?.context).toMatchObject({ mode: 'seed', fromSeq: 0 });
    expect(JSON.stringify(switched.inputs[0]?.context?.entries)).toContain('alpha');
    expect(startedPayload(manager, session.id, 'c-2')).toMatchObject({
      context: { mode: 'seed', delivery: 'out-of-band' },
    });
  });
});

describe('[multi-agent-adapters/acp-command-deferred] ACP 命令延后', () => {
  it('命令轮无 context，下一普通轮补 delta', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha');
    await waitIdle(manager, session.id);
    await manager.setSessionAgent(session.id, 'native-acp');

    await manager.startTurn(session.id, 'c-2', '/compact');
    await waitIdle(manager, session.id);

    const acp = adapter('native-acp');
    expect(acp.inputs[0]?.command).toBe(true);
    expect(acp.inputs[0]?.input).toBe('/compact');
    expect(acp.inputs[0]?.context).toBeUndefined();
    expect(acp.inputs[0]?.nativeContext).toBeUndefined();
    expect(startedPayload(manager, session.id, 'c-2')).toMatchObject({
      context: { mode: 'deferred', delivery: 'prompt', fromSeq: 0 },
    });
    expect(ledgerFor(db, session.id, 'native-acp')).toMatchObject({
      state: 'ready',
      coveredThroughSeq: 0,
    });

    await manager.startTurn(session.id, 'c-3', 'beta');
    await waitIdle(manager, session.id);
    expect(acp.inputs[1]?.command).toBeUndefined();
    expect(acp.inputs[1]?.nativeContext).toMatchObject({ nativeSessionId: 'native-acp-1' });
    expect(acp.inputs[1]?.context?.mode).toBe('delta');
    const delta = JSON.stringify(acp.inputs[1]?.context?.entries);
    expect(delta).toContain('alpha');
    expect(delta).toContain('/compact');
  });
});

describe('[session-chat/slash-reset-completed] 重置命令', () => {
  it('/clear 不注入上下文，完成后账本推进', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha');
    await waitIdle(manager, session.id);
    await manager.setSessionAgent(session.id, 'native-reset');

    await manager.startTurn(session.id, 'c-2', '/clear');
    await waitIdle(manager, session.id);

    const reset = adapter('native-reset');
    expect(reset.inputs[0]?.command).toBe(true);
    expect(reset.inputs[0]?.input).toBe('/clear');
    expect(reset.inputs[0]?.context).toBeUndefined();
    expect(startedPayload(manager, session.id, 'c-2')).toMatchObject({
      context: { mode: 'reset', delivery: 'out-of-band' },
    });
    const ledger = ledgerFor(db, session.id, 'native-reset');
    const started = startedPayload(manager, session.id, 'c-2') as { turnId?: string };
    const completed = manager
      .listEvents(session.id, { afterSeq: 0, limit: 100 })
      .events.find(
        (event) =>
          event.type === 'turn.completed' &&
          (event.payload as { turnId?: string }).turnId === started.turnId,
      );
    expect(ledger?.coveredThroughSeq).toBe(completed?.seq);
    expect(ledger?.state).toBe('ready');

    await manager.startTurn(session.id, 'c-3', 'beta');
    await waitIdle(manager, session.id);
    expect(reset.inputs[1]?.context).toBeUndefined();
    expect(reset.inputs[1]?.nativeContext).toMatchObject({
      nativeSessionId: 'native-reset-1',
    });
  });

  it('[session-chat/slash-reset-new] /new 同样跳过上下文并推进账本', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha');
    await waitIdle(manager, session.id);
    await manager.setSessionAgent(session.id, 'native-reset');

    await manager.startTurn(session.id, 'c-2', '/new');
    await waitIdle(manager, session.id);

    const reset = adapter('native-reset');
    expect(reset.inputs[0]?.command).toBe(true);
    expect(reset.inputs[0]?.input).toBe('/new');
    expect(reset.inputs[0]?.context).toBeUndefined();
    expect(startedPayload(manager, session.id, 'c-2')).toMatchObject({
      context: { mode: 'reset', delivery: 'out-of-band' },
    });
    const ledger = ledgerFor(db, session.id, 'native-reset');
    const started = startedPayload(manager, session.id, 'c-2') as { turnId?: string };
    const completed = manager
      .listEvents(session.id, { afterSeq: 0, limit: 100 })
      .events.find(
        (event) =>
          event.type === 'turn.completed' &&
          (event.payload as { turnId?: string }).turnId === started.turnId,
      );
    expect(ledger?.coveredThroughSeq).toBe(completed?.seq);
    expect(ledger?.state).toBe('ready');
  });
});


function durableLine(
  sessionId: string,
  entry: Record<string, unknown>,
  createdAt = 9_000,
  nativeSessionId = '',
): AppendLineInput {
  return {
    sessionId,
    nativeSessionId,
    provider: 'anthropic',
    entry: {
      ...entry,
      timestamp: new Date(createdAt).toISOString(),
    } as AppendLineInput['entry'],
    createdAt,
  };
}

async function appendClaudeCompaction(
  db: DaemonDatabase,
  sessionId: string,
  summary: string,
  after: readonly Record<string, unknown>[] = [],
): Promise<void> {
  const events = new EventRepository(db);
  events.appendLines([
    durableLine(
      sessionId,
      { type: 'system', uuid: `compact-boundary-${sessionId}`, subtype: 'compact_boundary' },
      9_001,
    ),
    durableLine(
      sessionId,
      {
        type: 'user',
        uuid: `compact-summary-${sessionId}`,
        isCompactSummary: true,
        message: { role: 'user', content: summary },
      },
      9_002,
    ),
    ...after.map((entry, index) => durableLine(sessionId, entry, 9_003 + index)),
  ]);
}

async function appendCodexCompaction(
  db: DaemonDatabase,
  sessionId: string,
  summary: string | undefined,
  after: readonly Record<string, unknown>[] = [],
): Promise<void> {
  const events = new EventRepository(db);
  events.appendLines([
    durableLine(
      sessionId,
      {
        type: 'system',
        uuid: `context-compaction-${sessionId}`,
        subtype: 'context_compaction',
        ...(summary === undefined ? {} : { summary }),
      },
      9_101,
    ),
    ...after.map((entry, index) => durableLine(sessionId, entry, 9_102 + index)),
  ]);
}

function postCompactUser(uuid: string, text: string): Record<string, unknown> {
  return { type: 'user', uuid, message: { role: 'user', content: text } };
}

describe('[session-chat/handoff-after-compact] 压缩后的上下文重建', () => {
  it('Claude 切换后只播种摘要与压缩后消息，不带压缩前原文', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha-before-compact');
    await waitIdle(manager, session.id);

    await appendClaudeCompaction(db, session.id, 'Summary of alpha work.', [
      postCompactUser('u-after', 'gamma-after-compact'),
    ]);
    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-2', 'beta');
    await waitIdle(manager, session.id);

    const switched = adapter('native-b');
    const context = switched.inputs[0]?.context;
    expect(context?.mode).toBe('seed');
    const serialized = JSON.stringify(context?.entries);
    expect(serialized).toContain('Summary of alpha work.');
    expect(serialized).toContain('gamma-after-compact');
    expect(serialized).not.toContain('alpha-before-compact');
    expect(context?.entries[0]).toMatchObject({ type: 'summary', text: 'Summary of alpha work.' });
    expect(switched.inputs[0]?.input).toBe('beta');
    const durable = JSON.stringify(
      manager.listEvents(session.id, { afterSeq: 0, limit: 10_000 }).events,
    );
    expect(durable).toContain('alpha-before-compact');
    expect(durable).toContain('gamma-after-compact');
  });

  it('Codex 无摘要标记时用占位说明且只带压缩后消息', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha-before-compact');
    await waitIdle(manager, session.id);

    await appendCodexCompaction(db, session.id, undefined, [
      postCompactUser('u-after', 'gamma-after-compact'),
    ]);
    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-2', 'beta');
    await waitIdle(manager, session.id);

    const switched = adapter('native-b');
    const entries = switched.inputs[0]?.context?.entries ?? [];
    expect(entries[0]).toMatchObject({ type: 'note' });
    const serialized = JSON.stringify(entries);
    expect(serialized).toContain('summary is not available');
    expect(serialized).toContain('gamma-after-compact');
    expect(serialized).not.toContain('alpha-before-compact');
  });

  it('Codex 带 rollout 摘要时使用真实摘要', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha-before-compact');
    await waitIdle(manager, session.id);

    await appendCodexCompaction(db, session.id, 'Codex rollout summary.', [
      postCompactUser('u-after', 'gamma-after-compact'),
    ]);
    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-2', 'beta');
    await waitIdle(manager, session.id);

    const entries = adapter('native-b').inputs[0]?.context?.entries ?? [];
    expect(entries[0]).toEqual({ type: 'summary', text: 'Codex rollout summary.' });
    expect(JSON.stringify(entries)).not.toContain('alpha-before-compact');
  });

  it('只有摘要没有压缩后消息时仍播种', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha-before-compact');
    await waitIdle(manager, session.id);

    await appendClaudeCompaction(db, session.id, 'Only summary.');
    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-2', 'beta');
    await waitIdle(manager, session.id);

    const context = adapter('native-b').inputs[0]?.context;
    expect(context?.mode).toBe('seed');
    expect(context?.entries[0]).toEqual({ type: 'summary', text: 'Only summary.' });
    expect(JSON.stringify(context?.entries)).not.toContain('alpha-before-compact');
  });

  it('文本 handoff 同样尊重压缩边界', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha-before-compact');
    await waitIdle(manager, session.id);

    await appendClaudeCompaction(db, session.id, 'Summary of alpha work.', [
      postCompactUser('u-after', 'gamma-after-compact'),
    ]);
    await manager.setSessionAgent(session.id, 'native-text');
    await manager.startTurn(session.id, 'c-2', 'beta');
    await waitIdle(manager, session.id);

    const text = adapter('native-text').inputs[0]?.input ?? '';
    expect(text).toContain('[Compacted conversation summary]');
    expect(text).toContain('Summary of alpha work.');
    expect(text).toContain('gamma-after-compact');
    expect(text).not.toContain('alpha-before-compact');
    expect(text).toContain('beta');
  });

  it('无压缩标记时仍移交完整历史', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-a');
    await manager.startTurn(session.id, 'c-1', 'alpha');
    await waitIdle(manager, session.id);

    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-2', 'beta');
    await waitIdle(manager, session.id);

    const serialized = JSON.stringify(adapter('native-b').inputs[0]?.context?.entries);
    expect(serialized).toContain('alpha');
  });
});

describe('[session-chat/handoff-after-auto-compact] 自动压缩后的上下文重建', () => {
  it('同一 turn 中间的自动压缩标记落库后，切换 Agent 只投递摘要与该标记之后的输出', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-auto');
    await manager.startTurn(session.id, 'c-1', 'alpha-before-compact');
    await waitIdle(manager, session.id);

    const events = manager.listEvents(session.id, { afterSeq: 0, limit: 1_000 }).events;
    const lineEntries = events
      .filter((event) => event.rowKind === 'line')
      .map((event) => event.payload as Record<string, unknown>);
    const markerIndex = lineEntries.findIndex(
      (entry) => entry.subtype === 'context_compaction',
    );
    expect(markerIndex).toBeGreaterThan(-1);
    expect(lineEntries[markerIndex]).toMatchObject({ summary: 'Auto compaction summary.' });
    expect(JSON.stringify(lineEntries.slice(0, markerIndex))).toContain(
      'before-compaction-output',
    );
    expect(JSON.stringify(lineEntries.slice(markerIndex + 1))).toContain(
      'after-compaction-output',
    );
    expect(
      events.some(
        (event) => event.rowKind === 'daemon' && event.type === 'context_compaction',
      ),
    ).toBe(false);

    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-2', 'beta');
    await waitIdle(manager, session.id);

    const context = adapter('native-b').inputs[0]?.context;
    expect(context?.mode).toBe('seed');
    const entries = context?.entries ?? [];
    expect(entries[0]).toEqual({ type: 'summary', text: 'Auto compaction summary.' });
    const serialized = JSON.stringify(entries);
    expect(serialized).toContain('after-compaction-output');
    expect(serialized).not.toContain('before-compaction-output');
    expect(serialized).not.toContain('alpha-before-compact');

    const durable = JSON.stringify(
      manager.listEvents(session.id, { afterSeq: 0, limit: 10_000 }).events,
    );
    expect(durable).toContain('alpha-before-compact');
    expect(durable).toContain('before-compaction-output');
    expect(durable).toContain('after-compaction-output');
  });

  it('[session-chat/handoff-after-auto-compact-no-summary] 自动压缩无摘要时用占位说明且只带标记之后的输出', async () => {
    const { db, home } = await tempDbAndHome();
    const manager = await makeManager(db, home);
    const session = await manager.createSession('native-auto-nosummary');
    await manager.startTurn(session.id, 'c-1', 'alpha-before-compact');
    await waitIdle(manager, session.id);

    await manager.setSessionAgent(session.id, 'native-b');
    await manager.startTurn(session.id, 'c-2', 'beta');
    await waitIdle(manager, session.id);

    const context = adapter('native-b').inputs[0]?.context;
    expect(context?.mode).toBe('seed');
    const entries = context?.entries ?? [];
    expect(entries[0]).toMatchObject({ type: 'note' });
    const serialized = JSON.stringify(entries);
    expect(serialized).toContain('summary is not available');
    expect(serialized).toContain('after-compaction-output');
    expect(serialized).not.toContain('before-compaction-output');
    expect(serialized).not.toContain('alpha-before-compact');
  });
});
