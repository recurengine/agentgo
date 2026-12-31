import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import {
  parseCommandIntent,
  type AgentCommand,
  type AgentCommandList,
} from '@agentgo/core/agent-command';
import { renderContextText } from '@agentgo/core/context';
import type {
  AgentCommandQuery,
  AgentDescriptor,
  AgentEvent,
  AgentHealth,
  EffortLevel,
  ModelRef,
  NativeContextCapabilities,
  NativeContextStatus,
  OpenSessionInput,
  ProviderAdapter,
  SwitchResult,
  TranscriptSource,
  TurnInput,
} from '@agentgo/provider';
import { AsyncQueue, buildNativeContextRef, gatewayAgentDir } from '@agentgo/provider';
import {
  createCompactionMonitor,
  type CompactionMonitor,
  type CompactionObservation,
} from '../compaction/index.js';
import type { AcpAgentDefinition } from './defs.js';
import type { CliAcpConfigInput, CliAcpConfigOptionHook, CliGatewayContext } from '../definitions.js';
import { AcpRpcError, AcpStdioPeer } from './jsonrpc.js';
import {
  mapAcpThoughtChunk,
  mapAcpUpdate,
  mapAcpUsage,
  mapPermissionRequest,
  parseAcpAvailableCommands,
  type AcpThoughtSegment,
} from './mapper.js';
import { normalizeAcpModelValue } from './models.js';
import type {
  AcpAgentCapabilities,
  AcpCapabilityFlag,
  AcpConfigOption,
  AcpContentBlock,
  AcpInitializeResult,
  AcpPermissionOption,
  AcpPermissionResponse,
  AcpPromptResult,
  AcpSessionResult,
} from './protocol.js';

const ACP_NATIVE_CAPABILITIES: NativeContextCapabilities = {
  supported: true,
  resume: true,
  export: 'none',
  seed: 'acp-prompt',
  persistentHome: true,
};

interface PendingPermission {
  resolve(response: AcpPermissionResponse): void;
  options: AcpPermissionOption[];
}

interface ActiveCompaction {
  monitor: CompactionMonitor;
  queue: AsyncQueue<AgentEvent>;
  timer: NodeJS.Timeout | null;
  stopped: boolean;
  observations: number;
}

export interface AcpAgentAdapterOptions {
  definition: AcpAgentDefinition;
  command?: string;
  args?: string[];
  baseEnv?: NodeJS.ProcessEnv;
  home?: string;
  readyTimeout?: number;
  /** Reject oversized prompt seeds instead of silently truncating history. */
  maxContextBytes?: number;
}

function methodNotFound(error: unknown): boolean {
  return error instanceof AcpRpcError && error.code === -32601;
}

/** ACP agents advertise optional capabilities as `true` or an empty object. */
function capabilityEnabled(value: AcpCapabilityFlag | undefined): boolean {
  return value === true || (typeof value === 'object' && value !== null);
}

/**
 * ACP-backed adapter for Gemini, Qwen, opencode, Kimi and DeepSeek Harness.
 * One long-lived subprocess per worker; native sessions are addressed by ACP
 * session ids.
 */
function availableModes(result: AcpSessionResult): Set<string> {
  const ids = new Set((result.modes?.availableModes ?? []).map((mode) => mode.id));
  for (const option of result.configOptions ?? []) {
    if (option.category !== 'mode') continue;
    for (const value of option.options ?? []) {
      if (typeof value.value === 'string') ids.add(value.value);
      for (const nested of value.options ?? []) ids.add(nested.value);
    }
  }
  return ids;
}

export class AcpAgentAdapter implements ProviderAdapter {
  private openInput: OpenSessionInput | null = null;
  private peer: AcpStdioPeer | null = null;
  private capabilities: AcpAgentCapabilities = {};
  private sessionId: string | undefined;
  private availableModes = new Set<string>();
  private configOptions: AcpConfigOption[] = [];
  /** Model state advertised by the attached native session. */
  private currentModelId: string | undefined;
  private modelConfigId: string | undefined;
  private gatewayContext: CliGatewayContext | null = null;
  private spawnKey: string | null = null;
  private queue: AsyncQueue<AgentEvent> | null = null;
  private accumulated = '';
  private thought: AcpThoughtSegment | null = null;
  /** Whether the current turn already emitted a per-response usage event. */
  private usageSeenThisTurn = false;
  private closed = false;
  private loading = false;
  private ownsSession = false;
  /** True when the current peer has created or attached `sessionId`. */
  private sessionAttached = false;
  private readonly commandsBySession = new Map<string, AgentCommand[]>();
  private readonly commandKnownSessions = new Set<string>();
  private readonly commandWaiters = new Set<() => void>();
  private commandProbe: Promise<AgentCommandList> | null = null;
  /** Increments whenever an `available_commands_update` replaces a catalog. */
  private commandVersion = 0;
  private readonly pendingPermissions = new Map<string, PendingPermission>();

  private readonly nativeCapabilities: NativeContextCapabilities;
  /** Environment of the currently spawned peer, used to locate CLI storage. */
  private cliEnv: NodeJS.ProcessEnv = {};
  private compaction: ActiveCompaction | null = null;

  constructor(private readonly options: AcpAgentAdapterOptions) {
    this.nativeCapabilities = {
      ...ACP_NATIVE_CAPABILITIES,
      ...(options.definition.resetCommands === undefined
        ? {}
        : { resetCommands: [...options.definition.resetCommands] }),
    };
  }

  describe(): AgentDescriptor {
    const definition = this.options.definition;
    const modes = definition.modes ?? [];
    const targetMode = modes.find((mode) => mode.id !== 'plan')?.id;
    const planApproval =
      modes.some((mode) => mode.id === 'plan')
        ? {
            placement: 'post_turn' as const,
            options: [
              {
                id: 'implement',
                label: 'Yes, implement this plan',
                kind: 'approve' as const,
                ...(targetMode === undefined ? {} : { targetMode }),
              },
              {
                id: 'stay',
                label: 'No, stay in Plan mode',
                kind: 'reject' as const,
              },
            ],
            implementPrompt: 'Implement the plan.',
          }
        : undefined;
    return {
      id: definition.id,
      name: definition.name,
      version: '0.1.0',
      provider: definition.provider,
      inboundProtocol: definition.inboundProtocol,
      switchMode: definition.switchMode,
      execModeSwitch: 'restart',
      modelSwitchTiming: 'restart',
      capabilities: { ...definition.capabilities, steering: false },
      ...(definition.modes === undefined ? {} : { modes: definition.modes }),
      gatewayRouting: definition.gateway !== undefined,
      nativeContext: this.nativeCapabilities,
      ...(planApproval === undefined ? {} : { planApproval }),
    };
  }

  transcriptSource(): TranscriptSource {
    return 'daemon-synthesis';
  }

  nativeContextCapabilities(): NativeContextCapabilities {
    return this.nativeCapabilities;
  }

  nativeContextStatus(): NativeContextStatus {
    if (this.sessionId === undefined) return { state: 'none' };
    const canResume =
      capabilityEnabled(this.capabilities.sessionCapabilities?.resume) ||
      capabilityEnabled(this.capabilities.loadSession);
    // ACP sessions live with the peer process, and the peer may be restarted
    // between turns (per-turn gateway credentials, idle exit, crash). A CLI
    // without resume/load cannot re-attach its old session, so report
    // unavailable and let the Daemon plan a full seed every turn instead of a
    // delta that would fail closed.
    if (!canResume) {
      return { state: 'unavailable', reason: 'ACP agent cannot resume across turns' };
    }
    return { state: 'attached' };
  }

  async openSession(input: OpenSessionInput): Promise<void> {
    this.openInput = input;
    this.commandsBySession.clear();
    this.commandKnownSessions.clear();
    this.ownsSession = false;
    this.sessionAttached = false;
    if (input.nativeContext !== undefined) {
      this.sessionId = input.nativeContext.nativeSessionId;
    }
  }

  async listCommands(input: AgentCommandQuery): Promise<AgentCommandList> {
    if (this.closed) {
      return { commands: [], state: 'unavailable', code: 'worker_closed' };
    }
    const cached = this.cachedCommands();
    // A probe-created session is already live in the peer; replaying
    // resume/load on it would attach it twice. Serve the cache instead.
    if (cached !== null && (input.refresh !== true || this.ownsSession)) {
      return { commands: [...cached], state: 'ready' };
    }
    if (input.cachedOnly || this.queue !== null) {
      return cached === null
        ? { commands: [], state: 'unavailable', code: 'turn_running' }
        : { commands: [...cached], state: 'ready' };
    }
    const baseEnv = this.options.baseEnv ?? process.env;
    if (baseEnv.AGENTGO_COMMAND_PROBE === 'off') {
      return cached === null
        ? { commands: [], state: 'unavailable', code: 'probe_disabled' }
        : { commands: [...cached], state: 'ready' };
    }
    if (this.commandProbe !== null) return this.commandProbe;
    const probe = this.probeCommands(input)
      .then((result) => {
        // A refresh must not lose a usable catalog when the re-probe fails.
        if (result.state !== 'ready' && cached !== null) {
          return { commands: [...cached], state: 'ready' } satisfies AgentCommandList;
        }
        return result;
      })
      .finally(() => {
        this.commandProbe = null;
      });
    this.commandProbe = probe;
    return probe;
  }

  private cachedCommands(): AgentCommand[] | null {
    if (this.sessionId === undefined) return null;
    if (!this.commandKnownSessions.has(this.sessionId)) return null;
    return this.commandsBySession.get(this.sessionId) ?? null;
  }

  private probeTurnInput(input: AgentCommandQuery): TurnInput {
    const openInput = this.openInput as OpenSessionInput;
    return {
      sessionId: openInput.sessionId,
      turnId: `command-probe-${randomUUID()}`,
      agentId: this.options.definition.id,
      input: '',
      modelRef: input.modelRef,
      effort: input.effort,
      route: 'native',
      ...(input.mode === undefined ? {} : { mode: input.mode }),
    };
  }

  private async probeCommands(input: AgentCommandQuery): Promise<AgentCommandList> {
    if (this.openInput === null) {
      return { commands: [], state: 'unavailable', code: 'worker_not_open' };
    }
    if (input.route === 'gateway') {
      // Gateway turns need a per-turn token; a native probe would use the
      // wrong home and create a session the next turn cannot safely reuse.
      return {
        commands: [],
        state: 'unavailable',
        code: 'probe_requires_turn',
      };
    }
    try {
      const versionBefore = this.commandVersion;
      if (this.peer === null) {
        await this.ensurePeer(this.probeTurnInput(input));
      }
      if (this.closed) {
        return { commands: [], state: 'unavailable', code: 'worker_closed' };
      }
      if (this.sessionId === undefined) {
        await this.createSession();
      } else if (!this.sessionAttached) {
        // A resumed worker knows the native session id but its peer has not
        // attached it yet; without this the CLI never announces commands.
        await this.attachSession(this.sessionId);
      } else if (input.refresh === true) {
        // Replay a resumed (non-owned) attachment so the CLI can announce a
        // fresh catalog; ownership and the native session id are preserved.
        await this.refreshSessionAnnouncement();
      }
      if (this.closed) {
        return { commands: [], state: 'unavailable', code: 'worker_closed' };
      }
      const known = this.cachedCommands();
      if (known !== null && (input.refresh !== true || this.commandVersion !== versionBefore)) {
        return { commands: [...known], state: 'ready' };
      }
      const timeout = input.timeout ?? 1_500;
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          if (timer !== null) clearTimeout(timer);
          this.commandWaiters.delete(wake);
          resolve();
        };
        let timer: ReturnType<typeof setTimeout> | null = null;
        timer = setTimeout(wake, timeout);
        timer.unref?.();
        this.commandWaiters.add(wake);
      });
      const announced = this.cachedCommands();
      if (
        announced !== null &&
        (input.refresh !== true || this.commandVersion !== versionBefore)
      ) {
        return { commands: [...announced], state: 'ready' };
      }
      return {
        commands: [],
        state: 'unavailable',
        code: 'commands_not_announced',
      };
    } catch (error) {
      return {
        commands: [],
        state: 'error',
        code: 'acp_session_failed',
        detail: error instanceof Error ? error.message : 'ACP command probe failed',
      };
    }
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    if (this.openInput === null || this.closed) {
      yield { type: 'error', message: 'session is not open', code: 'worker_error' };
      return;
    }
    if (input.freshNativeContext === true) {
      yield {
        type: 'error',
        message: 'ACP does not support fresh native context',
        code: 'fresh_context_unsupported',
      };
      return;
    }
    // A command probe may be starting the peer or creating a session; let it
    // settle so this turn reuses that initialization instead of racing it.
    if (this.commandProbe !== null) {
      await this.commandProbe.catch(() => undefined);
    }
    if (input.command === true && input.context !== undefined) {
      yield {
        type: 'error',
        message: 'ACP cannot deliver context in-band with a slash command',
        code: 'context_handoff_failed',
      };
      return;
    }
    const queue = new AsyncQueue<AgentEvent>();
    this.queue = queue;
    this.accumulated = '';
    this.thought = null;
    this.usageSeenThisTurn = false;
    try {
      await this.ensurePeer(input);
    } catch (error) {
      this.queue = null;
      yield {
        type: 'error',
        message: error instanceof Error ? error.message : 'ACP agent failed to start',
        code: 'worker_error',
      };
      return;
    }

    // A full seed is authoritative context from the Daemon. If this adapter no
    // longer owns a live session (for example the peer exited between turns),
    // the old session id cannot be reused; create a fresh session so the seed
    // is not sent to a session the new peer does not know.
    if (
      input.context?.mode === 'seed' &&
      input.nativeContext === undefined &&
      !this.ownsSession
    ) {
      this.sessionId = undefined;
    }

    let action: 'bound' | 'resumed' = 'bound';
    const resumeRef =
      input.context?.mode === 'seed' && input.nativeContext === undefined
        ? undefined
        : (input.nativeContext?.nativeSessionId ?? this.sessionId);
    // A session created by the command probe is already live in this peer;
    // resume/load would attach it twice.
    const ownedResume = this.ownsSession && resumeRef !== undefined && resumeRef === this.sessionId;
    if (resumeRef !== undefined && !ownedResume) {
      try {
        await this.attachSession(resumeRef);
        action = 'resumed';
      } catch (error) {
        // A delta bundle only carries covered-through events. Falling back to
        // a brand-new session would drop the historical conversation, so fail
        // closed and let the Daemon mark the ledger stale for a full reseed.
        // A full seed is authoritative and can be replayed into a fresh
        // session; a context-free command (deferred or reset) does not depend
        // on the old session and lets the Daemon rebind the ledger.
        const canRestart =
          input.context?.mode === 'seed' ||
          (input.command === true && input.context === undefined);
        if (!canRestart) {
          this.queue = null;
          yield {
            type: 'error',
            message: error instanceof Error ? error.message : 'ACP session resume failed',
            code: 'native_resume_failed',
          };
          return;
        }
        // A full seed or a context-free command can restart on a fresh
        // session; let the Daemon rebind the ledger.
        this.sessionId = undefined;
      }
    }
    if (this.sessionId === undefined) {
      try {
        await this.createSession();
        action = 'bound';
      } catch (error) {
        this.queue = null;
        yield {
          type: 'error',
          message: error instanceof Error ? error.message : 'ACP session/new failed',
          code: 'upstream_error',
        };
        return;
      }
    }

    const modeError = await this.applyMode(input.mode);
    if (modeError !== null) {
      this.queue = null;
      yield { type: 'error', message: `mode not supported: ${input.mode ?? ''}`, code: modeError };
      return;
    }
    const configError = await this.applySessionConfig(input);
    if (configError !== null) {
      this.queue = null;
      yield { type: 'error', message: configError.message, code: configError.code };
      return;
    }
    const sessionId = this.sessionId;
    if (sessionId === undefined) {
      this.queue = null;
      yield { type: 'error', message: 'ACP session is not available', code: 'worker_error' };
      return;
    }
    this.startCompactionWatch(input, queue);

    const blocks: AcpContentBlock[] = [];
    if (input.context !== undefined) {
      const text = renderContextText(input.context);
      const totalBytes = Buffer.byteLength(`${text}\n\n${input.input}`, 'utf8');
      if (totalBytes > (this.options.maxContextBytes ?? 4 * 1024 * 1024)) {
        this.queue = null;
        yield {
          type: 'error',
          message: 'ACP context seed exceeds the prompt limit',
          code: 'context_too_large',
        };
        return;
      }
      if (text.length > 0) blocks.push({ type: 'text', text });
    }
    blocks.push({ type: 'text', text: input.input });

    queue.push({
      type: 'native_context',
      action,
      ref: buildNativeContextRef(input, sessionId, 'acp-session', this.openInput?.workspacePath ?? process.cwd()),
    });

    const prompt = this.peer?.request(
      'session/prompt',
      { sessionId, prompt: blocks },
      900_000,
    );
    if (prompt === undefined) {
      this.queue = null;
      yield { type: 'error', message: 'ACP agent is not running', code: 'worker_error' };
      return;
    }
    void prompt
      .then(async (result) => {
        this.thought = null;
        const promptResult = result as AcpPromptResult | undefined;
        const usage = mapAcpUsage(promptResult?.usage);
        if (usage !== null && !this.usageSeenThisTurn) {
          queue.push({ type: 'usage', ...usage });
        }
        const stopReason = promptResult?.stopReason;
        if (stopReason === 'cancelled') {
          queue.push({ type: 'error', message: 'turn canceled', code: 'canceled' });
        } else if (
          stopReason === 'refusal' ||
          stopReason === 'max_tokens' ||
          stopReason === 'max_turn_requests'
        ) {
          queue.push({ type: 'error', message: `prompt stopped: ${stopReason}`, code: stopReason });
        } else {
          await this.settleCompaction(input, queue);
          if (input.mode === 'plan' && this.accumulated.trim().length > 0) {
            queue.push({
              type: 'plan_proposed',
              text: this.accumulated,
              source: 'final_text',
            });
          }
          queue.push({ type: 'completed', text: this.accumulated });
        }
        queue.end();
      })
      .catch((error: unknown) => {
        this.thought = null;
        queue.push({
          type: 'error',
          message: error instanceof Error ? error.message : 'ACP prompt failed',
          code: this.closed ? 'worker_exit' : 'upstream_error',
        });
        queue.end();
      });

    try {
      for await (const event of queue) {
        if (event.type === 'completed' || event.type === 'error') {
          const active = this.compaction;
          if (active !== null && active.queue === queue) {
            for (const observation of this.stopCompactionWatch(active, true)) {
              yield {
                type: 'context_compaction',
                ...(observation.summary === undefined
                  ? {}
                  : { summary: observation.summary }),
              };
            }
          }
        }
        yield event;
        if (event.type === 'completed' || event.type === 'error') {
          return;
        }
      }
    } finally {
      // The Daemon stops iterating as soon as it sees a terminal event, so the
      // cleanup must live in `finally` rather than after the loop.
      this.queue = null;
      if (this.compaction !== null && this.compaction.queue === queue) {
        this.stopCompactionWatch(this.compaction, false);
      }
    }
  }

  private startCompactionWatch(input: TurnInput, queue: AsyncQueue<AgentEvent>): void {
    this.stopCompactionWatch(this.compaction, false);
    if (this.sessionId === undefined) return;
    const definition = this.options.definition;
    const monitor = createCompactionMonitor({
      agentId: definition.id,
      sessionId: this.sessionId,
      workspacePath: this.openInput?.workspacePath ?? process.cwd(),
      route: input.route,
      env: this.cliEnv,
      ...(this.gatewayContext === null ? {} : { configDir: this.gatewayContext.dir }),
    });
    if (monitor === null) return;
    const active: ActiveCompaction = {
      monitor,
      queue,
      timer: null,
      stopped: false,
      observations: 0,
    };
    active.timer = setInterval(() => this.pollCompaction(active), 250);
    active.timer.unref?.();
    this.compaction = active;
  }

  private pollCompaction(active: ActiveCompaction | null = this.compaction): void {
    if (active === null || active.stopped) return;
    let observations: CompactionObservation[];
    try {
      observations = active.monitor.poll();
    } catch {
      observations = [];
    }
    for (const observation of observations) {
      active.observations += 1;
      active.queue.push({
        type: 'context_compaction',
        ...(observation.summary === undefined ? {} : { summary: observation.summary }),
      });
    }
  }

  private stopCompactionWatch(
    active: ActiveCompaction | null,
    flush: boolean,
  ): CompactionObservation[] {
    if (active === null) return [];
    let observations: CompactionObservation[] = [];
    if (!active.stopped && flush) {
      try {
        observations = active.monitor.poll();
      } catch {
        observations = [];
      }
    }
    active.stopped = true;
    if (active.timer !== null) {
      clearInterval(active.timer);
      active.timer = null;
    }
    active.monitor.dispose();
    if (this.compaction === active) this.compaction = null;
    return observations;
  }

  /** Hold an asynchronous compaction command turn open until its record lands. */
  private async settleCompaction(
    input: TurnInput,
    queue: AsyncQueue<AgentEvent>,
  ): Promise<void> {
    const active = this.compaction;
    if (active === null || active.queue !== queue) return;
    const config = this.options.definition.compaction;
    if (config === undefined || input.command !== true) return;
    const intent = parseCommandIntent(input.input);
    if (intent === undefined) return;
    const name = intent.name.replace(/^\/+/, '').toLowerCase();
    if (
      !config.commands.some(
        (command) => command.replace(/^\/+/, '').toLowerCase() === name,
      )
    ) {
      return;
    }
    if (active.observations > 0) return;
    const timeoutMs = config.settleTimeoutMs ?? 120_000;
    const deadline = Date.now() + timeoutMs;
    while (!active.stopped && this.compaction === active && Date.now() < deadline) {
      this.pollCompaction(active);
      if (active.observations > 0) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
  }

  async respondPermission(requestId: string, allow: boolean): Promise<void> {
    const pending = this.pendingPermissions.get(requestId);
    this.pendingPermissions.delete(requestId);
    if (pending === undefined) return;
    if (!allow) {
      pending.resolve({ outcome: { outcome: 'cancelled' } });
      return;
    }
    const option =
      pending.options.find((candidate) => candidate.kind?.startsWith('allow')) ??
      pending.options[0];
    pending.resolve(
      option === undefined
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId: option.optionId } },
    );
  }

  async interrupt(): Promise<void> {
    this.stopCompactionWatch(this.compaction, false);
    this.thought = null;
    if (this.peer !== null && this.sessionId !== undefined) {
      this.peer.notify('session/cancel', { sessionId: this.sessionId });
    }
    for (const pending of this.pendingPermissions.values()) {
      pending.resolve({ outcome: { outcome: 'cancelled' } });
    }
    this.pendingPermissions.clear();
    if (this.queue !== null) {
      this.queue.push({ type: 'error', message: 'turn interrupted', code: 'canceled' });
      this.queue.end();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stopCompactionWatch(this.compaction, false);
    this.ownsSession = false;
    this.thought = null;
    this.sessionAttached = false;
    this.commandsBySession.clear();
    this.commandKnownSessions.clear();
    for (const wake of this.commandWaiters) wake();
    this.commandWaiters.clear();
    this.commandProbe = null;
    this.currentModelId = undefined;
    this.modelConfigId = undefined;
    if (this.peer !== null && this.sessionId !== undefined) {
      await this.peer
        .request('session/close', { sessionId: this.sessionId }, 1_000)
        .catch(() => undefined);
    }
    const peer = this.peer;
    this.peer = null;
    this.queue = null;
    if (peer !== null) await peer.close();
    // Native session storage and the stable config directory survive close.
    this.openInput = null;
  }

  async switchModel(_ref: ModelRef, _effort: EffortLevel): Promise<SwitchResult> {
    return { ok: true };
  }

  async health(): Promise<AgentHealth> {
    return { ok: this.peer !== null && this.sessionId !== undefined };
  }

  private async ensurePeer(input: TurnInput): Promise<void> {
    if (this.closed) throw new AcpRpcError('agent is closed', -32600);
    const definition = this.options.definition;
    const isGateway = input.route === 'gateway' && input.gateway !== undefined;
    if (isGateway && definition.gateway === undefined) {
      throw new AcpRpcError('agent does not support gateway routing', -32600);
    }
    const spawnKey = JSON.stringify({
      route: input.route,
      url: input.gateway?.url ?? null,
      token: input.gateway?.token ?? null,
      // Native model switches apply through `session/set_model`; only the
      // gateway alias changes the child configuration and needs a restart.
      model: isGateway ? input.modelRef : null,
      command: this.options.command ?? null,
      args: this.options.args ?? null,
    });
    if (this.peer !== null && this.spawnKey === spawnKey) return;
    if (this.peer !== null) {
      await this.peer.close();
      this.peer = null;
    }
    this.spawnKey = null;
    // A replacement peer has never seen the previous peer's session or its
    // announced command catalog.
    this.ownsSession = false;
    this.sessionAttached = false;
    this.commandsBySession.clear();
    this.commandKnownSessions.clear();
    this.configOptions = [];
    this.currentModelId = undefined;
    this.modelConfigId = undefined;
    this.gatewayContext = null;

    const env: NodeJS.ProcessEnv = {
      ...(this.options.baseEnv ?? process.env),
      ...(this.openInput?.env ?? {}),
    };
    if (!isGateway) {
      // Native official route: drop inherited endpoint/credential overrides
      // so the CLI uses its own login and default endpoint.
      for (const key of definition.nativeScrubEnv ?? []) delete env[key];
    }
    let configDir: string | null = null;
    if (isGateway && definition.gateway !== undefined && input.gateway !== undefined) {
      const home = this.options.home;
      if (home === undefined) throw new AcpRpcError('agent home is unavailable', -32600);
      configDir = gatewayAgentDir(home, definition.id, input.sessionId);
      await mkdir(configDir, { recursive: true, mode: 0o700 });
      const context = {
        url: input.gateway.url,
        token: input.gateway.token,
        providerId: input.modelRef.providerId,
        modelId: input.modelRef.modelId,
        alias: this.modelAliasFor(input),
        sessionId: input.sessionId,
        dir: configDir,
      };
      this.gatewayContext = context;
      await definition.gateway.prepare?.(context);
      Object.assign(env, definition.gateway.env(context));
      for (const key of definition.gateway.scrubEnv ?? []) delete env[key];
    }

    const command =
      this.options.command ??
      process.env[`AGENTGO_${definition.id.toUpperCase()}_BIN`] ??
      definition.binary;
    const args =
      this.options.args ??
      process.env[`AGENTGO_${definition.id.toUpperCase()}_ACP_ARGS`]
        ?.split(' ')
        .filter(Boolean) ??
      definition.acpArgs;
    this.cliEnv = env;
    const peer = new AcpStdioPeer({
      command,
      args,
      cwd: this.openInput?.workspacePath ?? process.cwd(),
      env,
      onNotification: (method, params) => this.handleNotification(method, params),
      onServerRequest: (method, params) => this.handleServerRequest(method, params),
      onExit: () => {
        this.peer = null;
        this.spawnKey = null;
        this.ownsSession = false;
        this.sessionAttached = false;
        this.commandsBySession.clear();
        this.commandKnownSessions.clear();
        for (const wake of this.commandWaiters) wake();
        this.commandWaiters.clear();
        if (this.queue !== null) {
          this.queue.push({ type: 'error', message: 'ACP agent exited', code: 'worker_exit' });
          this.queue.end();
        }
      },
    });
    try {
      await peer.start();
      const initialized = (await peer.request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { name: 'agentgo', version: '1.0.0' },
        },
        10_000,
      )) as AcpInitializeResult;
      if (this.closed) throw new AcpRpcError('agent is closed', -32600);
      this.capabilities = initialized.agentCapabilities ?? {};
      this.peer = peer;
      this.spawnKey = spawnKey;
    } catch (error) {
      await peer.close().catch(() => undefined);
      throw error;
    }
  }

  private modelAliasFor(input: TurnInput): string {
    return (
      this.options.definition.gateway?.modelAlias?.(input.modelRef) ??
      `agentgo/${input.modelRef.providerId}/${input.modelRef.modelId}`
    );
  }

  private async attachSession(sessionId: string): Promise<void> {
    const peer = this.peer;
    if (peer === null) throw new Error('ACP agent is not running');
    this.ownsSession = false;
    if (capabilityEnabled(this.capabilities.sessionCapabilities?.resume)) {
      // Agents such as opencode replay stored history through
      // session/update during session/resume too; suppress it like load.
      this.loading = true;
      try {
        const result = (await peer.request('session/resume', {
          sessionId,
          cwd: this.openInput?.workspacePath ?? process.cwd(),
          mcpServers: [],
        })) as AcpSessionResult;
        this.sessionId = result.sessionId ?? sessionId;
        this.availableModes = availableModes(result);
        this.configOptions = result.configOptions ?? [];
        this.updateModelState(result);
        this.sessionAttached = true;
      } finally {
        this.loading = false;
      }
      return;
    }
    if (capabilityEnabled(this.capabilities.loadSession)) {
      this.sessionId = sessionId;
      this.configOptions = [];
      this.loading = true;
      try {
        await peer.request('session/load', {
          sessionId,
          cwd: this.openInput?.workspacePath ?? process.cwd(),
          mcpServers: [],
        });
      } finally {
        this.loading = false;
      }
      this.sessionAttached = true;
      return;
    }
    throw new Error('ACP agent does not support session resume/load');
  }

  private async createSession(): Promise<void> {
    const peer = this.peer;
    if (peer === null) throw new Error('ACP agent is not running');
    this.ownsSession = true;
    const result = (await peer.request('session/new', {
      cwd: this.openInput?.workspacePath ?? process.cwd(),
      mcpServers: [],
    })) as AcpSessionResult;
    this.sessionId = result.sessionId;
    this.availableModes = availableModes(result);
    this.configOptions = result.configOptions ?? [];
    this.updateModelState(result);
    this.sessionAttached = true;
  }

  /** Track the model state advertised by a new/resumed ACP session. */
  private updateModelState(result: AcpSessionResult): void {
    const modelOption = (result.configOptions ?? []).find(
      (option) => option.id === 'model' || option.category === 'model',
    );
    if (modelOption !== undefined) {
      this.modelConfigId = modelOption.id;
    }
    const models = result.models;
    if (models === undefined) return;
    if (typeof models.currentModelId === 'string' && models.currentModelId.length > 0) {
      this.currentModelId = normalizeAcpModelValue(models.currentModelId);
    }
  }

  /**
   * Replay the current attachment so the agent can announce its command
   * catalog again without changing ownership or the native session id.
   */
  private async refreshSessionAnnouncement(): Promise<void> {
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (peer === null || sessionId === undefined) return;
    if (capabilityEnabled(this.capabilities.sessionCapabilities?.resume)) {
      this.loading = true;
      try {
        const result = (await peer.request('session/resume', {
          sessionId,
          cwd: this.openInput?.workspacePath ?? process.cwd(),
          mcpServers: [],
        })) as AcpSessionResult;
        this.availableModes = availableModes(result);
        this.configOptions = result.configOptions ?? [];
        this.updateModelState(result);
      } finally {
        this.loading = false;
      }
      return;
    }
    if (capabilityEnabled(this.capabilities.loadSession)) {
      this.loading = true;
      try {
        await peer.request('session/load', {
          sessionId,
          cwd: this.openInput?.workspacePath ?? process.cwd(),
          mcpServers: [],
        });
      } finally {
        this.loading = false;
      }
    }
  }

  private async applySessionConfig(
    input: TurnInput,
  ): Promise<{ code: string; message: string } | null> {
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (peer === null || sessionId === undefined) return null;
    const gatewayRoute = this.gatewayContext !== null || input.route === 'gateway';
    if (!gatewayRoute) {
      const modelError = await this.applyNativeModel(input.modelRef.modelId);
      if (modelError !== null) return modelError;
    }
    const hooks = this.options.definition.acpConfig;
    if (hooks === undefined) return null;
    const configInput: CliAcpConfigInput = {
      route: this.gatewayContext === null ? 'native' : 'gateway',
      modelRef: input.modelRef,
      effort: input.effort,
      ...(this.gatewayContext === null ? {} : { gateway: this.gatewayContext }),
    };
    const modelError = await this.applyConfigHook(hooks.model, configInput, gatewayRoute);
    if (modelError !== null) return modelError;
    return this.applyConfigHook(hooks.effort, configInput, gatewayRoute);
  }

  /**
   * Apply the TurnSnapshot model to a native ACP session. `session/set_model`
   * is the preferred ACP mechanism; a model config option is the fallback for
   * CLIs that only expose the older config-option surface. Fail closed when
   * neither works so the model is never silently ignored.
   */
  private async applyNativeModel(
    modelId: string,
  ): Promise<{ code: string; message: string } | null> {
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (peer === null || sessionId === undefined) return null;
    if (modelId === 'default') return null;
    if (this.currentModelId === modelId) return null;
    let setModelError: unknown = null;
    try {
      await peer.request('session/set_model', { sessionId, modelId }, 10_000);
      this.currentModelId = modelId;
      return null;
    } catch (error) {
      setModelError = error;
    }
    const configId = this.modelConfigId;
    if (configId !== undefined) {
      try {
        await peer.request(
          'session/set_config_option',
          { sessionId, configId, value: this.configModelValue(configId, modelId) },
          10_000,
        );
        this.currentModelId = modelId;
        return null;
      } catch (error) {
        return {
          code: 'model_unsupported',
          message:
            error instanceof Error
              ? error.message
              : `ACP model switch failed: ${modelId}`,
        };
      }
    }
    return {
      code: 'model_unsupported',
      message:
        setModelError instanceof Error
          ? setModelError.message
          : `ACP model switch failed: ${modelId}`,
    };
  }

  /**
   * Map a normalized TurnSnapshot model id (for example `deepseek-v4-pro`)
   * back to the raw config-option value the CLI expects.
   */
  private configModelValue(configId: string, modelId: string): string {
    const option = this.configOptions.find((item) => item.id === configId);
    for (const entry of option?.options ?? []) {
      for (const candidate of [entry, ...(entry.options ?? [])]) {
        const value = candidate.value;
        if (typeof value !== 'string') continue;
        if (value === modelId || normalizeAcpModelValue(value) === modelId) return value;
      }
    }
    return modelId;
  }

  private async applyConfigHook(
    hook: CliAcpConfigOptionHook | undefined,
    input: CliAcpConfigInput,
    gatewayRoute: boolean,
  ): Promise<{ code: string; message: string } | null> {
    if (hook === undefined) return null;
    const value = hook.value(input);
    if (value === undefined) return null;
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (peer === null || sessionId === undefined) return null;
    const advertised = this.configOptions.some((option) => option.id === hook.configId);
    if (!advertised) {
      if (gatewayRoute || hook.optional === true) return null;
      return {
        code: 'model_unsupported',
        message: `ACP config option unavailable: ${hook.configId}`,
      };
    }
    try {
      const result = (await peer.request(
        'session/set_config_option',
        { sessionId, configId: hook.configId, value },
        10_000,
      )) as { configOptions?: AcpConfigOption[] } | undefined;
      if (result?.configOptions !== undefined) this.configOptions = result.configOptions;
    } catch (error) {
      if (gatewayRoute || hook.optional === true) return null;
      return {
        code: 'model_unsupported',
        message:
          error instanceof Error
            ? error.message
            : `ACP config option failed: ${hook.configId}`,
      };
    }
    return null;
  }

  private async applyMode(mode: string | undefined): Promise<string | null> {
    if (mode === undefined) return null;
    if (this.availableModes.size > 0 && !this.availableModes.has(mode)) {
      return 'invalid_mode';
    }
    const peer = this.peer;
    if (peer === null || this.sessionId === undefined) return 'invalid_mode';
    try {
      await peer.request(
        'session/set_mode',
        { sessionId: this.sessionId, modeId: mode },
        10_000,
      );
    } catch (error) {
      if (!methodNotFound(error)) return 'invalid_mode';
    }
    return null;
  }

  private handleNotification(method: string, params: unknown): void {
    try {
      this.handleNotificationInner(method, params);
    } finally {
      this.pollCompaction();
    }
  }

  private handleNotificationInner(method: string, params: unknown): void {
    if (method !== 'session/update') return;
    const notification = params as { sessionId?: string; update?: Record<string, unknown> };
    if (notification.update !== undefined) {
      const commands = parseAcpAvailableCommands(notification.update);
      if (commands !== null) {
        const key = notification.sessionId ?? this.sessionId;
        if (key !== undefined) {
          this.commandsBySession.set(key, commands);
          this.commandKnownSessions.add(key);
          this.commandVersion += 1;
          for (const wake of this.commandWaiters) wake();
          this.commandWaiters.clear();
        }
        return;
      }
    }
    if (this.loading) return;
    if (
      this.queue === null ||
      this.sessionId === undefined ||
      notification.sessionId !== this.sessionId ||
      notification.update === undefined
    ) {
      return;
    }
    const update = notification.update;
    if (update.sessionUpdate === 'agent_thought_chunk') {
      const mapped = mapAcpThoughtChunk(
        update,
        this.options.definition.provider,
        this.thought,
        () => `thinking-${randomUUID()}`,
      );
      if (mapped !== null) {
        this.thought = mapped.segment;
        this.queue.push(mapped.event);
      }
      return;
    }
    const events = mapAcpUpdate(
      { sessionId: notification.sessionId, update },
      this.options.definition.provider,
    );
    // A visible content update ends the current thought segment. Metadata-only
    // updates (usage/mode/plan) map to no visible events and must not split
    // thinking.
    if (events.some((event) => event.type !== 'usage')) this.thought = null;
    for (const event of events) {
      if (event.type === 'usage') this.usageSeenThisTurn = true;
      if (event.type === 'delta') this.accumulated += event.text;
      this.queue.push(event);
    }
  }

  private async handleServerRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== 'session/request_permission') {
      throw new Error(`unsupported ACP server request: ${method}`);
    }
    const mapped = mapPermissionRequest(
      params as Parameters<typeof mapPermissionRequest>[0],
    );
    const requestId = randomUUID();
    const event = { ...mapped.event, requestId };
    const response = new Promise<AcpPermissionResponse>((resolve) => {
      this.pendingPermissions.set(requestId, { resolve, options: mapped.options });
    });
    this.queue?.push(event);
    return response;
  }
}
