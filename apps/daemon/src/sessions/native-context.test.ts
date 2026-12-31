import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentDescriptor,
  NativeContextCapabilities,
  NativeContextRef,
} from '@agentgo/provider';
import type { SessionRecord } from '../store/index.js';
import {
  EventRepository,
  NativeContextRepository,
  NativeTransferRepository,
  SessionRepository,
  closeDatabase,
  openDatabaseAt,
  type DaemonDatabase,
} from '../store/index.js';
import { NativeContextCoordinator, type NativeTurnPlan, type NativeWorker } from './native-context.js';

function planOptions(plan: NativeTurnPlan | undefined): { plan?: NativeTurnPlan } {
  return plan === undefined ? {} : { plan };
}

const databases: DaemonDatabase[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) closeDatabase(db);
});

function setup(): {
  db: DaemonDatabase;
  events: EventRepository;
  contexts: NativeContextRepository;
  transfers: NativeTransferRepository;
  session: SessionRecord;
} {
  const db = openDatabaseAt(':memory:');
  databases.push(db);
  const session: SessionRecord = {
    id: '1',
    agentId: 'agent',
    status: 'completed',
    activeTurnId: null,
    title: '',
    createdAt: 1,
    updatedAt: 1,
    lastUserMessageAt: 1,
    endedAt: null,
  };
  session.id = new SessionRepository(db).create(session);
  return {
    db,
    events: new EventRepository(db),
    contexts: new NativeContextRepository(db),
    transfers: new NativeTransferRepository(db),
    session,
  };
}

function capabilities(
  seed: NativeContextCapabilities['seed'],
  resetCommands?: readonly string[],
): NativeContextCapabilities {
  return {
    supported: true,
    resume: true,
    export: 'structured',
    seed,
    persistentHome: true,
    ...(resetCommands === undefined ? {} : { resetCommands }),
  };
}

function worker(caps: NativeContextCapabilities): NativeWorker {
  const descriptor: AgentDescriptor = {
    id: 'agent',
    name: 'Agent',
    version: '0.1.0',
    provider: 'anthropic',
    inboundProtocol: 'anthropic_messages',
    switchMode: 'perTurn',
    capabilities: { toolCalling: true, vision: false, reasoning: false, modelSwitch: true },
    nativeContext: caps,
  };
  return {
    descriptor,
    nativeContextCapabilities: () => caps,
    nativeContextStatus: () => ({ state: 'none' }),
  };
}

function coordinatorFor(
  events: EventRepository,
  contexts: NativeContextRepository,
  transfers: NativeTransferRepository,
): NativeContextCoordinator {
  return new NativeContextCoordinator({
    events,
    nativeContexts: contexts,
    transfers,
    now: () => 1_000,
    emitDurable: () => undefined,
  });
}

function transferCount(db: DaemonDatabase, sessionId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM native_transfer WHERE session_id = ?')
    .get(sessionId) as { count: number };
  return row.count;
}

function seedLedger(
  contexts: NativeContextRepository,
  agentId: string,
  input: {
    nativeSessionId: string;
    state: 'ready' | 'stale' | 'empty';
    coveredThroughSeq: number;
  },
): void {
  contexts.upsert({
    sessionId: '1',
    agentId,
    route: 'native',
    kind: 'acp-session',
    nativeSessionId: input.nativeSessionId,
    agentVersion: '',
    storageRoot: '',
    workspacePath: '/work',
    state: input.state,
    coveredThroughSeq: input.coveredThroughSeq,
    createdAt: 1,
    updatedAt: 1,
  });
}

function seedUserLine(events: EventRepository, seq: number, text: string): void {
  events.appendLines([
    {
      sessionId: '1',
      nativeSessionId: '',
      provider: 'anthropic',
      entry: {
        type: 'user',
        uuid: `u-${seq}`,
        parentUuid: null,
        timestamp: new Date(seq).toISOString(),
        message: { role: 'user', content: text },
      },
      createdAt: seq,
    },
  ]);
}

function nativeRef(nativeSessionId: string, action: 'bound' | 'resumed' = 'resumed'): {
  action: 'bound' | 'resumed';
  ref: NativeContextRef;
} {
  return {
    action,
    ref: {
      logicalSessionId: '1',
      agentId: 'agent',
      route: 'native',
      nativeSessionId,
      kind: 'acp-session',
      workspacePath: '/work',
      coveredThroughSeq: 0,
    },
  };
}

describe('[session-chat/slash-command-deferred] prompt 投递延后', () => {
  it('命令轮不建 transfer，coverage 不动，下一轮才补', () => {
    const { db, events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    seedUserLine(events, 2, 'beta');
    seedLedger(contexts, session.agentId, {
      nativeSessionId: 'native-1',
      state: 'ready',
      coveredThroughSeq: 0,
    });
    const coordinator = coordinatorFor(events, contexts, transfers);

    const plan = coordinator.prepare({
      session,
      worker: worker(capabilities('acp-prompt')),
      route: 'native',
      head: events.lastSeq('1'),
      command: { name: 'compact', lone: true },
    });

    expect(plan).toMatchObject({
      mode: 'deferred',
      delivery: 'prompt',
      ref: { nativeSessionId: 'native-1' },
      deferred: { fromSeq: 0, throughSeq: events.lastSeq('1') },
    });
    expect(plan?.transferId).toBeUndefined();
    expect(transferCount(db, '1')).toBe(0);

    coordinator.onNativeEvent(session, { type: 'native_context', ...nativeRef('native-1') });
    coordinator.onTurnFinalized(session, 'completed', planOptions(plan));

    const ledger = contexts.get({
      sessionId: '1',
      agentId: session.agentId,
      route: 'native',
    });
    expect(ledger).toMatchObject({ coveredThroughSeq: 0, state: 'ready' });
  });
});

describe('[session-chat/slash-command-out-of-band] out-of-band 命令首轮', () => {
  it('命令轮携带 bundle 与 transfer，完成后推进 coverage', () => {
    const { events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    const coordinator = coordinatorFor(events, contexts, transfers);

    const plan = coordinator.prepare({
      session,
      worker: worker(capabilities('native-inject')),
      route: 'native',
      head: events.lastSeq('1'),
      command: { name: 'init', lone: true },
    });

    expect(plan).toMatchObject({ mode: 'seed', delivery: 'out-of-band' });
    expect(plan?.context).toBeDefined();
    expect(plan?.transferId).toBeDefined();

    const transferId = plan?.transferId;
    coordinator.onNativeEvent(
      session,
      { type: 'native_context', ...nativeRef('native-new', 'bound') },
      transferId === undefined ? undefined : { transferId },
    );
    const injected = transfers.get(plan?.transferId ?? '');
    expect(injected?.status).toBe('injected');

    coordinator.onTurnFinalized(session, 'completed', planOptions(plan));
    const ledger = contexts.get({
      sessionId: '1',
      agentId: session.agentId,
      route: 'native',
    });
    expect(ledger?.coveredThroughSeq).toBe(events.lastSeq('1'));
    expect(transfers.get(plan?.transferId ?? '')?.status).toBe('committed');
  });
});

describe('[session-chat/slash-reset-completed] 重置命令', () => {
  it('completed 后推进到 head，并跟随新的 native session', () => {
    const { db, events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    seedUserLine(events, 2, 'beta');
    seedLedger(contexts, session.agentId, {
      nativeSessionId: 'native-old',
      state: 'ready',
      coveredThroughSeq: 1,
    });
    const coordinator = coordinatorFor(events, contexts, transfers);

    const plan = coordinator.prepare({
      session,
      worker: worker(capabilities('native-jsonl', ['clear'])),
      route: 'native',
      head: events.lastSeq('1'),
      command: { name: 'clear', lone: true },
    });
    expect(plan).toMatchObject({
      mode: 'reset',
      delivery: 'out-of-band',
      ref: { nativeSessionId: 'native-old' },
    });
    expect(plan?.transferId).toBeUndefined();

    coordinator.onNativeEvent(session, { type: 'native_context', ...nativeRef('native-new', 'bound') });
    const rebound = contexts.get({
      sessionId: '1',
      agentId: session.agentId,
      route: 'native',
    });
    expect(rebound).toMatchObject({ nativeSessionId: 'native-new', coveredThroughSeq: 0 });

    coordinator.onTurnFinalized(session, 'completed', planOptions(plan));
    const after = contexts.get({
      sessionId: '1',
      agentId: session.agentId,
      route: 'native',
    });
    expect(after).toMatchObject({
      nativeSessionId: 'native-new',
      coveredThroughSeq: events.lastSeq('1'),
      state: 'ready',
    });
    expect(transferCount(db, '1')).toBe(0);
  });

  it('取消的重置置 stale 且不推进 coverage', () => {
    const { events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    seedLedger(contexts, session.agentId, {
      nativeSessionId: 'native-old',
      state: 'ready',
      coveredThroughSeq: 1,
    });
    const coordinator = coordinatorFor(events, contexts, transfers);
    const plan = coordinator.prepare({
      session,
      worker: worker(capabilities('native-jsonl', ['clear'])),
      route: 'native',
      head: events.lastSeq('1'),
      command: { name: 'clear', lone: true },
    });

    coordinator.onTurnFinalized(session, 'canceled', planOptions(plan));
    const ledger = contexts.get({
      sessionId: '1',
      agentId: session.agentId,
      route: 'native',
    });
    expect(ledger).toMatchObject({ state: 'stale', coveredThroughSeq: 1 });
  });
});

describe('[session-chat/slash-command-deferred-failed] 延后轮失败', () => {
  it('置 stale，下一轮全量重建', () => {
    const { events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    seedLedger(contexts, session.agentId, {
      nativeSessionId: 'native-1',
      state: 'ready',
      coveredThroughSeq: 0,
    });
    const coordinator = coordinatorFor(events, contexts, transfers);
    const plan = coordinator.prepare({
      session,
      worker: worker(capabilities('acp-prompt')),
      route: 'native',
      head: events.lastSeq('1'),
      command: { name: 'compact', lone: true },
    });

    coordinator.onTurnFinalized(session, 'failed', { ...planOptions(plan), error: 'boom' });
    const ledger = contexts.get({
      sessionId: '1',
      agentId: session.agentId,
      route: 'native',
    });
    expect(ledger).toMatchObject({ state: 'stale', coveredThroughSeq: 0 });
  });
});

describe('[provider-adapters/native-context-reset-commands] 重置命令匹配', () => {
  it('只匹配声明的裸命令，大小写与前导斜杠不敏感', () => {
    const { events, contexts, transfers } = setup();
    const coordinator = coordinatorFor(events, contexts, transfers);
    const acp = worker(capabilities('acp-prompt', ['/Clear', 'reset']));
    expect(coordinator.isResetCommand(acp, 'clear')).toBe(true);
    expect(coordinator.isResetCommand(acp, 'reset')).toBe(true);
    expect(coordinator.isResetCommand(acp, 'compact')).toBe(false);
    expect(coordinator.isResetCommand(worker(capabilities('acp-prompt')), 'clear')).toBe(false);
  });

  it('带参数的 /clear 不按重置处理', () => {
    const { events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    seedLedger(contexts, session.agentId, {
      nativeSessionId: 'native-1',
      state: 'ready',
      coveredThroughSeq: 0,
    });
    const coordinator = coordinatorFor(events, contexts, transfers);
    const plan = coordinator.prepare({
      session,
      worker: worker(capabilities('native-jsonl', ['clear'])),
      route: 'native',
      head: events.lastSeq('1'),
      command: { name: 'clear', lone: false },
    });
    expect(plan?.mode).toBe('delta');
  });
});

describe('[session-chat/slash-command-deferred-repeat] 连续延后命令', () => {
  it('每条都无 transfer，coverage 不变；下一次普通轮才补', () => {
    const { db, events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    seedLedger(contexts, session.agentId, {
      nativeSessionId: 'native-1',
      state: 'ready',
      coveredThroughSeq: 0,
    });
    const coordinator = coordinatorFor(events, contexts, transfers);
    const acp = worker(capabilities('acp-prompt'));

    const first = coordinator.prepare({
      session,
      worker: acp,
      route: 'native',
      head: events.lastSeq('1'),
      command: { name: 'compact', lone: true },
    });
    coordinator.onNativeEvent(session, { type: 'native_context', ...nativeRef('native-1') });
    coordinator.onTurnFinalized(session, 'completed', planOptions(first));
    seedUserLine(events, 2, '/help');

    const second = coordinator.prepare({
      session,
      worker: acp,
      route: 'native',
      head: events.lastSeq('1'),
      command: { name: 'help', lone: true },
    });
    expect(second).toMatchObject({
      mode: 'deferred',
      deferred: { fromSeq: 0, throughSeq: events.lastSeq('1') },
    });
    expect(second?.transferId).toBeUndefined();

    const normal = coordinator.prepare({
      session,
      worker: acp,
      route: 'native',
      head: events.lastSeq('1'),
    });
    expect(normal).toMatchObject({ mode: 'delta', delivery: 'prompt' });
    expect(normal?.context).toBeDefined();
    expect(transferCount(db, '1')).toBe(1);
  });
});

describe('[provider-adapters/native-context-reset-commands] transfer 归属', () => {
  it('没有 transferId 的 native_context 不会误标上一轮遗留 transfer', () => {    const { events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    seedLedger(contexts, session.agentId, {
      nativeSessionId: 'native-1',
      state: 'ready',
      coveredThroughSeq: 0,
    });
    const staleTransfer = transfers.create({
      sessionId: '1',
      agentId: session.agentId,
      route: 'native',
      sourceAgentId: '',
      mode: 'delta',
      strategy: 'delta',
      fromSeq: 0,
      toSeq: 1,
      status: 'pending',
      marker: 'marker',
      seedUuids: [],
      createdAt: 1,
      completedAt: null,
    });
    const coordinator = coordinatorFor(events, contexts, transfers);

    coordinator.onNativeEvent(session, { type: 'native_context', ...nativeRef('native-1') });
    expect(transfers.get(staleTransfer)?.status).toBe('pending');
  });
});

describe('[session-chat/native-ledger-rebind] rebinding 不推进覆盖', () => {
  it('delta 轮绑定新 native session 时保留 coverage，下一轮从 0 补交', () => {
    const { events, contexts, transfers, session } = setup();
    seedUserLine(events, 1, 'alpha');
    seedUserLine(events, 2, 'beta');
    seedLedger(contexts, session.agentId, {
      nativeSessionId: 'native-old',
      state: 'ready',
      coveredThroughSeq: 1,
    });
    const coordinator = coordinatorFor(events, contexts, transfers);

    const plan = coordinator.prepare({
      session,
      worker: worker(capabilities('acp-prompt')),
      route: 'native',
      head: events.lastSeq('1'),
    });
    expect(plan).toMatchObject({ mode: 'delta', ref: { nativeSessionId: 'native-old' } });

    const transferId = plan?.transferId;
    coordinator.onNativeEvent(
      session,
      { type: 'native_context', ...nativeRef('native-new', 'bound') },
      transferId === undefined ? undefined : { transferId },
    );
    coordinator.onTurnFinalized(session, 'completed', {
      ...planOptions(plan),
      rebound: true,
    });

    const ledger = contexts.get({
      sessionId: '1',
      agentId: session.agentId,
      route: 'native',
    });
    expect(ledger).toMatchObject({ nativeSessionId: 'native-new', coveredThroughSeq: 0 });

    const next = coordinator.prepare({
      session,
      worker: worker(capabilities('acp-prompt')),
      route: 'native',
      head: events.lastSeq('1'),
    });
    expect(next).toMatchObject({
      mode: 'delta',
      ref: { nativeSessionId: 'native-new' },
    });
    expect(next?.context).toMatchObject({ fromSeq: 0 });
    expect(JSON.stringify(next?.context?.entries)).toContain('alpha');
  });
});
