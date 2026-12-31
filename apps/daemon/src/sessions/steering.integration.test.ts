import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import { steeredUserLineUuid, type TranscriptLine } from '@agentgo/core/transcript';
import {
  AsyncQueue,
  ProviderRegistry,
  type AgentDescriptor,
  type AgentEvent,
  type AgentHealth,
  type EffortLevel,
  type ModelRef,
  type OpenSessionInput,
  type ProviderAdapter,
  type SteerTurnInput,
  type SwitchResult,
  type TranscriptSource,
  type TurnInput,
} from '@agentgo/provider';
import { closeDatabase, EventRepository, openDatabaseAt } from '../store/index.js';
import type { DaemonDatabase } from '../store/index.js';
import { SessionManager } from './index.js';

const dirs: string[] = [];
const dbs: DaemonDatabase[] = [];
const managers: SessionManager[] = [];

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
  for (const db of dbs.splice(0)) closeDatabase(db);
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

class SteeringAdapter implements ProviderAdapter {
  readonly inputs: TurnInput[] = [];
  readonly steerCalls: SteerTurnInput[] = [];
  failSteer = false;
  private queue = new AsyncQueue<AgentEvent>();

  constructor(
    readonly id: string,
    private readonly steering: boolean,
  ) {}

  describe(): AgentDescriptor {
    return {
      id: this.id,
      name: this.id,
      version: '0.1.0',
      provider: 'fake',
      inboundProtocol: 'fake_jsonl',
      switchMode: 'perTurn',
      capabilities: {
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
        ...(this.steering ? { steering: true } : {}),
      },
    };
  }

  transcriptSource(): TranscriptSource {
    return 'daemon-synthesis';
  }

  async openSession(_input: OpenSessionInput): Promise<void> {}

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    this.inputs.push(input);
    this.queue = new AsyncQueue<AgentEvent>();
    const queue = this.queue;
    for await (const event of queue) {
      yield event;
      if (event.type === 'completed' || event.type === 'error') return;
    }
  }

  async steer(input: SteerTurnInput): Promise<void> {
    if (!this.steering) throw new Error('steering is not supported');
    if (this.failSteer) throw new Error('no active turn to steer');
    this.steerCalls.push(input);
  }

  emit(event: AgentEvent): void {
    this.queue.push(event);
  }

  complete(text = 'done'): void {
    this.queue.push({ type: 'completed', text });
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
  adapter: SteeringAdapter;
}

async function setup(steering = true): Promise<SetupResult> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-steering-'));
  dirs.push(dir);
  const db = openDatabaseAt(join(dir, 'state.db'));
  dbs.push(db);
  const adapter = new SteeringAdapter('steer-agent', steering);
  const registry = new ProviderRegistry();
  registry.register(adapter.describe(), () => adapter);
  const manager = new SessionManager({ home: dir, db, registry, vault: new MemoryVault() });
  managers.push(manager);
  return { manager, db, adapter };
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

function steeringRows(db: DaemonDatabase, sessionId: string, turnId: string) {
  return new EventRepository(db)
    .readAfter(sessionId, 0)
    .filter(
      (event): event is typeof event & { payload: TranscriptLine } =>
        event.rowKind === 'line' &&
        event.type === 'user' &&
        event.turnId === turnId &&
        typeof event.payload === 'object' &&
        event.payload !== null &&
        'agentgoClientMessageId' in event.payload,
    );
}

describe('[session-chat/steer-running-turn] 运行中注入消息', () => {
  it('把消息投递给当前 turn 并写入 durable 用户行', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('steer-agent');
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    const result = await manager.steerTurn(session.id, 'client-message-1', 'keep going');

    expect(result.turnId).toBe(turn.id);
    expect(result.messageId).toBe(steeredUserLineUuid('client-message-1'));
    expect(adapter.steerCalls).toEqual([
      {
        sessionId: session.id,
        turnId: turn.id,
        clientMessageId: 'client-message-1',
        input: 'keep going',
      },
    ]);
    expect(manager.getSession(session.id).status).toBe('running');

    const rows = steeringRows(db, session.id, turn.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.uuid).toBe(steeredUserLineUuid('client-message-1'));
    expect(rows[0]?.payload).toMatchObject({
      type: 'user',
      agentgoClientMessageId: 'client-message-1',
      message: { role: 'user', content: 'keep going' },
    });

    adapter.complete();
    await waitIdle(manager, session.id);
  });

  it('[session-chat/steer-client-message-idempotent] 相同消息标识只投递一次', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('steer-agent');
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    const first = await manager.steerTurn(session.id, 'same-id', 'one');
    const second = await manager.steerTurn(session.id, 'same-id', 'one');

    expect(second).toEqual(first);
    expect(adapter.steerCalls).toHaveLength(1);
    expect(steeringRows(db, session.id, turn.id)).toHaveLength(1);

    adapter.complete();
    await waitIdle(manager, session.id);
  });

  it('[session-chat/steer-pending-turn] 权限等待中可注入且权限保持', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('steer-agent');
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    adapter.emit({
      type: 'permission_request',
      requestId: 'permission-1',
      kind: 'tool',
      detail: 'Write file',
    });
    await waitFor(
      () => manager.getSession(session.id).status === 'pending',
      'session did not become pending',
    );

    const result = await manager.steerTurn(session.id, 'pending-id', 'answer while pending');
    expect(result.turnId).toBe(turn.id);
    expect(manager.getSession(session.id).status).toBe('pending');
    expect(steeringRows(db, session.id, turn.id)).toHaveLength(1);

    await manager.interruptTurn(session.id);
    await waitIdle(manager, session.id);
  });
});

describe('[events/steered-user-row-order] 注入行保持顺序', () => {
  it('注入行位于此前 assistant 行之后、后续 assistant 行之前', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('steer-agent');
    const live: Array<{ type: string; payload: unknown }> = [];
    manager.observeLive(session.id, (event) =>
      live.push({ type: event.type, payload: event.payload }),
    );
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    adapter.emit({ type: 'delta', text: 'first', itemId: 'item-1' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await manager.steerTurn(session.id, 'ordered-id', 'interject');
    adapter.emit({ type: 'delta', text: 'second', itemId: 'item-2' });
    adapter.complete();
    await waitIdle(manager, session.id);

    const deltas = live
      .filter((event) => event.type === 'turn.delta')
      .map((event) => event.payload as { itemId: string; text: string });
    expect(deltas).toEqual([
      expect.objectContaining({ itemId: 'item-1', text: 'first' }),
      expect.objectContaining({ itemId: 'item-2', text: 'second' }),
    ]);

    const rows = new EventRepository(db)
      .readAfter(session.id, 0)
      .filter((event) => event.rowKind === 'line' && event.turnId === turn.id);
    const steeredIndex = rows.findIndex(
      (event) => event.uuid === steeredUserLineUuid('ordered-id'),
    );
    const firstIndex = rows.findIndex(
      (event) =>
        event.type === 'assistant' &&
        JSON.stringify(event.payload).includes('first'),
    );
    const secondIndex = rows.findIndex(
      (event) =>
        event.type === 'assistant' &&
        JSON.stringify(event.payload).includes('second'),
    );
    expect(firstIndex).toBeGreaterThanOrEqual(0);
    expect(steeredIndex).toBeGreaterThan(firstIndex);
    expect(secondIndex).toBeGreaterThan(steeredIndex);
  });
});

describe('[session-chat/steer-rejected] 拒绝路径', () => {
  it('[session-chat/steer-not-delivered] provider 拒绝投递时不写行', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('steer-agent');
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    adapter.failSteer = true;
    await expect(manager.steerTurn(session.id, 'id-1', 'hello')).rejects.toMatchObject({
      code: 'failed_precondition',
      message: 'steering_not_delivered',
    });
    expect(adapter.steerCalls).toHaveLength(0);
    expect(steeringRows(db, session.id, turn.id)).toHaveLength(0);

    adapter.complete();
    await waitIdle(manager, session.id);
  });

  it('[session-chat/steer-no-active-turn] 无 active turn 拒绝且不写行', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('steer-agent');

    await expect(manager.steerTurn(session.id, 'id-1', 'hello')).rejects.toMatchObject({
      code: 'failed_precondition',
      message: 'no_active_turn',
    });
    expect(adapter.steerCalls).toHaveLength(0);
    expect(
      new EventRepository(db)
        .readAfter(session.id, 0)
        .filter((event) => event.rowKind === 'line'),
    ).toHaveLength(0);
  });

  it('[session-chat/steer-unsupported-agent] Agent 不支持时拒绝且不投递', async () => {
    const { manager, db, adapter } = await setup(false);
    const session = await manager.createSession('steer-agent');
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    await expect(manager.steerTurn(session.id, 'id-1', 'hello')).rejects.toMatchObject({
      code: 'failed_precondition',
      message: 'steering_unsupported',
    });
    expect(adapter.steerCalls).toHaveLength(0);
    expect(steeringRows(db, session.id, turn.id)).toHaveLength(0);

    adapter.complete();
    await waitIdle(manager, session.id);
  });

  it('[session-chat/steer-command-turn] 命令 turn 拒绝', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('steer-agent');
    const { turn } = await manager.startTurn(session.id, 'c-1', '/fake-command');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    await expect(manager.steerTurn(session.id, 'id-1', 'hello')).rejects.toMatchObject({
      code: 'failed_precondition',
      message: 'steering_command_turn',
    });
    expect(steeringRows(db, session.id, turn.id)).toHaveLength(0);

    adapter.complete();
    await waitIdle(manager, session.id);
  });

  it('斜杠命令输入拒绝', async () => {
    const { manager, adapter } = await setup();
    const session = await manager.createSession('steer-agent');
    await manager.startTurn(session.id, 'c-1', 'hello');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    await expect(manager.steerTurn(session.id, 'id-1', '/compact')).rejects.toMatchObject({
      code: 'failed_precondition',
      message: 'steering_command_input',
    });
    expect(adapter.steerCalls).toHaveLength(0);

    adapter.complete();
    await waitIdle(manager, session.id);
  });

  it('缺少 clientMessageId 拒绝', async () => {
    const { manager, adapter } = await setup();
    const session = await manager.createSession('steer-agent');
    await manager.startTurn(session.id, 'c-1', 'hello');
    await waitFor(() => adapter.inputs.length === 1, 'turn did not start');

    await expect(manager.steerTurn(session.id, '  ', 'hello')).rejects.toMatchObject({
      code: 'invalid_argument',
    });
    expect(adapter.steerCalls).toHaveLength(0);

    adapter.complete();
    await waitIdle(manager, session.id);
  });
});
