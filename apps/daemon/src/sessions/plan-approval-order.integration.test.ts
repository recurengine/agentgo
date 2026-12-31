import { appendFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryVault } from '@agentgo/core/testing';
import { buildDurableTranscript } from '@agentgo/core/transcript';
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
  PlanApprovalOption,
  ProviderAdapter,
  SwitchResult,
  TranscriptSource,
  TurnInput,
} from '@agentgo/provider';
import { ProviderRegistry } from '@agentgo/provider';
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

const NATIVE_CAPABILITIES: NativeContextCapabilities = {
  supported: true,
  resume: true,
  export: 'structured',
  seed: 'native-inject',
  persistentHome: true,
};

const PLAN_OPTIONS: readonly PlanApprovalOption[] = [
  { id: 'manual', kind: 'approve', targetMode: 'default' },
];

function assistantToolUse(uuid: string, id: string, name: string, input: unknown): string {
  return JSON.stringify({
    type: 'assistant',
    uuid,
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  });
}

const BASH_LINE = assistantToolUse('native-bash', 'tool-bash', 'Bash', { command: 'ls' });
const EXIT_LINE = assistantToolUse('native-exit', 'tool-exit', 'ExitPlanMode', {
  plan: '1. change code',
});

/**
 * Native-tail adapter that writes its planning output to the mirrored JSONL
 * file. `delayedExitLine` models the rare race where the ExitPlanMode line is
 * not flushed to disk before the plan approval request is handled.
 */
class PlanNativeAdapter implements ProviderAdapter {
  private decide: ((result: SwitchResult) => void) | null = null;
  private openInput: OpenSessionInput | undefined;

  constructor(
    readonly id: string,
    private readonly file: string,
    private readonly delayedExitLine: boolean,
  ) {}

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
      planApproval: { placement: 'in_turn', options: PLAN_OPTIONS },
    };
  }

  transcriptSource(): TranscriptSource {
    return 'native-tail';
  }

  nativeContextCapabilities(): NativeContextCapabilities {
    return NATIVE_CAPABILITIES;
  }

  nativeTranscriptFiles(): NativeTranscriptFile[] {
    return [{ path: this.file, nativeSessionId: 'native-plan', provider: 'anthropic' }];
  }

  async openSession(input: OpenSessionInput): Promise<void> {
    this.openInput = input;
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    const ref: NativeContextRef = {
      logicalSessionId: input.sessionId,
      agentId: input.agentId,
      route: 'native',
      nativeSessionId: 'native-plan',
      kind: 'claude-jsonl',
      workspacePath: '/tmp/plan-work',
      coveredThroughSeq: input.nativeContext?.coveredThroughSeq ?? 0,
    };
    yield {
      type: 'native_context',
      action: input.nativeContext === undefined ? 'bound' : 'resumed',
      ref,
    };
    writeFileSync(
      this.file,
      this.delayedExitLine ? `${BASH_LINE}\n` : `${BASH_LINE}\n${EXIT_LINE}\n`,
    );
    const decided = new Promise<SwitchResult>((resolve) => {
      this.decide = resolve;
    });
    yield {
      type: 'plan_approval_request',
      approvalId: 'approval-1',
      plan: '1. change code',
      options: PLAN_OPTIONS,
    };
    await decided;
    yield { type: 'completed', text: 'done' };
  }

  async respondPlanApproval(): Promise<SwitchResult> {
    if (this.delayedExitLine) {
      appendFileSync(this.file, `${EXIT_LINE}\n`);
    }
    this.decide?.({ ok: true });
    return { ok: true };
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

async function setup(delayedExitLine: boolean): Promise<{
  manager: SessionManager;
  db: DaemonDatabase;
  events: EventRepository;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-plan-order-'));
  dirs.push(dir);
  const file = join(dir, 'native.jsonl');
  const db = openDatabaseAt(join(dir, 'state.db'));
  dbs.push(db);
  const adapter = new PlanNativeAdapter('plan-native', file, delayedExitLine);
  const registry = new ProviderRegistry();
  registry.register(adapter.describe(), () => adapter);
  const manager = new SessionManager({
    home: dir,
    db,
    registry,
    vault: new MemoryVault(),
  });
  managers.push(manager);
  return { manager, db, events: new EventRepository(db) };
}

async function waitForRow(
  events: EventRepository,
  sessionId: string,
  match: (row: ReturnType<EventRepository['readAfter']>[number]) => boolean,
): Promise<ReturnType<EventRepository['readAfter']>[number]> {
  for (let index = 0; index < 1_000; index += 1) {
    const found = events.readAfter(sessionId, 0).find(match);
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('event row was not observed');
}

async function waitIdle(manager: SessionManager, sessionId: string): Promise<void> {
  for (let index = 0; index < 1_000; index += 1) {
    if (manager.getSession(sessionId).status === 'completed') return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('session did not become idle');
}

describe('[events/plan-approval-request-after-lines] 计划卡排在本轮已产生的行之后', () => {
  it('写入 requested 前先镜像原生 transcript，卡片位于工具调用之后', async () => {
    const { manager, events } = await setup(false);
    const session = await manager.createSession(
      'plan-native',
      undefined,
      undefined,
      undefined,
      'plan',
    );
    await manager.startTurn(session.id, 'plan-turn', 'make a plan');
    const requested = await waitForRow(
      events,
      session.id,
      (row) => row.rowKind === 'daemon' && row.type === 'plan.approval.requested',
    );
    const bash = await waitForRow(
      events,
      session.id,
      (row) => row.rowKind === 'line' && row.uuid === 'native-bash',
    );
    const exit = await waitForRow(
      events,
      session.id,
      (row) => row.rowKind === 'line' && row.uuid === 'native-exit',
    );
    expect(bash.seq).toBeLessThan(exit.seq);
    expect(exit.seq).toBeLessThan(requested.seq);

    const projected = buildDurableTranscript(events.readAfter(session.id, 0));
    const exitIndex = projected.findIndex(
      (item) => item.type === 'toolCall' && item.name === 'ExitPlanMode',
    );
    const cardIndex = projected.findIndex((item) => item.type === 'planApproval');
    expect(exitIndex).toBeGreaterThan(-1);
    expect(cardIndex).toBeGreaterThan(exitIndex);

    const reply = await manager.respondPlanApproval(session.id, 'approval-1', 'manual', '');
    expect(reply.accepted).toBe(true);
    await waitIdle(manager, session.id);
  });
});

describe('[events/plan-approval-anchor-exit-line] 延迟镜像时卡片重排到 ExitPlanMode 之后', () => {
  it('行晚于 requested 落库时，投影把卡片移回工具调用之后', async () => {
    const { manager, events } = await setup(true);
    const session = await manager.createSession(
      'plan-native',
      undefined,
      undefined,
      undefined,
      'plan',
    );
    await manager.startTurn(session.id, 'plan-turn-late', 'make a plan');
    const requested = await waitForRow(
      events,
      session.id,
      (row) => row.rowKind === 'daemon' && row.type === 'plan.approval.requested',
    );
    const reply = await manager.respondPlanApproval(session.id, 'approval-1', 'manual', '');
    expect(reply.accepted).toBe(true);
    await waitIdle(manager, session.id);
    const exit = await waitForRow(
      events,
      session.id,
      (row) => row.rowKind === 'line' && row.uuid === 'native-exit',
    );
    expect(requested.seq).toBeLessThan(exit.seq);

    const projected = buildDurableTranscript(events.readAfter(session.id, 0));
    const exitIndex = projected.findIndex(
      (item) => item.type === 'toolCall' && item.name === 'ExitPlanMode',
    );
    const cardIndex = projected.findIndex((item) => item.type === 'planApproval');
    expect(exitIndex).toBeGreaterThan(-1);
    expect(cardIndex).toBeGreaterThan(exitIndex);
  });
});
