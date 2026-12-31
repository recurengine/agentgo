import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type {
  AgentCommand,
  AgentCommandList,
  AgentCommandState,
} from '@agentgo/core/agent-command';
import type { TranscriptItem } from '@agentgo/core/transcript';
import type {
  AgentCommandQuery,
  AgentDescriptor,
  AgentEvent,
  AgentHealth,
  AgentSwitchTiming,
  EffortLevel,
  ModelRef,
  OpenSessionInput,
  PlanApprovalDescriptor,
  PlanApprovalOption,
  PlanContextUsage,
  ProviderAdapter,
  SteerTurnInput,
  SwitchResult,
  TurnInput,
} from '../types.js';
import type { TranscriptSource } from '../transcript-source.js';
import { AsyncQueue } from '../async-queue.js';

export interface FakeProviderAdapterOptions {
  agentId: string;
  name?: string;
  scriptPath: string;
  scenario?: string;
  env?: Record<string, string>;
  modes?: AgentDescriptor['modes'];
  readyTimeout?: number;
  interruptTimeout?: number;
  /** Explicit command catalog returned by listCommands. */
  commands?: AgentCommand[];
  commandListState?: AgentCommandState;
  commandListCode?: string;
  commandListDetail?: string;
  execModeSwitch?: AgentSwitchTiming;
  modelSwitchTiming?: AgentSwitchTiming;
  /** Keep the child alive after interrupt so a restart continuation can reuse it. */
  keepAliveOnInterrupt?: boolean;
  modeSwitchError?: string;
  modelSwitchError?: string;
  planApproval?: PlanApprovalDescriptor;
  planApprovalError?: string;
}

/** TurnInputs received by fake adapters; tests may read or reset this array. */
export const fakeAdapterInputs: TurnInput[] = [];

/** Steering calls received by fake adapters; tests may read or reset this array. */
export const fakeAdapterSteers: SteerTurnInput[] = [];

/** Mode switches received by fake adapters; tests may read or reset this array. */
export const fakeAdapterModeSwitches: string[] = [];

/** Model switches received by fake adapters; tests may read or reset this array. */
export const fakeAdapterModelSwitches: Array<{ ref: ModelRef; effort: EffortLevel }> = [];

/** Plan-approval responses received by fake adapters. */
export const fakeAdapterPlanApprovals: Array<{
  approvalId: string;
  optionId: string;
  feedback?: string;
}> = [];

interface RawMessage {
  type: string;
  text?: string;
  message?: string;
  code?: string;
  requestId?: string;
  kind?: string;
  detail?: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  requestCount?: number;
  usedTokens?: number;
  windowTokens?: number;
  id?: string;
  name?: string;
  input?: unknown;
  item?: unknown;
  itemId?: string;
  provider?: string;
  parentToolUseId?: string | null;
  mode?: string;
  source?: string;
  approvalId?: string;
  plan?: string;
  options?: unknown;
  feedback?: string;
  contextUsage?: PlanContextUsage;
}

export class FakeProviderAdapter implements ProviderAdapter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly queue = new AsyncQueue<AgentEvent>();
  private closed = false;
  private ready = false;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((error: Error) => void) | null = null;
  private commandCache: AgentCommandList | null = null;

  constructor(private readonly options: FakeProviderAdapterOptions) {}

  describe(): AgentDescriptor {
    return {
      id: this.options.agentId,
      name: this.options.name ?? this.options.agentId,
      version: '0.1.0',
      provider: 'fake',
      inboundProtocol: 'fake_jsonl',
      switchMode: 'perTurn',
      execModeSwitch: this.options.execModeSwitch ?? 'live',
      modelSwitchTiming: this.options.modelSwitchTiming ?? 'live',
      capabilities: {
        toolCalling: true,
        vision: false,
        reasoning: false,
        modelSwitch: true,
        steering: true,
      },
      ...(this.options.modes === undefined ? {} : { modes: this.options.modes }),
      gatewayRouting: false,
      ...(this.options.planApproval === undefined
        ? {}
        : { planApproval: this.options.planApproval }),
    };
  }

  transcriptSource(): TranscriptSource {
    return 'daemon-synthesis';
  }

  async openSession(input: OpenSessionInput): Promise<void> {
    if (this.child !== null) return;
    const child = spawn(process.execPath, [this.options.scriptPath], {
      cwd: input.workspacePath,
      env: {
        ...process.env,
        ...input.env,
        ...this.options.env,
        FAKE_AGENT_SCENARIO: this.options.scenario ?? 'happy',
      },
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    let buffer = '';
    const readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    const timer = setTimeout(() => {
      this.readyReject?.(new Error('fake agent did not become ready'));
      void this.close();
    }, this.options.readyTimeout ?? 5_000);
    timer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim().length > 0) this.handleRaw(JSON.parse(line) as RawMessage);
        newline = buffer.indexOf('\n');
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', () => {
      // Raw stderr never crosses the normalized event boundary.
    });
    child.on('exit', () => {
      if (!this.closed) {
        this.queue.push({ type: 'error', message: 'agent worker exited', code: 'worker_exit' });
      }
      this.queue.end();
      this.readyReject?.(new Error('agent worker exited before ready'));
    });
    child.on('error', (error) => {
      this.queue.push({ type: 'error', message: error.message, code: 'worker_error' });
      this.queue.end();
      this.readyReject?.(error);
    });

    try {
      await readyPromise;
    } finally {
      clearTimeout(timer);
      this.readyResolve = null;
      this.readyReject = null;
    }
  }

  async listCommands(input: AgentCommandQuery): Promise<AgentCommandList> {
    if (input.cachedOnly) {
      return (
        this.commandCache ?? {
          commands: [],
          state: 'unavailable',
          code: 'turn_running',
        }
      );
    }
    const scenario = this.options.scenario ?? 'happy';
    if (this.options.commands !== undefined) {
      const result: AgentCommandList = {
        commands: this.options.commands.map((command) => ({ ...command })),
        state: this.options.commandListState ?? 'ready',
        ...(this.options.commandListCode === undefined
          ? {}
          : { code: this.options.commandListCode }),
        ...(this.options.commandListDetail === undefined
          ? {}
          : { detail: this.options.commandListDetail }),
      };
      if (result.state === 'ready') this.commandCache = result;
      return result;
    }
    if (scenario === 'commands-empty') {
      const result: AgentCommandList = { commands: [], state: 'ready' };
      this.commandCache = result;
      return result;
    }
    if (scenario === 'commands-error') {
      return { commands: [], state: 'error', code: 'probe_failed' };
    }
    if (scenario === 'commands-slow') {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (scenario.startsWith('commands')) {
      const result: AgentCommandList = {
        commands: [
          {
            name: `${this.options.agentId}-review`,
            description: 'Review the current changes',
            argumentHint: '<path>',
            source: 'fake',
          },
          {
            name: `${this.options.agentId}-test`,
            description: 'Run the test suite',
            source: 'fake',
          },
        ],
        state: 'ready',
      };
      this.commandCache = result;
      return result;
    }
    return { commands: [], state: 'unsupported', code: 'commands_unsupported' };
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    if (this.child === null || !this.ready) {
      throw new Error('session is not open');
    }
    fakeAdapterInputs.push(input);
    this.send({
      type: 'start_turn',
      turnId: input.turnId,
      input: input.input,
      ...(input.mode === undefined ? {} : { mode: input.mode }),
      ...(input.freshNativeContext === true ? { freshNativeContext: true } : {}),
      ...(input.continuation === true ? { continuation: true } : {}),
    });
    for await (const event of this.queue) {
      yield event;
      if (event.type === 'completed' || event.type === 'error') return;
    }
  }

  async steer(input: SteerTurnInput): Promise<void> {
    if (this.child === null || !this.ready) throw new Error('session is not open');
    fakeAdapterSteers.push(input);
  }

  async respondPermission(requestId: string, allow: boolean): Promise<void> {
    this.send({ type: 'permission_response', requestId, allow });
  }

  async respondPlanApproval(
    approvalId: string,
    optionId: string,
    feedback?: string,
  ): Promise<SwitchResult> {
    if (this.options.planApprovalError !== undefined) {
      return { ok: false, reason: this.options.planApprovalError };
    }
    fakeAdapterPlanApprovals.push({
      approvalId,
      optionId,
      ...(feedback === undefined ? {} : { feedback }),
    });
    this.send({
      type: 'plan_approval_response',
      approvalId,
      optionId,
      ...(feedback === undefined ? {} : { feedback }),
    });
    return { ok: true };
  }

  async interrupt(): Promise<void> {
    const child = this.child;
    if (child === null) return;
    this.send({ type: 'interrupt' });
    if (this.options.keepAliveOnInterrupt === true) return;
    await this.killProcessTree(child, this.options.interruptTimeout ?? 1_000);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    this.child = null;
    if (child !== null) {
      try {
        if (child.stdin.writable) {
          child.stdin.write(`${JSON.stringify({ type: 'shutdown' })}\n`);
        }
      } catch {
        // best effort
      }
      await this.killProcessTree(child, this.options.interruptTimeout ?? 500);
    }
    this.queue.end();
  }

  async switchMode(mode: string): Promise<SwitchResult> {
    if (this.options.modeSwitchError !== undefined) {
      return { ok: false, reason: this.options.modeSwitchError };
    }
    fakeAdapterModeSwitches.push(mode);
    return { ok: true };
  }

  async switchModel(ref: ModelRef, effort: EffortLevel): Promise<SwitchResult> {
    if (this.options.modelSwitchError !== undefined) {
      return { ok: false, reason: this.options.modelSwitchError };
    }
    fakeAdapterModelSwitches.push({ ref, effort });
    return { ok: true };
  }

  async health(): Promise<AgentHealth> {
    return { ok: !this.closed && this.child !== null, ...(this.ready ? {} : { detail: 'not ready' }) };
  }

  private send(message: Record<string, unknown>): void {
    const child = this.child;
    if (child === null || !child.stdin.writable) return;
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private handleRaw(raw: RawMessage): void {
    switch (raw.type) {
      case 'ready': {
        this.ready = true;
        this.readyResolve?.();
        return;
      }
      case 'mode_observed': {
        this.queue.push({
          type: 'mode_observed',
          mode: raw.mode ?? '',
          source: raw.source === 'system_init' ? 'system_init' : 'system_status',
        });
        return;
      }
      case 'delta': {
        this.queue.push({
          type: 'delta',
          text: raw.text ?? '',
          ...(raw.itemId === undefined ? {} : { itemId: raw.itemId }),
          ...(raw.provider === undefined ? {} : { provider: raw.provider }),
          ...(raw.parentToolUseId === undefined ? {} : { parentToolUseId: raw.parentToolUseId }),
        });
        return;
      }
      case 'item_started':
      case 'item_completed': {
        const item = raw.item;
        if (typeof item !== 'object' || item === null || typeof (item as { type?: unknown }).type !== 'string') {
          return;
        }
        this.queue.push({
          type: raw.type === 'item_started' ? 'item_started' : 'item_completed',
          item: item as TranscriptItem,
        });
        return;
      }
      case 'thinking': {
        this.queue.push({
          type: 'item_completed',
          item: {
            type: 'reasoning',
            id: raw.itemId ?? `reasoning-${Date.now()}`,
            provider: raw.provider ?? 'fake',
            status: 'completed',
            summary: [],
            content: [raw.text ?? ''],
          },
        });
        return;
      }
      case 'tool_result': {
        this.queue.push({
          type: 'item_completed',
          item: {
            type: 'toolCall',
            id: raw.itemId ?? raw.id ?? `tool-${Date.now()}`,
            name: raw.name ?? 'tool',
            kind: 'other',
            provider: raw.provider ?? 'fake',
            status: 'completed',
            input: raw.input,
            result: raw.text ?? raw.message,
          },
        });
        return;
      }
      case 'tool_use': {
        this.queue.push({
          type: 'tool_use',
          id: raw.id ?? 'tool-1',
          name: raw.name ?? 'fake-tool',
          input: raw.input ?? {},
        });
        return;
      }
      case 'permission_request': {
        this.queue.push({
          type: 'permission_request',
          requestId: raw.requestId ?? 'perm-1',
          kind: raw.kind ?? 'tool',
          detail: raw.detail ?? '',
        });
        return;
      }
      case 'plan_proposed': {
        this.queue.push({
          type: 'plan_proposed',
          text: raw.plan ?? raw.text ?? '',
          source: raw.source === 'final_text' ? 'final_text' : 'plan_item',
          ...(raw.contextUsage === undefined ? {} : { contextUsage: raw.contextUsage }),
        });
        return;
      }
      case 'plan_approval_request': {
        const options = Array.isArray(raw.options)
          ? (raw.options as PlanApprovalOption[])
          : [];
        this.queue.push({
          type: 'plan_approval_request',
          approvalId: raw.approvalId ?? 'plan-1',
          plan: raw.plan ?? '',
          options,
          ...(raw.contextUsage === undefined ? {} : { contextUsage: raw.contextUsage }),
        });
        return;
      }
      case 'usage':
      case 'usage_progress': {
        this.queue.push({
          type: raw.type,
          ...(raw.inputTokens === undefined ? {} : { inputTokens: raw.inputTokens }),
          ...(raw.cachedInputTokens === undefined
            ? {}
            : { cachedInputTokens: raw.cachedInputTokens }),
          ...(raw.outputTokens === undefined ? {} : { outputTokens: raw.outputTokens }),
          ...(raw.requestCount === undefined ? {} : { requestCount: raw.requestCount }),
        });
        return;
      }
      case 'context_usage': {
        if (raw.usedTokens === undefined) return;
        this.queue.push({
          type: 'context_usage',
          usedTokens: raw.usedTokens,
          ...(raw.windowTokens === undefined ? {} : { windowTokens: raw.windowTokens }),
        });
        return;
      }
      case 'completed': {
        this.queue.push({ type: 'completed', text: raw.text ?? '' });
        return;
      }
      case 'error': {
        this.queue.push({
          type: 'error',
          message: raw.message ?? 'agent error',
          ...(raw.code === undefined ? {} : { code: raw.code }),
        });
        return;
      }
      default:
        return;
    }
  }

  private async killProcessTree(
    child: ChildProcessWithoutNullStreams,
    timeout: number,
  ): Promise<void> {
    const pid = child.pid;
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const timeoutPromise = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeout);
        timer.unref?.();
      });
      await Promise.race([exited, timeoutPromise]);
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (pid !== undefined) process.kill(-pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          // ignore
        }
        await exited;
      }
    }
    // The worker may have exited before its descendants. Kill the process group
    // unconditionally so orphan grandchildren cannot survive interrupt/close.
    if (pid !== undefined) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // ESRCH: group already gone
      }
    }
  }
}
