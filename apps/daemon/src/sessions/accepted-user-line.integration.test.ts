import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import { buildDurableTranscript, type TranscriptLine } from '@agentgo/core/transcript';
import type {
  AgentDescriptor,
  AgentEvent,
  AgentHealth,
  EffortLevel,
  ModelRef,
  NativeContextCapabilities,
  NativeContextRef,
  NativeTranscriptFile,
  OpenSessionInput,
  ProviderAdapter,
  SwitchResult,
  TranscriptSource,
  TurnInput,
} from '@agentgo/provider';
import { ProviderRegistry } from '@agentgo/provider';
import { closeDatabase, EventRepository, openDatabaseAt } from '../store/index.js';
import type { DaemonDatabase } from '../store/index.js';
import { SessionManager } from './index.js';
import { acceptedUserLineUuid } from './accepted-user-line.js';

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

class NativeTailAdapter implements ProviderAdapter {
  private openInput: OpenSessionInput | undefined;

  constructor(
    readonly id: string,
    private readonly file: string,
    private readonly sinkEntries: readonly TranscriptLine[] | undefined = undefined,
  ) {}

  describe(): AgentDescriptor {
    return {
      id: this.id,
      name: this.id,
      version: '0.1.0',
      provider: 'anthropic',
      inboundProtocol: 'anthropic_messages',
      switchMode: 'perTurn',
      capabilities: { toolCalling: true, vision: false, reasoning: false, modelSwitch: true },
      nativeContext: NATIVE_CAPABILITIES,
    };
  }

  transcriptSource(): TranscriptSource {
    return 'native-tail';
  }

  nativeContextCapabilities(): NativeContextCapabilities {
    return NATIVE_CAPABILITIES;
  }

  nativeTranscriptFiles(): NativeTranscriptFile[] {
    return [{ path: this.file, nativeSessionId: 'native-1', provider: 'anthropic' }];
  }

  async openSession(input: OpenSessionInput): Promise<void> {
    this.openInput = input;
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    if (this.sinkEntries !== undefined) {
      this.appendSinkEntries(input.turnId, this.sinkEntries);
    }
    const ref: NativeContextRef = {
      logicalSessionId: input.sessionId,
      agentId: input.agentId,
      route: 'native',
      nativeSessionId: 'native-1',
      kind: 'claude-jsonl',
      workspacePath: '/tmp/native-work',
      coveredThroughSeq: input.nativeContext?.coveredThroughSeq ?? 0,
    };
    const action = input.nativeContext === undefined ? 'bound' : 'resumed';
    yield { type: 'native_context', action, ref };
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

  /** Simulate a native tail flush that happens outside an active turn. */
  appendSinkEntries(turnId: string, entries: readonly TranscriptLine[]): void {
    this.openInput?.transcriptSink?.append(
      entries.map((entry) => ({
        nativeSessionId: 'native-1',
        provider: 'anthropic',
        turnId,
        entry,
      })),
    );
  }
}

async function setup(
  nativeLines: string,
  sinkEntries?: readonly TranscriptLine[],
): Promise<{
  manager: SessionManager;
  db: DaemonDatabase;
  adapter: () => NativeTailAdapter | undefined;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-accepted-'));
  dirs.push(dir);
  const file = join(dir, 'native.jsonl');
  await writeFile(file, nativeLines);
  const db = openDatabaseAt(join(dir, 'state.db'));
  dbs.push(db);
  const registry = new ProviderRegistry();
  let instance: NativeTailAdapter | undefined;
  registry.register(new NativeTailAdapter('native-tail', file).describe(), () => {
    instance = new NativeTailAdapter('native-tail', file, sinkEntries);
    return instance;
  });
  const manager = new SessionManager({
    home: dir,
    db,
    registry,
    vault: new MemoryVault(),
  });
  managers.push(manager);
  return { manager, db, adapter: () => instance };
}

async function waitIdle(manager: SessionManager, sessionId: string): Promise<void> {
  for (let index = 0; index < 1_000; index += 1) {
    if (manager.getSession(sessionId).status === 'completed') return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('session did not become idle');
}

function nativeLine(type: string, uuid: string, content: unknown): string {
  return JSON.stringify({ type, uuid, message: { role: type, content } });
}

describe('[events/accepted-user-row-native-tail] native-tail 接受即落用户行', () => {
  it('写入 accepted 行并丢弃重复的原生 prompt', async () => {
    const { manager, db } = await setup(
      [
        nativeLine('user', 'native-u1', 'hello'),
        nativeLine('assistant', 'native-a1', [{ type: 'text', text: 'reply' }]),
      ].join('\n') + '\n',
    );
    const session = await manager.createSession('native-tail');
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');

    const events = new EventRepository(db);
    const atStart = events.readAfter(session.id, 0);
    const started = atStart.find(
      (event) => event.rowKind === 'daemon' && event.type === 'turn.started' && event.turnId === turn.id,
    );
    const accepted = atStart.find(
      (event) => event.rowKind === 'line' && event.uuid === acceptedUserLineUuid(turn.id),
    );
    expect(started).toBeDefined();
    expect(accepted).toBeDefined();
    expect((accepted?.seq ?? 0) > (started?.seq ?? 0)).toBe(true);
    expect(accepted?.payload).toMatchObject({
      type: 'user',
      message: { role: 'user', content: 'hello' },
    });

    await waitIdle(manager, session.id);
    const after = events.readAfter(session.id, 0);
    const rawUsers = after.filter(
      (event) => event.rowKind === 'line' && event.type === 'user' && event.turnId === turn.id,
    );
    expect(rawUsers).toHaveLength(1);
    expect(rawUsers[0]?.uuid).toBe(acceptedUserLineUuid(turn.id));

    const projected = buildDurableTranscript(after);
    const users = projected.filter((item) => item.type === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ type: 'user', text: 'hello', turnId: turn.id });
    expect(
      projected.some((item) => item.type === 'agentMessage' && item.text === 'reply'),
    ).toBe(true);
  });

  it('同样丢弃 transcript sink 中的重复 prompt', async () => {
    const { manager, db } = await setup('', [
      { type: 'user', uuid: 'sink-u1', message: { role: 'user', content: 'hello' } },
      {
        type: 'assistant',
        uuid: 'sink-a1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
      },
    ]);
    const session = await manager.createSession('native-tail');
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
    await waitIdle(manager, session.id);

    const events = new EventRepository(db);
    const rows = events.readAfter(session.id, 0);
    const users = rows.filter(
      (event) => event.rowKind === 'line' && event.type === 'user' && event.turnId === turn.id,
    );
    expect(users).toHaveLength(1);
    expect(users[0]?.uuid).toBe(acceptedUserLineUuid(turn.id));
    expect(rows.some((event) => event.uuid === 'sink-a1')).toBe(true);
  });

  it('续跑 turn 的合成 prompt 在 turn 结束后同步也不落库', async () => {
    const synthetic = 'Continue the current task with the new settings.';
    const { manager, db, adapter } = await setup('');
    const session = await manager.createSession('native-tail');
    await manager.startTurn(session.id, 'c-1', 'hello');
    await waitIdle(manager, session.id);

    const { turn } = await manager.startTurn(
      session.id,
      'restart-c-1-t-2',
      synthetic,
      undefined,
      undefined,
      [],
      { continuation: true },
    );
    await waitIdle(manager, session.id);

    // The native tail can flush the CLI's own prompt line after the turn has
    // finalized. The synthetic continuation prompt must still never become a
    // durable user row, while provider output is still mirrored.
    adapter()?.appendSinkEntries(turn.id, [
      {
        type: 'user',
        uuid: 'sink-continuation-prompt',
        message: { role: 'user', content: synthetic },
      },
      {
        type: 'assistant',
        uuid: 'sink-continuation-reply',
        message: { role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
      },
    ]);

    const rows = new EventRepository(db).readAfter(session.id, 0);
    const userLines = rows.filter(
      (event) =>
        event.rowKind === 'line' && event.type === 'user' && event.turnId === turn.id,
    );
    expect(userLines).toHaveLength(0);
    expect(rows.some((event) => event.uuid === 'sink-continuation-reply')).toBe(true);
    const projected = buildDurableTranscript(rows);
    expect(
      projected.filter((item) => item.type === 'user' && item.turnId === turn.id),
    ).toHaveLength(0);
  });
});
