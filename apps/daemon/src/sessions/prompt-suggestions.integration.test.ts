import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import type { LiveEventEnvelope } from '@agentgo/core/events';
import {
  AsyncQueue,
  ProviderRegistry,
  type AgentDescriptor,
  type AgentEvent,
  type AgentHealth,
  type OpenSessionInput,
  type ProviderAdapter,
  type SwitchResult,
  type TranscriptSource,
  type TurnInput,
} from '@agentgo/provider';
import type { ModelGateway } from '@agentgo/llm/gateway';
import {
  closeDatabase,
  EventRepository,
  openDatabaseAt,
  PromptSuggestionRepository,
} from '../store/index.js';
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

class SuggestionAdapter implements ProviderAdapter {
  private queue = new AsyncQueue<AgentEvent>();
  private readonly inputs: TurnInput[] = [];

  constructor(
    private readonly id = 'suggest-agent',
    private readonly gatewayRouting = false,
  ) {}

  describe(): AgentDescriptor {
    return {
      id: this.id,
      name: this.id,
      version: '0.1.0',
      provider: this.gatewayRouting ? 'anthropic' : 'fake',
      inboundProtocol: this.gatewayRouting ? 'anthropic_messages' : 'fake_jsonl',
      ...(this.gatewayRouting ? { gatewayRouting: true } : {}),
      switchMode: 'perTurn',
      capabilities: {
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
      },
    };
  }

  transcriptSource(): TranscriptSource {
    return 'daemon-synthesis';
  }

  async openSession(_input: OpenSessionInput): Promise<void> {}
  async flushNative(): Promise<void> {}

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    this.inputs.push(input);
    this.queue = new AsyncQueue<AgentEvent>();
    for await (const event of this.queue) {
      yield event;
      if (event.type === 'completed' || event.type === 'error') return;
    }
  }

  complete(): void {
    this.queue.push({ type: 'completed', text: 'done' });
  }

  suggest(text: string): void {
    this.inputs[this.inputs.length - 1]?.onPromptSuggestion?.(text);
  }

  suggestFor(index: number, text: string): void {
    this.inputs[index]?.onPromptSuggestion?.(text);
  }

  async respondPermission(): Promise<void> {}
  async interrupt(): Promise<void> {
    this.queue.push({ type: 'error', message: 'canceled', code: 'canceled' });
  }
  async close(): Promise<void> {
    this.queue.end();
  }
  async switchModel(): Promise<SwitchResult> {
    return { ok: true };
  }
  async health(): Promise<AgentHealth> {
    return { ok: true };
  }
}

async function setup(
  adapter = new SuggestionAdapter(),
): Promise<{
  manager: SessionManager;
  db: DaemonDatabase;
  adapter: SuggestionAdapter;
  home: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-suggestion-'));
  dirs.push(dir);
  const db = openDatabaseAt(join(dir, 'state.db'));
  dbs.push(db);
  const registry = new ProviderRegistry();
  registry.register(adapter.describe(), () => adapter);
  const manager = new SessionManager({ home: dir, db, registry, vault: new MemoryVault() });
  managers.push(manager);
  return { manager, db, adapter, home: dir };
}

async function firstLiveEvent(
  manager: SessionManager,
  sessionId: string,
): Promise<LiveEventEnvelope> {
  const iterator = manager.subscribeLive(sessionId)[Symbol.asyncIterator]();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('subscribeLive timeout')), 1_000);
      }),
    ]);
    if (result.done === true || result.value === undefined) {
      throw new Error('subscribeLive ended without an event');
    }
    return result.value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await iterator.return?.();
  }
}

async function reopenManager(home: string): Promise<{
  manager: SessionManager;
  db: DaemonDatabase;
  adapter: SuggestionAdapter;
}> {
  const adapter = new SuggestionAdapter();
  const registry = new ProviderRegistry();
  registry.register(adapter.describe(), () => adapter);
  const db = openDatabaseAt(join(home, 'state.db'));
  dbs.push(db);
  const manager = new SessionManager({ home, db, registry, vault: new MemoryVault() });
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

describe('[prompt-suggestions/live-event-ephemeral] 瞬态输入建议', () => {
  it('完成后发布 live 事件且不写 durable 事件', async () => {
    const { manager, db, adapter } = await setup();
    const session = await manager.createSession('suggest-agent');
    const live: LiveEventEnvelope[] = [];
    const stop = manager.observeLive(session.id, (event) => live.push(event));
    try {
      const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
      adapter.complete();
      await waitFor(
        () => manager.getSession(session.id).status === 'completed',
        'session did not become idle',
      );

      adapter.suggest('  Run   the\ntests  ');
      const suggestion = live.find((event) => event.type === 'session.prompt_suggestion');
      expect(suggestion).toBeDefined();
      expect(suggestion?.turnId).toBe(turn.id);
      expect(suggestion?.payload).toEqual({ turnId: turn.id, suggestion: 'Run the tests' });

      const durable = new EventRepository(db).readAfter(session.id, 0);
      expect(durable.some((event) => event.type === 'session.prompt_suggestion')).toBe(false);
      expect(new PromptSuggestionRepository(db).get(session.id)).toEqual({
        sessionId: session.id,
        turnId: turn.id,
        suggestion: 'Run the tests',
        createdAt: expect.any(Number),
      });

      const replay = await firstLiveEvent(manager, session.id);
      expect(replay.type).toBe('session.prompt_suggestion');
      expect(replay.turnId).toBe(turn.id);
      expect(replay.payload).toEqual({ turnId: turn.id, suggestion: 'Run the tests' });
    } finally {
      stop();
    }
  });
});

describe('[prompt-suggestions/reopen-restores] 重新打开会话与 Daemon 重启后恢复建议', () => {
  it('重启后新订阅仍收到建议，新 turn 开始后清除且不再恢复', async () => {
    const { manager, db, adapter, home } = await setup();
    const session = await manager.createSession('suggest-agent');
    const { turn } = await manager.startTurn(session.id, 'c-1', 'hello');
    adapter.complete();
    await waitFor(
      () => manager.getSession(session.id).status === 'completed',
      'first turn did not finish',
    );
    adapter.suggest('保留的建议');
    expect(new PromptSuggestionRepository(db).get(session.id)?.suggestion).toBe('保留的建议');

    await manager.shutdown();
    managers.splice(managers.indexOf(manager), 1);
    closeDatabase(db);
    dbs.splice(dbs.indexOf(db), 1);

    const restarted = await reopenManager(home);
    const replay = await firstLiveEvent(restarted.manager, session.id);
    expect(replay.type).toBe('session.prompt_suggestion');
    expect(replay.payload).toEqual({ turnId: turn.id, suggestion: '保留的建议' });

    await restarted.manager.startTurn(session.id, 'c-2', 'next');
    await waitFor(
      () => new PromptSuggestionRepository(restarted.db).get(session.id) === null,
      'new turn did not clear the stored suggestion',
    );
    restarted.adapter.complete();
    await waitFor(
      () => restarted.manager.getSession(session.id).status === 'completed',
      'second turn did not finish',
    );
    expect(restarted.manager.promptSuggestionSnapshot(session.id)).toBeUndefined();

    restarted.adapter.suggest('第二条建议');
    expect(new PromptSuggestionRepository(restarted.db).get(session.id)?.suggestion).toBe(
      '第二条建议',
    );
    await restarted.manager.deleteSession(session.id);
    expect(new PromptSuggestionRepository(restarted.db).get(session.id)).toBeNull();
  });
});

describe('[prompt-suggestions/stale-dropped] 过期建议被丢弃', () => {
  it('迟到的旧 turn 建议被丢弃', async () => {
    const { manager, adapter } = await setup();
    const session = await manager.createSession('suggest-agent');
    const live: LiveEventEnvelope[] = [];
    const stop = manager.observeLive(session.id, (event) => live.push(event));
    try {
      await manager.startTurn(session.id, 'c-1', 'hello');
      adapter.complete();
      await waitFor(
        () => manager.getSession(session.id).status === 'completed',
        'first turn did not finish',
      );

      await manager.startTurn(session.id, 'c-2', 'again');
      adapter.complete();
      await waitFor(
        () => manager.getSession(session.id).status === 'completed',
        'second turn did not finish',
      );

      // The first turn's callback fires after a second turn has completed.
      adapter.suggestFor(0, 'stale');
      expect(live.some((event) => event.type === 'session.prompt_suggestion')).toBe(false);
    } finally {
      stop();
    }
  });
});


describe('[prompt-suggestions/gateway-suggestion] 网关路由建议期间保留 turn 令牌', () => {
  it('回合完成不立即撤销网关令牌，建议到达后才释放', async () => {
    const adapter = new SuggestionAdapter('claude', true);
    const { manager } = await setup(adapter);
    const gateway = {
      url: 'http://127.0.0.1:1',
      port: 1,
      registerTurn: vi.fn(),
      revokeTurn: vi.fn(),
      revokeSession: vi.fn(),
      close: vi.fn(async () => undefined),
    } satisfies ModelGateway;
    manager.attachGateway(gateway);
    const provider = await manager.providers.upsert({
      name: 'Gateway Provider',
      apiKey: 'secret',
      endpoints: [{ protocol: 'anthropic_messages', baseUrl: 'https://example.invalid' }],
      models: [{ modelId: 'gateway-model' }],
    });

    const session = await manager.createSession(
      'claude',
      { providerId: provider.providerId, modelId: 'gateway-model' },
      'medium',
    );
    const live: LiveEventEnvelope[] = [];
    const stop = manager.observeLive(session.id, (event) => live.push(event));
    try {
      const { turn, resolution } = await manager.startTurn(session.id, 'c-1', 'hello');
      expect(resolution.snapshot.route).toBe('gateway');
      adapter.complete();
      await waitFor(
        () => manager.getSession(session.id).status === 'completed',
        'session did not become idle',
      );
      expect(gateway.revokeTurn).not.toHaveBeenCalled();

      adapter.suggest('继续');
      expect(gateway.revokeTurn).toHaveBeenCalledWith(turn.id);
      expect(live.some((event) => event.type === 'session.prompt_suggestion')).toBe(true);
    } finally {
      stop();
    }
  });
});
