import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isRecord, record, stringValue } from '@agentgo/core/json';
import {
  normalizeAgentCommands,
  parseCommandIntent,
  type AgentCommand,
  type AgentCommandList,
  type CommandIntent,
} from '@agentgo/core/agent-command';
import { renderContextText } from '@agentgo/core/context';
import type { TranscriptItem } from '@agentgo/core/transcript';
import type { TokenUsage } from '@agentgo/core/usage-stats';
import type {
  AgentCommandQuery,
  AgentDescriptor,
  AgentEvent,
  AgentHealth,
  EffortLevel,
  ModelRef,
  NativeContextCapabilities,
  NativeContextResumeInput,
  NativeContextResumeResult,
  NativeContextStatus,
  OpenSessionInput,
  PlanContextUsage,
  ProviderAdapter,
  SteerTurnInput,
  SwitchResult,
  TranscriptSource,
  TurnInput,
} from '@agentgo/provider';
import { AsyncQueue, buildNativeContextRef } from '@agentgo/provider';
import { CodexAppServerClient } from './client.js';
import { extractProposedPlans, ProposedPlanStreamFilter } from './plan-tags.js';
import {
  CODEX_INIT_PROMPT,
  CODEX_NATIVE_COMMANDS,
  capLocalCommandOutput,
  findCodexNativeCommand,
  formatInvalidArguments,
  formatReviewOutput,
  formatStatus,
  formatUsage,
  parseReviewTarget,
  type CodexNativeCommandDefinition,
  type CodexNativeCommandName,
  type CodexReviewTarget,
  type CodexStatusRateLimit,
} from './commands.js';
import { collectCodexDiff } from './git-diff.js';
import {
  boundCodexContext,
  contextBundleToCodexItems,
  injectCodexItems,
  transferMarker,
} from './context.js';
import {
  createCodexCompactionWatcher,
  type CodexCompactionObservation,
  type CodexCompactionWatcher,
} from './compaction.js';
import { buildCodexConfig } from './config.js';
import {
  CODEX_MODES,
  codexApprovalsReviewer,
  codexCollaborationMode,
  codexModeId,
  codexModeKind,
  type CodexModeKind,
} from './modes.js';
import { isRedundantRawItem } from './raw.js';
import {
  expandCodexPrompt,
  loadCodexPrompts,
  matchCodexPrompt,
  type CodexPrompt,
} from './prompts.js';

const CODEX_NATIVE_CAPABILITIES: NativeContextCapabilities = {
  supported: true,
  resume: true,
  export: 'structured',
  seed: 'native-inject',
  persistentHome: true,
  resetCommands: ['clear', 'new'],
};

const CODEX_LOCAL_COMMANDS: ReadonlySet<CodexNativeCommandName> = new Set([
  'status',
  'usage',
  'pwd',
  'diff',
]);

export interface CodexProviderAdapterOptions {
  home: string;
  command?: string;
  args?: string[];
  baseEnv?: NodeJS.ProcessEnv;
}

interface TurnCommandState {
  kind: 'compact' | 'review';
  name: string;
  args?: string;
  reviewTarget?: CodexReviewTarget;
  reviewThreadId?: string;
  reviewOutput?: string;
  /** Assistant text already streamed during an inline review turn. */
  reviewStreamedText?: string;
}

interface TurnState {
  queue: AsyncQueue<AgentEvent>;
  /** Daemon turn id; `turnId` below is the app-server's own turn id. */
  ownerTurnId: string;
  turnId: string;
  /** Collaboration mode this turn started in. */
  modeKind?: CodexModeKind;
  /** Plan text captured from plan items/deltas in this turn. */
  proposedPlan?: string;
  /** Per-item filters that hide `<proposed_plan>` blocks from plan-mode streams. */
  planStreams?: Map<string, ProposedPlanStreamFilter>;
  contextUsage?: PlanContextUsage;
  /** This turn started a fresh thread; report a new native context binding. */
  freshNativeContext?: boolean;
  /** Fallback usage from `tokenUsage.last` when no cumulative total is available. */
  usage: TokenUsage | null;
  /** Per-response usage events already emitted in this turn. */
  usageSeen: number;
  /** Cumulative thread usage captured at turn start. */
  lastTotal: CodexUsageTotals | null;
  terminal: boolean;
  /** Watches the thread rollout for new compaction records. */
  compactionWatcher?: CodexCompactionWatcher | undefined;
  compactionTimer?: NodeJS.Timeout | undefined;
  /** Notifications are only meaningful after `turn/start` acknowledges the turn. */
  started: boolean;
  /** Thread targeted by `turn/interrupt`; defaults to the adapter thread. */
  rpcThreadId?: string;
  /** Present for native commands that need command-specific notification handling. */
  command?: TurnCommandState;
  /** Native commands must fail closed when context handoff cannot be delivered. */
  nativeCommand?: boolean;
}

interface NativeCommandContext {
  intent: CommandIntent;
  command: CodexNativeCommandDefinition;
  args: string;
  local: boolean;
  reset: boolean;
  invalidArgs?: string;
  reviewTarget?: CodexReviewTarget;
}

interface CodexUsageTotals {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function codexUsageTotals(value: unknown): CodexUsageTotals | null {
  const usage = record(value);
  const inputTokens = numberValue(usage.inputTokens);
  const cachedInputTokens = numberValue(usage.cachedInputTokens);
  const outputTokens = numberValue(usage.outputTokens);
  if (inputTokens === undefined && cachedInputTokens === undefined && outputTokens === undefined) {
    return null;
  }
  return {
    inputTokens: Math.max(0, inputTokens ?? 0),
    cachedInputTokens: Math.max(0, cachedInputTokens ?? 0),
    outputTokens: Math.max(0, outputTokens ?? 0),
  };
}

function subtractUsage(current: CodexUsageTotals, baseline: CodexUsageTotals): CodexUsageTotals {
  return {
    inputTokens: Math.max(0, current.inputTokens - baseline.inputTokens),
    cachedInputTokens: Math.max(0, current.cachedInputTokens - baseline.cachedInputTokens),
    outputTokens: Math.max(0, current.outputTokens - baseline.outputTokens),
  };
}

function usageOfTotals(totals: CodexUsageTotals, requestCount: number): TokenUsage {
  return {
    inputTokens: totals.inputTokens,
    cachedInputTokens: totals.cachedInputTokens,
    outputTokens: totals.outputTokens,
    requestCount,
  };
}

function statusFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const trimmed = message.trim();
  if (trimmed.length === 0) return 'unavailable';
  return trimmed.length > 60 ? `${trimmed.slice(0, 57)}...` : trimmed;
}

function isMissingRolloutError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no rollout found for thread id/i.test(message);
}

function nativeThreadMissingError(message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = 'native_thread_missing';
  return error;
}

function formatApprovalPolicy(value: unknown): string | undefined {
  const raw = stringValue(value);
  if (raw !== undefined) return raw;
  const granular = record(record(value).granular);
  return Object.keys(granular).length === 0 ? undefined : 'granular';
}

function formatSandboxMode(value: unknown): string | undefined {
  return stringValue(value) ?? stringValue(record(value).type);
}

/** Plan/type only: account email and workspace name must never be rendered. */
function formatStatusAccount(response: unknown): string | undefined {
  const body = record(response);
  if (body.account === null || body.account === undefined) {
    return body.requiresOpenaiAuth === true ? '未登录' : undefined;
  }
  const account = record(body.account);
  switch (stringValue(account.type)) {
    case 'chatgpt': {
      const plan = stringValue(account.planType);
      return plan === undefined ? 'ChatGPT' : `ChatGPT (${plan})`;
    }
    case 'apiKey':
      return 'API key';
    case 'amazonBedrock':
      return 'Amazon Bedrock';
    case 'gcp':
      return 'Google Cloud (Vertex AI)';
    default:
      return undefined;
  }
}

function statusRateLimits(response: unknown): CodexStatusRateLimit[] {
  const body = record(response);
  const snapshots: Record<string, unknown>[] = [];
  const single = record(body.rateLimits);
  if (Object.keys(single).length > 0) {
    snapshots.push(single);
  } else {
    for (const raw of Object.values(record(body.rateLimitsByLimitId))) {
      const snapshot = record(raw);
      if (Object.keys(snapshot).length > 0) snapshots.push(snapshot);
    }
  }
  const limits: CodexStatusRateLimit[] = [];
  for (const snapshot of snapshots) {
    for (const label of ['primary', 'secondary'] as const) {
      const window = record(snapshot[label]);
      const usedPercent = numberValue(window.usedPercent);
      if (usedPercent === undefined) continue;
      limits.push({
        label,
        usedPercent,
        windowDurationMins: numberValue(window.windowDurationMins) ?? null,
        resetsAt: numberValue(window.resetsAt) ?? null,
      });
    }
  }
  return limits;
}

function mapCodexError(error: unknown): string {
  const info = record(record(error).codexErrorInfo);
  const raw = typeof record(error).codexErrorInfo === 'string'
    ? record(error).codexErrorInfo
    : stringValue(info.type);
  switch (raw) {
    case 'unauthorized':
      return 'authentication_failed';
    case 'rateLimitExceeded':
      return 'rate_limited';
    case 'modelNotFound':
      return 'model_not_found';
    case 'contextWindowExceeded':
      return 'context_length';
    default:
      return 'upstream_error';
  }
}

function codexErrorMessage(error: unknown, fallback: string): string {
  const detail = record(error);
  return (
    stringValue(detail.message) ??
    stringValue(detail.additionalDetails) ??
    fallback
  );
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function reasoningText(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      return stringValue(record(entry).text) ?? '';
    })
    .filter((entry) => entry.length > 0);
}

function codexToolInput(
  type: string,
  item: Record<string, unknown>,
): Record<string, unknown> {
  if (type === 'commandExecution') {
    return {
      ...(item.command === undefined ? {} : { command: item.command }),
      ...(item.cwd === undefined ? {} : { cwd: item.cwd }),
      ...(item.commandActions === undefined ? {} : { commandActions: item.commandActions }),
    };
  }
  if (type === 'fileChange') {
    return {
      ...(item.changes === undefined ? {} : { changes: item.changes }),
    };
  }
  if (type === 'mcpToolCall') {
    return {
      ...(item.server === undefined ? {} : { server: item.server }),
      ...(item.tool === undefined ? {} : { tool: item.tool }),
      ...(item.arguments === undefined ? {} : { arguments: item.arguments }),
    };
  }
  if (type === 'webSearch') {
    return {
      ...(item.query === undefined ? {} : { query: item.query }),
      ...(item.action === undefined ? {} : { action: item.action }),
    };
  }
  if (type === 'dynamicToolCall') {
    return {
      ...(item.tool === undefined ? {} : { tool: item.tool }),
      ...(item.arguments === undefined ? {} : { arguments: item.arguments }),
    };
  }
  return {};
}

function codexToolResult(type: string, item: Record<string, unknown>): unknown {
  if (type === 'commandExecution') {
    return {
      ...(item.aggregatedOutput === undefined ? {} : { aggregatedOutput: item.aggregatedOutput }),
      ...(item.stderr === undefined ? {} : { stderr: item.stderr }),
      ...(item.exitCode === undefined ? {} : { exitCode: item.exitCode }),
      ...(item.durationMs === undefined ? {} : { duration: item.durationMs }),
      ...(item.status === undefined ? {} : { status: item.status }),
      ...(item.error === undefined ? {} : { error: item.error }),
    };
  }
  if (type === 'fileChange') {
    return {
      ...(item.status === undefined ? {} : { status: item.status }),
      ...(item.error === undefined ? {} : { error: item.error }),
    };
  }
  if (type === 'mcpToolCall' || type === 'dynamicToolCall') {
    if (item.result !== undefined && item.result !== null) {
      if (isRecord(item.result)) {
        const structured =
          item.result.structured ?? item.result.structuredContent;
        if ('content' in item.result || structured !== undefined) {
          return {
            ...item.result,
            ...(structured === undefined ? {} : { structured }),
          };
        }
        return { content: item.result };
      }
      return { content: item.result };
    }
    if (item.error !== undefined && item.error !== null) {
      const message =
        stringValue(item.error) ??
        stringValue(record(item.error).message) ??
        stringValue(record(item.error).additionalDetails);
      return {
        ...(message === undefined ? {} : { content: message }),
        error: item.error,
      };
    }
    return {};
  }
  if (type === 'webSearch') {
    return {
      ...(item.results === undefined ? {} : { results: item.results }),
      ...(item.status === undefined ? {} : { status: item.status }),
      ...(item.error === undefined ? {} : { error: item.error }),
    };
  }
  return {};
}

function toTranscriptItem(
  item: Record<string, unknown>,
  status: 'inProgress' | 'completed' | 'failed',
): TranscriptItem | null {
  const type = stringValue(item.type);
  if (type === undefined) return null;
  const id = stringValue(item.id) ?? randomUUID();
  const failed = status === 'failed';
  const base = {
    id,
    provider: 'openai',
    status,
    raw: item,
  };
  // Tool items carry normalized input/result only. Keeping the whole raw Codex
  // item here duplicated MCP arguments/output in durable lines and live events.
  const toolBase = {
    id,
    provider: 'openai',
    status,
  };
  if (type === 'commandExecution') {
    return {
      ...toolBase,
      type: 'toolCall',
      name: 'exec_command',
      kind: 'command',
      input: codexToolInput(type, item),
      ...(status === 'inProgress' ? {} : { result: codexToolResult(type, item) }),
      ...(failed ? { isError: true } : {}),
    };
  }
  if (type === 'fileChange') {
    return {
      ...toolBase,
      type: 'toolCall',
      name: 'apply_patch',
      kind: 'fileChange',
      input: codexToolInput(type, item),
      ...(status === 'inProgress' ? {} : { result: codexToolResult(type, item) }),
      ...(failed ? { isError: true } : {}),
    };
  }
  if (type === 'mcpToolCall') {
    const server = stringValue(item.server);
    const tool = stringValue(item.tool);
    return {
      ...toolBase,
      type: 'toolCall',
      name: server !== undefined && tool !== undefined ? `${server}.${tool}` : (tool ?? 'mcp'),
      kind: 'mcp',
      input: codexToolInput(type, item),
      ...(status === 'inProgress' ? {} : { result: codexToolResult(type, item) }),
      ...(failed ? { isError: true } : {}),
    };
  }
  if (type === 'webSearch') {
    return {
      ...toolBase,
      type: 'toolCall',
      name: 'web_search',
      kind: 'webSearch',
      input: codexToolInput(type, item),
      ...(status === 'inProgress' ? {} : { result: codexToolResult(type, item) }),
      ...(failed ? { isError: true } : {}),
    };
  }
  if (type === 'dynamicToolCall') {
    return {
      ...toolBase,
      type: 'toolCall',
      name: stringValue(item.tool) ?? 'dynamic_tool',
      kind: 'dynamic',
      input: codexToolInput(type, item),
      ...(status === 'inProgress' ? {} : { result: codexToolResult(type, item) }),
      ...(failed ? { isError: true } : {}),
    };
  }
  if (type === 'reasoning') {
    const encrypted = stringValue(item.encrypted_content);
    return {
      ...base,
      type: 'reasoning',
      summary: stringArray(item.summary),
      content: stringArray(item.content),
      ...(encrypted === undefined ? {} : { encrypted }),
    };
  }
  if (type === 'plan') {
    return { ...base, type: 'agentMessage', text: stringValue(item.text) ?? '' };
  }
  if (type === 'message' && stringValue(item.role) === 'assistant') {
    const content = Array.isArray(item.content) ? item.content : [];
    const text = content
      .map((block) => {
        const value = record(block);
        return stringValue(value.text) ?? '';
      })
      .join('');
    const phase = stringValue(item.phase);
    return {
      ...base,
      type: 'agentMessage',
      text,
      ...(phase === 'commentary' || phase === 'final_answer' ? { phase } : {}),
    };
  }
  if (type === 'agentMessage') {
    const phase = stringValue(item.phase);
    return {
      ...base,
      type: 'agentMessage',
      text: stringValue(item.text) ?? '',
      ...(phase === 'commentary' || phase === 'final_answer' ? { phase } : {}),
    };
  }
  if (isRedundantRawItem(type, item)) return null;
  return { ...base, type: 'raw', itemType: type, item };
}

function nativeCommandCatalog(): AgentCommand[] {
  return CODEX_NATIVE_COMMANDS.map((command) => ({
    name: command.name,
    description: command.description,
    ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
    builtin: true,
    source: 'codex',
  }));
}

function promptCommands(prompts: readonly CodexPrompt[]): AgentCommand[] {
  return prompts.map((prompt) => ({
    name: prompt.name,
    description: prompt.description,
    ...(prompt.argumentHint === undefined ? {} : { argumentHint: prompt.argumentHint }),
    source: 'codex-prompt',
  }));
}

export class CodexProviderAdapter implements ProviderAdapter {
  private openInput: OpenSessionInput | null = null;
  private client: CodexAppServerClient | null = null;
  private mode: 'native' | 'gateway' | null = null;
  private gatewayUrl: string | null = null;
  private gatewayToken: string | null = null;
  private codexHome: string | null = null;
  private threadId: string | undefined;
  private threadModel: string | undefined;
  /** Last cumulative token usage observed for the current thread. */
  private threadTotal: CodexUsageTotals | null = null;
  /** Most recent per-response token breakdown for context-window usage. */
  private threadLastUsage: CodexUsageTotals | null = null;
  private threadContextWindow: number | undefined;
  private collaborationModeKind: CodexModeKind = 'default';
  private experimentalApi = false;
  private experimentalRaw = false;
  private current: TurnState | null = null;
  private readonly pendingPermissions = new Map<string, (allow: boolean) => void>();
  private prompts: CodexPrompt[] | null = null;

  constructor(private readonly options: CodexProviderAdapterOptions) {}

  describe(): AgentDescriptor {
    return {
      id: 'codex',
      name: 'Codex',
      version: '0.1.0',
      provider: 'openai',
      inboundProtocol: 'openai_responses',
      switchMode: 'perTurn',
      execModeSwitch: 'restart',
      modelSwitchTiming: 'restart',
      capabilities: {
        toolCalling: true,
        vision: true,
        reasoning: true,
        modelSwitch: true,
        steering: true,
      },
      modes: CODEX_MODES,
      gatewayRouting: true,
      nativeContext: CODEX_NATIVE_CAPABILITIES,
      planApproval: {
        placement: 'post_turn',
        options: [
          {
            id: 'implement',
            label: 'Yes, implement this plan',
            kind: 'approve',
            targetMode: 'default',
          },
          {
            id: 'implement_fresh',
            label: 'Yes, clear context and implement',
            kind: 'approve',
            targetMode: 'default',
            freshContext: true,
            showContextUsage: true,
          },
          {
            id: 'stay',
            label: 'No, stay in Plan mode',
            kind: 'reject',
          },
        ],
        implementPrompt: 'Implement the plan.',
        freshContextPreamble:
          'Implement the following plan. You have no prior conversation context; the plan below is authoritative.',
      },
    };
  }

  transcriptSource(): TranscriptSource {
    return 'daemon-synthesis';
  }

  nativeContextCapabilities(): NativeContextCapabilities {
    return CODEX_NATIVE_CAPABILITIES;
  }

  nativeContextStatus(): NativeContextStatus {
    return this.threadId === undefined ? { state: 'none' } : { state: 'attached' };
  }

  async resumeNativeContext(
    input: NativeContextResumeInput,
  ): Promise<NativeContextResumeResult> {
    if (this.openInput === null) {
      return { ok: false, code: 'session_not_open', message: 'session is not open' };
    }
    if (this.threadId !== input.ref.nativeSessionId) {
      this.threadId = input.ref.nativeSessionId;
      this.threadTotal = null;
      this.threadLastUsage = null;
      this.threadContextWindow = undefined;
      this.threadModel = undefined;
      this.collaborationModeKind = 'default';
      if (this.client !== null) {
        await this.client.close();
        this.client = null;
      }
    }
    const turnInput: TurnInput = {
      sessionId: this.openInput.sessionId,
      turnId: '',
      agentId: 'codex',
      input: '',
      modelRef: input.modelRef,
      effort: 'medium',
      route: input.route,
      ...(input.gateway === undefined ? {} : { gateway: input.gateway }),
      nativeContext: input.ref,
    };
    try {
      await this.ensureClient(turnInput);
      await this.attachThread(turnInput);
      return { ok: true };
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'native_thread_missing') {
        // 让紧接着的 seed turn 从头建 thread，而不是再次 resume 缺失线程。
        this.threadId = undefined;
        this.threadTotal = null;
        this.threadLastUsage = null;
        this.threadContextWindow = undefined;
        this.threadModel = undefined;
        this.collaborationModeKind = 'default';
      }
      // 预检失败后关闭 client，让实际 turn 重新 ensure/attach，保持原有
      // fail-closed 语义；成功路径继续复用已 resume 的 client。
      if (this.client !== null) {
        await this.client.close();
        this.client = null;
      }
      return {
        ok: false,
        code: code ?? 'resume_failed',
        message: error instanceof Error ? error.message : 'codex thread resume failed',
      };
    }
  }

  async openSession(input: OpenSessionInput): Promise<void> {
    this.openInput = input;
    this.prompts = null;
    if (input.nativeContext !== undefined) {
      this.threadId = input.nativeContext.nativeSessionId;
      this.threadTotal = null;
      this.threadLastUsage = null;
      this.threadContextWindow = undefined;
    }
  }

  async listCommands(input: AgentCommandQuery): Promise<AgentCommandList> {
    const native = nativeCommandCatalog();
    if (input.cachedOnly) {
      return {
        commands: normalizeAgentCommands([
          ...native,
          ...promptCommands(this.prompts ?? []),
        ]),
        state: 'ready',
      };
    }
    try {
      const prompts = await this.loadPrompts(input.refresh === true);
      return {
        commands: normalizeAgentCommands([...native, ...promptCommands(prompts)]),
        state: 'ready',
      };
    } catch (error) {
      return {
        commands: normalizeAgentCommands([
          ...native,
          ...promptCommands(this.prompts ?? []),
        ]),
        state: 'error',
        code: 'prompt_load_failed',
        detail: error instanceof Error ? error.message : 'failed to read codex prompts',
      };
    }
  }

  private async loadPrompts(refresh: boolean): Promise<CodexPrompt[]> {
    if (!refresh && this.prompts !== null) {
      return this.prompts;
    }
    const prompts = await loadCodexPrompts(
      this.options.baseEnv === undefined ? {} : { env: this.options.baseEnv },
    );
    this.prompts = prompts;
    return prompts;
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    if (this.openInput === null) {
      yield { type: 'error', message: 'session is not open', code: 'worker_error' };
      return;
    }
    if (input.route === 'gateway' && input.gateway === undefined) {
      yield {
        type: 'error',
        message: 'gateway route requires gateway info',
        code: 'gateway_protocol_unsupported',
      };
      return;
    }
    const modeKind = codexModeKind(input.mode);
    if (modeKind === null) {
      yield {
        type: 'error',
        message: `mode not supported: ${input.mode ?? ''}`,
        code: 'invalid_mode',
      };
      return;
    }

    const intent = input.command === true ? parseCommandIntent(input.input) : undefined;
    const definition = intent === undefined ? null : findCodexNativeCommand(intent);
    const context =
      intent === undefined || definition === null
        ? null
        : this.nativeCommandContext(intent, definition);

    // Bare /status starts the app-server to read real Codex state, but must
    // never create or resume a native thread just for a read-only query.
    const bareStatus =
      context !== null &&
      context.command.name === 'status' &&
      context.args.length === 0 &&
      context.invalidArgs === undefined;
    if (bareStatus && input.context === undefined) {
      try {
        await this.ensureClient(input);
      } catch (error) {
        yield {
          type: 'error',
          message: error instanceof Error ? error.message : 'codex app-server failed',
          code: 'upstream_error',
        };
        return;
      }
      yield this.localCommandEvent(
        'status',
        '',
        await this.buildStatusOutput(input),
      );
      yield { type: 'completed', text: '' };
      return;
    }

    // Local commands without pending context need no app-server at all.
    if (
      context !== null &&
      input.context === undefined &&
      (context.local || context.invalidArgs !== undefined)
    ) {
      yield context.local
        ? await this.executeLocalCommand(context, input)
        : this.localCommandEvent(
            context.command.name,
            context.args,
            context.invalidArgs ?? '',
            { isError: true, code: 'command_invalid_argument' },
          );
      yield { type: 'completed', text: '' };
      return;
    }

    if (context?.reset === true) {
      yield* this.runResetCommand(input, context);
      return;
    }

    if (input.freshNativeContext === true) {
      // A fresh implementation turn must not resume the plan thread, even
      // though the Daemon still sends the old native ref for the ledger.
      this.threadId = undefined;
      this.threadTotal = null;
      this.threadLastUsage = null;
      this.threadContextWindow = undefined;
      this.threadModel = undefined;
      this.collaborationModeKind = 'default';
      if (this.client !== null) {
        await this.client.close();
        this.client = null;
      }
    } else if (input.nativeContext !== undefined) {
      const requested = input.nativeContext.nativeSessionId;
      if (this.threadId !== requested) {
        this.threadId = requested;
        this.threadTotal = null;
        this.threadLastUsage = null;
        this.threadContextWindow = undefined;
        this.threadModel = undefined;
        this.collaborationModeKind = 'default';
        if (this.client !== null) {
          await this.client.close();
          this.client = null;
        }
      }
    } else if (input.context?.mode === 'seed') {
      this.threadId = undefined;
      this.threadTotal = null;
      this.threadLastUsage = null;
      this.threadContextWindow = undefined;
      this.threadModel = undefined;
      this.collaborationModeKind = 'default';
      if (this.client !== null) {
        await this.client.close();
        this.client = null;
      }
    }
    try {
      await this.ensureSession(input);
    } catch (error) {
      yield {
        type: 'error',
        message: error instanceof Error ? error.message : 'codex app-server failed',
        code: (error as { code?: string }).code ?? 'upstream_error',
      };
      return;
    }

    const queue = new AsyncQueue<AgentEvent>();
    const state = this.newTurnState(queue, input.turnId);
    state.modeKind = modeKind;
    if (input.freshNativeContext === true) state.freshNativeContext = true;
    this.current = state;
    this.startCompactionWatcher(state);
    try {
      await this.runSessionTurn(state, input, modeKind, context);
    } catch (error) {
      if (!state.terminal) {
        queue.push({
          type: 'error',
          message: error instanceof Error ? error.message : 'codex turn failed',
          code: 'upstream_error',
        });
        state.terminal = true;
        queue.end();
      }
    }
    try {
      for await (const event of queue) {
        if (event.type === 'completed' || event.type === 'error') {
          for (const observation of this.drainCompactionWatcher(state)) {
            yield {
              type: 'context_compaction',
              ...(observation.summary === undefined ? {} : { summary: observation.summary }),
            };
          }
        }
        yield event;
        if (event.type === 'completed' || event.type === 'error') return;
      }
    } finally {
      this.stopCompactionWatcher(state);
    }
  }

  private startCompactionWatcher(state: TurnState): void {
    if (this.codexHome === null || this.threadId === undefined || this.threadId.length === 0) {
      return;
    }
    state.compactionWatcher = createCodexCompactionWatcher({
      codexHome: this.codexHome,
      threadId: this.threadId,
    });
    state.compactionTimer = setInterval(() => this.pollCompaction(state), 250);
    state.compactionTimer.unref?.();
  }

  private pollCompaction(state: TurnState): void {
    if (state.terminal) return;
    const observations = state.compactionWatcher?.poll() ?? [];
    for (const observation of observations) {
      state.queue.push({
        type: 'context_compaction',
        ...(observation.summary === undefined ? {} : { summary: observation.summary }),
      });
    }
  }

  private drainCompactionWatcher(state: TurnState): CodexCompactionObservation[] {
    const observations = state.compactionWatcher?.poll() ?? [];
    this.stopCompactionWatcher(state);
    return observations;
  }

  private stopCompactionWatcher(state: TurnState): void {
    if (state.compactionTimer !== undefined) {
      clearInterval(state.compactionTimer);
      state.compactionTimer = undefined;
    }
    state.compactionWatcher?.dispose();
    state.compactionWatcher = undefined;
  }

  private nativeCommandContext(
    intent: CommandIntent,
    command: CodexNativeCommandDefinition,
  ): NativeCommandContext {
    const args = intent.args.trim();
    let invalidArgs: string | undefined;
    let reviewTarget: CodexReviewTarget | undefined;
    if (!command.acceptsArguments && args.length > 0) {
      invalidArgs = formatInvalidArguments(command.name);
    } else if (command.name === 'review') {
      const parsed = parseReviewTarget(args);
      if (parsed.ok) reviewTarget = parsed.target;
      else invalidArgs = parsed.message;
    }
    return {
      intent,
      command,
      args,
      local: CODEX_LOCAL_COMMANDS.has(command.name),
      reset:
        (command.name === 'clear' || command.name === 'new') && args.length === 0,
      ...(invalidArgs === undefined ? {} : { invalidArgs }),
      ...(reviewTarget === undefined ? {} : { reviewTarget }),
    };
  }

  private newTurnState(queue: AsyncQueue<AgentEvent>, ownerTurnId: string): TurnState {
    return {
      queue,
      ownerTurnId,
      turnId: '',
      usage: null,
      usageSeen: 0,
      lastTotal: this.threadTotal,
      terminal: false,
      started: false,
    };
  }

  private localCommandEvent(
    name: string,
    args: string,
    output: string,
    options: { isError?: boolean; code?: string } = {},
  ): Extract<AgentEvent, { type: 'local_command' }> {
    return {
      type: 'local_command',
      name,
      ...(args.length === 0 ? {} : { args }),
      output: capLocalCommandOutput(output),
      ...(options.isError === true ? { isError: true } : {}),
      ...(options.code === undefined ? {} : { code: options.code }),
    };
  }

  private async executeLocalCommand(
    context: NativeCommandContext,
    input: TurnInput,
  ): Promise<Extract<AgentEvent, { type: 'local_command' }>> {
    const name = context.command.name;
    const args = context.args;
    if (!context.command.acceptsArguments && args.length > 0) {
      return this.localCommandEvent(name, args, formatInvalidArguments(name), {
        isError: true,
        code: 'command_invalid_argument',
      });
    }
    const workspace = this.openInput?.workspacePath ?? process.cwd();
    switch (name) {
      case 'pwd':
        return this.localCommandEvent(name, args, workspace);
      case 'status':
        return this.localCommandEvent(
          name,
          args,
          await this.buildStatusOutput(input),
        );
      case 'usage':
        return this.localCommandEvent(
          name,
          args,
          formatUsage(this.threadTotal === null ? null : usageOfTotals(this.threadTotal, 1)),
        );
      case 'diff': {
        const result = await collectCodexDiff({ workspace });
        return this.localCommandEvent(name, args, result.text, {
          ...(result.isError === true ? { isError: true } : {}),
          ...(result.code === undefined ? {} : { code: result.code }),
        });
      }
      default:
        return this.localCommandEvent(name, args, `/${name} is not a local command.`, {
          isError: true,
          code: 'command_unsupported',
        });
    }
  }

  private async buildStatusOutput(input: TurnInput): Promise<string> {
    const workspace = this.openInput?.workspacePath ?? process.cwd();
    const client = this.client;
    const unavailable: string[] = [];

    let config: Record<string, unknown> | null = null;
    if (client === null) {
      unavailable.push('config (app-server not running)');
    } else {
      try {
        config = record(
          record(
            await client.request('config/read', {
              cwd: workspace,
              includeLayers: false,
            }),
          ).config,
        );
      } catch (error) {
        unavailable.push(`config (${statusFailureReason(error)})`);
      }
    }

    let account: string | undefined;
    if (client === null) {
      unavailable.push('account (app-server not running)');
    } else {
      try {
        account = formatStatusAccount(
          await client.request('account/read', { refreshToken: false }),
        );
      } catch (error) {
        unavailable.push(`account (${statusFailureReason(error)})`);
      }
    }

    let rateLimits: CodexStatusRateLimit[] = [];
    if (client === null) {
      unavailable.push('rate limits (app-server not running)');
    } else {
      try {
        rateLimits = statusRateLimits(
          await client.request('account/rateLimits/read', {
            excludeResetCreditDetails: true,
          }),
        );
      } catch (error) {
        unavailable.push(`rate limits (${statusFailureReason(error)})`);
      }
    }

    const model =
      this.threadModel ??
      stringValue(config?.model) ??
      (input.modelRef.modelId === 'default' ? undefined : input.modelRef.modelId);
    const provider = stringValue(config?.model_provider);
    const reasoning = stringValue(config?.model_reasoning_effort);
    const approval = formatApprovalPolicy(config?.approval_policy);
    const sandbox = formatSandboxMode(config?.sandbox_mode);
    const permissions =
      approval === undefined && sandbox === undefined
        ? undefined
        : [approval, sandbox]
            .filter((value): value is string => value !== undefined)
            .join(' / ');

    const windowTokens =
      numberValue(config?.model_context_window) ?? this.threadContextWindow;
    const usedTokens =
      this.threadId !== undefined && this.threadLastUsage !== null
        ? this.threadLastUsage.inputTokens + this.threadLastUsage.outputTokens
        : undefined;
    const contextWindow =
      windowTokens === undefined || usedTokens === undefined
        ? undefined
        : { usedTokens, windowTokens };
    const usage =
      this.threadId !== undefined && this.threadTotal !== null
        ? {
            inputTokens: this.threadTotal.inputTokens,
            cachedInputTokens: this.threadTotal.cachedInputTokens,
            outputTokens: this.threadTotal.outputTokens,
          }
        : undefined;

    return formatStatus({
      ...(model === undefined ? {} : { model }),
      ...(provider === undefined ? {} : { provider }),
      ...(reasoning === undefined ? {} : { reasoning }),
      route: input.route,
      mode: codexModeId(input.mode),
      workspace,
      ...(permissions === undefined ? {} : { permissions }),
      ...(account === undefined ? {} : { account }),
      ...(rateLimits.length === 0 ? {} : { rateLimits }),
      threadAttached: this.threadId !== undefined,
      ...(usage === undefined ? {} : { usage }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(unavailable.length === 0 ? {} : { unavailable }),
    });
  }

  private async *runResetCommand(
    input: TurnInput,
    context: NativeCommandContext,
  ): AsyncIterable<AgentEvent> {
    try {
      await this.ensureClient(input);
    } catch (error) {
      yield {
        type: 'error',
        message: error instanceof Error ? error.message : 'codex app-server failed',
        code: 'upstream_error',
      };
      return;
    }
    const queue = new AsyncQueue<AgentEvent>();
    const state = this.newTurnState(queue, input.turnId);
    this.current = state;
    try {
      await this.restartThread(input, context.command.name as 'clear' | 'new');
      if (!state.terminal) {
        const threadId = this.threadId;
        if (threadId === undefined) throw new Error('codex thread id is missing');
        queue.push({
          type: 'native_context',
          action: 'bound',
          ref: buildNativeContextRef(
            input,
            threadId,
            'codex-thread',
            this.openInput?.workspacePath ?? process.cwd(),
          ),
        });
        queue.push(
          this.localCommandEvent(
            context.command.name,
            '',
            context.command.name === 'clear'
              ? 'Conversation cleared. Started a new Codex thread.'
              : 'Started a new Codex thread.',
          ),
        );
        queue.push({ type: 'completed', text: '' });
        state.terminal = true;
        queue.end();
      }
    } catch (error) {
      if (!state.terminal) {
        queue.push({
          type: 'error',
          message: error instanceof Error ? error.message : 'codex thread/start failed',
          code: 'upstream_error',
        });
        state.terminal = true;
        queue.end();
      }
    }
    for await (const event of queue) {
      yield event;
      if (event.type === 'completed' || event.type === 'error') return;
    }
  }

  private async runSessionTurn(
    state: TurnState,
    input: TurnInput,
    modeKind: CodexModeKind,
    context: NativeCommandContext | null,
  ): Promise<void> {
    const queue = state.queue;
    state.modeKind = modeKind;
    if (context !== null) {
      state.nativeCommand = true;
      if (context.command.name === 'compact' || context.command.name === 'review') {
        state.command = {
          kind: context.command.name,
          name: context.command.name,
          ...(context.args.length === 0 ? {} : { args: context.args }),
          ...(context.reviewTarget === undefined
            ? {}
            : { reviewTarget: context.reviewTarget }),
        };
      }
    }
    let effectiveText = input.input;
    if (context === null) {
      if (input.input.startsWith('/')) {
        const prompts = await this.loadPrompts(false).catch(() => [] as CodexPrompt[]);
        const matched = matchCodexPrompt(input.input, prompts);
        if (matched !== null) {
          effectiveText = expandCodexPrompt(matched.prompt, matched.args);
        }
      }
    } else if (context.command.name === 'init') {
      effectiveText = CODEX_INIT_PROMPT;
    }

    const willStartModelTurn =
      context?.invalidArgs === undefined &&
      (context === null || context.command.name === 'init');
    if (willStartModelTurn && modeKind === 'plan' && !this.experimentalApi) {
      queue.push({
        type: 'error',
        message: 'codex app-server does not support experimental plan mode',
        code: 'upstream_error',
      });
      state.terminal = true;
      queue.end();
      return;
    }

    if (this.threadId === undefined) {
      throw new Error('codex thread is not available');
    }
    if (input.context !== undefined) {
      const codexContext = boundCodexContext(input.context);
      let delivered = false;
      if (this.client !== null) {
        try {
          const outcome = await injectCodexItems(
            this.client,
            this.threadId,
            [transferMarker(input.context.digest), ...contextBundleToCodexItems(codexContext)],
            this.experimentalRaw,
          );
          delivered = outcome !== 'none';
        } catch (error) {
          if (state.nativeCommand === true) {
            queue.push({
              type: 'error',
              message:
                error instanceof Error ? error.message : 'codex context handoff failed',
              code: 'context_handoff_failed',
            });
            state.terminal = true;
            queue.end();
            return;
          }
        }
      }
      if (!delivered) {
        const contextText = renderContextText(codexContext);
        if (contextText.length > 0) {
          if (state.nativeCommand === true) {
            queue.push({
              type: 'error',
              message: 'codex context handoff failed',
              code: 'context_handoff_failed',
            });
            state.terminal = true;
            queue.end();
            return;
          }
          // Custom prompts were expanded into effectiveText above; prefixing the
          // expanded prompt preserves their semantics, unlike sending /name raw.
          effectiveText = `${contextText}\n\n${effectiveText}`;
        }
      }
    }
    if (state.terminal) return;
    queue.push({
      type: 'native_context',
      action:
        state.freshNativeContext === true || input.nativeContext === undefined
          ? 'bound'
          : 'resumed',
      ref: buildNativeContextRef(
        input,
        this.threadId,
        'codex-thread',
        this.openInput?.workspacePath ?? process.cwd(),
      ),
    });
    if (state.terminal) return;

    if (context !== null && context.invalidArgs !== undefined) {
      queue.push(
        this.localCommandEvent(
          context.command.name,
          context.args,
          context.invalidArgs,
          { isError: true, code: 'command_invalid_argument' },
        ),
      );
      queue.push({ type: 'completed', text: '' });
      state.terminal = true;
      queue.end();
      return;
    }
    if (context !== null && context.local) {
      queue.push(await this.executeLocalCommand(context, input));
      queue.push({ type: 'completed', text: '' });
      state.terminal = true;
      queue.end();
      return;
    }
    if (context !== null && context.command.name === 'compact') {
      state.started = true;
      state.rpcThreadId = this.threadId;
      try {
        await this.client?.request('thread/compact/start', { threadId: this.threadId });
      } catch (error) {
        if (this.handleCommandRpcError(state, error, context)) return;
        throw error;
      }
      return;
    }
    if (context !== null && context.command.name === 'review') {
      const target = context.reviewTarget;
      if (target === undefined) throw new Error('codex review target is missing');
      state.started = true;
      let response: Record<string, unknown>;
      try {
        response = record(
          await this.client?.request('review/start', {
            threadId: this.threadId,
            target,
            delivery: 'inline',
          }),
        );
      } catch (error) {
        if (this.handleCommandRpcError(state, error, context)) return;
        throw error;
      }
      const turn = record(response.turn);
      state.turnId = stringValue(turn.id) ?? '';
      if (state.turnId.length === 0) throw new Error('codex review turn id is missing');
      state.rpcThreadId = stringValue(response.reviewThreadId) ?? this.threadId;
      if (state.command !== undefined) {
        state.command.reviewTarget = target;
        if (state.rpcThreadId !== undefined) {
          state.command.reviewThreadId = state.rpcThreadId;
        }
      }
      return;
    }

    const model = input.modelRef.modelId === 'default' ? undefined : input.modelRef.modelId;
    const needsCollaborationMode =
      modeKind === 'plan' || this.collaborationModeKind === 'plan';
    const modeModel = model ?? this.threadModel;
    if (needsCollaborationMode && modeModel === undefined) {
      throw new Error('codex thread model is not available');
    }
    const collaborationMode =
      needsCollaborationMode && modeModel !== undefined
        ? codexCollaborationMode(modeKind, modeModel, input.effort)
        : undefined;
    // Injection notifications are delivered before this request; from here on
    // every notification belongs to the turn that is about to start.
    state.started = true;
    state.rpcThreadId = this.threadId;
    const response = record(
      await this.client?.request('turn/start', {
        threadId: this.threadId,
        input: [{ type: 'text', text: effectiveText }],
        ...(model === undefined ? {} : { model }),
        effort: input.effort,
        approvalsReviewer: codexApprovalsReviewer(input.mode),
        ...(collaborationMode === undefined ? {} : { collaborationMode }),
      }),
    );
    const turn = record(response.turn);
    state.turnId = stringValue(turn.id) ?? '';
    if (state.turnId.length === 0) throw new Error('codex turn id is missing');
    this.collaborationModeKind = modeKind;
    if (model !== undefined) this.threadModel = model;
  }

  private handleCommandRpcError(
    state: TurnState,
    error: unknown,
    context: NativeCommandContext,
  ): boolean {
    const code = (error as { code?: unknown } | null)?.code;
    const message = error instanceof Error ? error.message : String(error);
    const unsupported =
      code === -32601 ||
      /method not found|unknown variant|requires experimentalApi/i.test(message);
    const invalid = code === -32602;
    if (!unsupported && !invalid) return false;
    state.queue.push(
      this.localCommandEvent(
        context.command.name,
        context.args,
        unsupported
          ? `Codex app-server does not support /${context.command.name}: ${message}`
          : `Invalid /${context.command.name} request: ${message}`,
        {
          isError: true,
          code: unsupported ? 'command_unsupported' : 'command_invalid_argument',
        },
      ),
    );
    state.queue.push({ type: 'completed', text: '' });
    state.terminal = true;
    state.queue.end();
    return true;
  }

  async respondPermission(requestId: string, allow: boolean): Promise<void> {
    const resolve = this.pendingPermissions.get(requestId);
    this.pendingPermissions.delete(requestId);
    resolve?.(allow);
  }

  async steer(input: SteerTurnInput): Promise<void> {
    const state = this.current;
    if (
      this.client === null ||
      state === null ||
      state.terminal ||
      !state.started ||
      state.turnId.length === 0 ||
      state.ownerTurnId !== input.turnId
    ) {
      throw new Error('no active turn to steer');
    }
    if (!this.experimentalApi) {
      throw new Error('codex steering requires the experimental API');
    }
    const threadId = state.rpcThreadId ?? this.threadId;
    if (threadId === undefined) throw new Error('codex thread is not available');
    await this.client.request('turn/steer', {
      threadId,
      clientUserMessageId: input.clientMessageId,
      expectedTurnId: state.turnId,
      input: [{ type: 'text', text: input.input }],
    });
  }

  async interrupt(): Promise<void> {
    const state = this.current;
    const threadId = state?.rpcThreadId ?? this.threadId;
    if (
      state !== null &&
      this.client !== null &&
      threadId !== undefined &&
      state.turnId.length > 0
    ) {
      try {
        await this.client.request('turn/interrupt', {
          threadId,
          turnId: state.turnId,
        });
      } catch {
        // fall through to local cancellation
      }
    }
    for (const resolve of this.pendingPermissions.values()) resolve(false);
    this.pendingPermissions.clear();
    if (state !== null && !state.terminal) {
      state.queue.push({ type: 'error', message: 'turn interrupted', code: 'canceled' });
      state.terminal = true;
      state.queue.end();
    }
  }

  async close(): Promise<void> {
    await this.interrupt();
    const client = this.client;
    this.client = null;
    this.gatewayUrl = null;
    this.gatewayToken = null;
    if (client !== null) await client.close();
    // Keep CODEX_HOME and the native thread so the Daemon can resume them.
    this.openInput = null;
    this.codexHome = null;
    this.threadId = undefined;
    this.threadTotal = null;
    this.threadLastUsage = null;
    this.threadContextWindow = undefined;
    this.current = null;
  }

  async switchModel(_ref: ModelRef, _effort: EffortLevel): Promise<SwitchResult> {
    return { ok: true };
  }

  async health(): Promise<AgentHealth> {
    return { ok: this.client !== null };
  }

  private async ensureSession(input: TurnInput): Promise<void> {
    const reused = await this.ensureClient(input);
    // A reused app-server may still have no thread (e.g. a preflight cleared a
    // missing rollout); attach in that case instead of assuming a binding.
    if (!reused || this.threadId === undefined) await this.attachThread(input);
  }

  /** Returns true when an already-initialized client for this route is reused. */
  private async ensureClient(input: TurnInput): Promise<boolean> {
    const mode = input.route;
    const gatewayUrl = input.gateway?.url ?? null;
    const gatewayToken = input.gateway?.token ?? null;
    if (
      this.client !== null &&
      this.mode === mode &&
      this.gatewayUrl === gatewayUrl &&
      this.gatewayToken === gatewayToken
    ) {
      return true;
    }
    if (this.client !== null) {
      await this.client.close();
      this.client = null;
    }
    const config = buildCodexConfig({
      home: this.options.home,
      sessionId: input.sessionId,
      route: mode,
      ...(input.gateway === undefined ? {} : { gateway: input.gateway }),
      modelId: input.modelRef.modelId,
      ...(this.options.baseEnv === undefined ? {} : { baseEnv: this.options.baseEnv }),
    });
    if (config.configDir !== null && config.configToml !== null) {
      await mkdir(config.configDir, { recursive: true });
      await writeFile(`${config.configDir}/config.toml`, config.configToml, { mode: 0o600 });
    }
    const envCodexHome = stringValue(config.env.CODEX_HOME)?.trim() ?? '';
    this.codexHome =
      config.configDir ?? (envCodexHome.length > 0 ? envCodexHome : join(homedir(), '.codex'));
    const client = new CodexAppServerClient({
      ...(this.options.command === undefined ? {} : { command: this.options.command }),
      ...(this.options.args === undefined ? {} : { args: this.options.args }),
      env: config.env,
      ...(this.openInput === null ? {} : { cwd: this.openInput.workspacePath }),
      onNotification: (method, params) => this.handleNotification(method, params),
      onServerRequest: (method, params) => this.handleServerRequest(method, params),
      onExit: () => {
        this.client = null;
        this.gatewayUrl = null;
        this.gatewayToken = null;
        const state = this.current;
        if (state !== null && !state.terminal) {
          state.queue.push({
            type: 'error',
            message: 'codex app-server exited',
            code: 'worker_exit',
          });
          state.terminal = true;
          state.queue.end();
        }
      },
    });
    await client.start();
    this.experimentalApi = true;
    try {
      await client.request('initialize', {
        clientInfo: { name: 'agentgo', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      });
    } catch {
      await client.request('initialize', {
        clientInfo: { name: 'agentgo', version: '1.0.0' },
      });
      this.experimentalApi = false;
    }
    this.experimentalRaw =
      this.experimentalApi && process.env.AGENTGO_CODEX_EXPERIMENTAL_RAW !== '0';
    this.client = client;
    this.mode = mode;
    this.gatewayUrl = gatewayUrl;
    this.gatewayToken = gatewayToken;
    return false;
  }

  private async attachThread(input: TurnInput): Promise<void> {
    const client = this.client;
    if (client === null) throw new Error('codex app-server is not running');
    const model = input.modelRef.modelId === 'default' ? undefined : input.modelRef.modelId;
    // Native turns must use the built-in official OpenAI provider. Codex
    // rejects user overrides of built-in provider ids, so this parameter is
    // enough to ignore `model_provider = "..."` from the user config.
    const modelProvider = input.route === 'gateway' ? 'agentgo' : 'openai';
    if (this.threadId !== undefined) {
      // Codex 0.167 does not enable raw events on resume.
      this.experimentalRaw = false;
      let response: Record<string, unknown>;
      try {
        response = record(
          await client.request('thread/resume', {
            threadId: this.threadId,
            ...(model === undefined ? {} : { model }),
            modelProvider,
            approvalsReviewer: codexApprovalsReviewer(input.mode),
          }),
        );
      } catch (error) {
        if (isMissingRolloutError(error)) {
          throw nativeThreadMissingError(
            error instanceof Error ? error.message : 'codex thread rollout not found',
          );
        }
        throw error;
      }
      this.threadModel = stringValue(response.model) ?? this.threadModel;
      const resumedKind = stringValue(record(response.collaborationMode).mode);
      this.collaborationModeKind = resumedKind === 'plan' ? 'plan' : 'default';
    } else {
      const response = await this.startThread(input, {});
      this.applyThreadStartResponse(response);
    }
  }

  private threadStartParams(
    input: TurnInput,
    extras: Record<string, unknown>,
    withRaw: boolean,
  ): Record<string, unknown> {
    const model = input.modelRef.modelId === 'default' ? undefined : input.modelRef.modelId;
    const modelProvider = input.route === 'gateway' ? 'agentgo' : 'openai';
    return {
      cwd: this.openInput?.workspacePath,
      approvalPolicy: 'on-request',
      approvalsReviewer: codexApprovalsReviewer(input.mode),
      sandbox: 'workspace-write',
      ...(withRaw && this.experimentalRaw ? { experimentalRawEvents: true } : {}),
      ...(model === undefined ? {} : { model }),
      modelProvider,
      ...extras,
    };
  }

  private async startThread(
    input: TurnInput,
    extras: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const client = this.client;
    if (client === null) throw new Error('codex app-server is not running');
    let withRaw = this.experimentalRaw;
    let extraParams = { ...extras };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return record(
          await client.request(
            'thread/start',
            this.threadStartParams(input, extraParams, withRaw),
          ),
        );
      } catch (error) {
        if (withRaw) {
          withRaw = false;
          this.experimentalRaw = false;
          continue;
        }
        const message = error instanceof Error ? error.message : String(error);
        if (Object.keys(extraParams).length > 0 && message.includes('sessionStartSource')) {
          extraParams = {};
          continue;
        }
        throw error;
      }
    }
    throw new Error('codex thread/start failed');
  }

  private applyThreadStartResponse(response: Record<string, unknown>): void {
    const thread = record(response.thread);
    const nextThreadId = stringValue(thread.id);
    if (nextThreadId === undefined) throw new Error('codex thread id is missing');
    if (nextThreadId !== this.threadId) {
      this.threadTotal = null;
      this.threadLastUsage = null;
      this.threadContextWindow = undefined;
    }
    this.threadId = nextThreadId;
    this.threadModel = stringValue(response.model) ?? stringValue(thread.model);
    this.collaborationModeKind = 'default';
  }

  private async restartThread(input: TurnInput, name: 'clear' | 'new'): Promise<void> {
    const extras = name === 'clear' ? { sessionStartSource: 'clear' } : {};
    const response = await this.startThread(input, extras);
    this.applyThreadStartResponse(response);
  }

  private planStreamFilter(
    state: TurnState,
    itemId: string | undefined,
  ): ProposedPlanStreamFilter {
    const key = itemId ?? '';
    const streams = (state.planStreams ??= new Map<string, ProposedPlanStreamFilter>());
    let filter = streams.get(key);
    if (filter === undefined) {
      filter = new ProposedPlanStreamFilter();
      streams.set(key, filter);
    }
    return filter;
  }

  /**
   * Codex wraps the official plan in `<proposed_plan>` tags so clients render
   * it specially. The plan card already renders the plan item, so hide the
   * tagged copy from the transcript and keep only surrounding prose.
   */
  private sanitizePlanText(
    state: TurnState,
    itemId: string,
    text: string,
    completed: boolean,
  ): string | null {
    if (completed) state.planStreams?.delete(itemId);
    const extraction = extractProposedPlans(text);
    const plan = extraction.plans.at(-1)?.trim();
    if (
      plan !== undefined &&
      plan.length > 0 &&
      (state.proposedPlan === undefined || state.proposedPlan.trim().length === 0)
    ) {
      state.proposedPlan = plan;
    }
    if (extraction.text.trim().length === 0) return null;
    return extraction.text;
  }

  /**
   * Codex app-server multiplexes notifications for every thread on the same
   * connection, including sub-agent threads spawned during a turn. Their
   * `turn/started` / `turn/completed` notifications carry `{ threadId, turn }`
   * rather than a top-level `turnId`; accepting one would end the main turn
   * while Codex is still working. Only notifications for the active thread and
   * turn may affect the current turn state.
   */
  private belongsToCurrentTurn(state: TurnState, data: Record<string, unknown>): boolean {
    const expectedThreadId = state.rpcThreadId ?? this.threadId;
    const notificationThreadId = stringValue(data.threadId);
    if (
      notificationThreadId !== undefined &&
      expectedThreadId !== undefined &&
      notificationThreadId !== expectedThreadId
    ) {
      return false;
    }
    const turn = record(data.turn);
    const notificationTurnId = stringValue(data.turnId) ?? stringValue(turn.id);
    if (
      notificationTurnId !== undefined &&
      state.turnId.length > 0 &&
      notificationTurnId !== state.turnId
    ) {
      return false;
    }
    return true;
  }

  private handleNotification(method: string, params: unknown): void {
    const state = this.current;
    if (state === null || state.terminal || !state.started) return;
    const data = record(params);
    if (!this.belongsToCurrentTurn(state, data)) return;
    switch (method) {
      case 'turn/started': {
        const turn = record(data.turn);
        const id = stringValue(turn.id);
        if (state.turnId.length === 0 && id !== undefined) state.turnId = id;
        return;
      }
      case 'item/agentMessage/delta':
      case 'item/plan/delta': {
        const delta = stringValue(data.delta);
        const itemId = stringValue(data.itemId);
        if (delta !== undefined && delta.length > 0) {
          if (method === 'item/plan/delta') {
            state.proposedPlan = `${state.proposedPlan ?? ''}${delta}`;
          }
          if (method === 'item/agentMessage/delta' && state.command?.kind === 'review') {
            state.command.reviewStreamedText =
              (state.command.reviewStreamedText ?? '') + delta;
          }
          const text =
            method === 'item/agentMessage/delta' && state.modeKind === 'plan'
              ? this.planStreamFilter(state, itemId).push(delta)
              : delta;
          if (text.length > 0) {
            state.queue.push({
              type: 'delta',
              text,
              provider: 'openai',
              ...(itemId === undefined ? {} : { itemId }),
            });
          }
        }
        return;
      }
      case 'item/started': {
        const raw = record(data.item);
        if (this.interceptCommandItem(state, 'item/started', raw)) return;
        const item = toTranscriptItem(raw, 'inProgress');
        if (item === null) return;
        if (state.modeKind === 'plan' && item.type === 'agentMessage') {
          const text = this.sanitizePlanText(state, item.id, item.text, false);
          if (text === null) return;
          state.queue.push({ type: 'item_started', item: { ...item, text } });
          return;
        }
        state.queue.push({ type: 'item_started', item });
        return;
      }
      case 'item/completed': {
        const raw = record(data.item);
        if (this.interceptCommandItem(state, 'item/completed', raw)) return;
        if (stringValue(raw.type) === 'plan') {
          const text = stringValue(raw.text);
          if (text !== undefined && text.trim().length > 0) state.proposedPlan = text;
        }
        if (
          state.command?.kind === 'review' &&
          stringValue(raw.type) === 'agentMessage' &&
          (state.command.reviewStreamedText ?? '').length === 0
        ) {
          const text = stringValue(raw.text);
          if (text !== undefined && text.length > 0) {
            state.command.reviewStreamedText = text;
          }
        }
        const itemStatus = stringValue(raw.status) === 'failed' ? 'failed' : 'completed';
        const item = toTranscriptItem(raw, itemStatus);
        if (item === null) return;
        if (state.modeKind === 'plan' && item.type === 'agentMessage') {
          const text = this.sanitizePlanText(state, item.id, item.text, true);
          if (text === null) return;
          state.queue.push({ type: 'item_completed', item: { ...item, text } });
          return;
        }
        state.queue.push({ type: 'item_completed', item });
        return;
      }
      case 'rawResponseItem/completed': {
        if (!this.experimentalRaw) return;
        const item = record(data.item);
        const type = stringValue(item.type);
        if (type === 'reasoning') {
          const encrypted = stringValue(item.encrypted_content);
          state.queue.push({
            type: 'item_completed',
            item: {
              type: 'reasoning',
              id: stringValue(item.id) ?? randomUUID(),
              provider: 'openai',
              status: 'completed',
              summary: reasoningText(item.summary),
              content: reasoningText(item.content),
              ...(encrypted === undefined ? {} : { encrypted }),
              raw: item,
            },
          });
          return;
        }
        if (type === 'message' && stringValue(item.role) === 'assistant') {
          const content = Array.isArray(item.content) ? item.content : [];
          const text = content
            .map((block) => stringValue(record(block).text) ?? '')
            .join('');
          const id = stringValue(item.id) ?? randomUUID();
          const visible =
            state.modeKind === 'plan'
              ? this.sanitizePlanText(state, id, text, true)
              : text;
          if (visible === null) return;
          const phase = stringValue(item.phase);
          state.queue.push({
            type: 'item_completed',
            item: {
              type: 'agentMessage',
              id,
              provider: 'openai',
              status: 'completed',
              text: visible,
              ...(phase === 'commentary' || phase === 'final_answer' ? { phase } : {}),
            },
          });
          return;
        }
        // Experimental raw response items are supplemental: reasoning and
        // assistant text add information, while everything else (function
        // calls/outputs, user/developer message echoes) is already covered by
        // the stable item/* stream or has no Claude Code message equivalent.
        return;
      }
      case 'thread/tokenUsage/updated': {
        const tokenUsage = record(data.tokenUsage);
        const total = codexUsageTotals(tokenUsage.total);
        const last = codexUsageTotals(tokenUsage.last);
        const contextWindow = numberValue(tokenUsage.modelContextWindow);
        if (contextWindow !== undefined) this.threadContextWindow = contextWindow;
        if (last !== null) {
          this.threadLastUsage = last;
          state.contextUsage = {
            usedTokens: last.inputTokens + last.outputTokens,
            ...(contextWindow === undefined ? {} : { windowTokens: contextWindow }),
          };
          state.queue.push({
            type: 'context_usage',
            usedTokens: last.inputTokens + last.outputTokens,
            ...(contextWindow === undefined ? {} : { windowTokens: contextWindow }),
          });
        }
        if (total !== null) {
          // `total` is thread-cumulative. Emit the delta since the previous
          // observation so each model response becomes one usage record.
          const baseline =
            state.lastTotal ??
            (last === null
              ? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
              : subtractUsage(total, last));
          const delta = subtractUsage(total, baseline);
          state.lastTotal = total;
          this.threadTotal = total;
          state.usage = null;
          state.usageSeen += 1;
          state.queue.push({ type: 'usage', ...usageOfTotals(delta, 1) });
          return;
        }
        if (last !== null) state.usage = usageOfTotals(last, 1);
        return;
      }
      case 'turn/completed': {
        const turn = record(data.turn);
        const status = stringValue(turn.status);
        if (state.usageSeen === 0 && state.usage !== null) {
          state.queue.push({ type: 'usage', ...state.usage });
        }
        if (state.command !== undefined) {
          this.collectCommandTurnItems(state, turn);
          const command = state.command;
          if (status === 'completed') {
            const rawReview = command.reviewOutput?.trim() ?? '';
            const streamed = command.reviewStreamedText?.trim() ?? '';
            const reviewAlreadyStreamed =
              streamed.length > 0 &&
              (rawReview.length === 0 ||
                rawReview === streamed ||
                rawReview.includes(streamed) ||
                streamed.includes(rawReview));
            state.queue.push(
              this.localCommandEvent(
                command.name,
                command.args ?? '',
                command.kind === 'compact'
                  ? 'Context compacted.'
                  : reviewAlreadyStreamed
                    ? ''
                    : formatReviewOutput(command.reviewOutput ?? ''),
              ),
            );
            state.queue.push({ type: 'completed', text: '' });
          } else if (status === 'interrupted') {
            state.queue.push(
              this.localCommandEvent(
                command.name,
                command.args ?? '',
                command.kind === 'compact'
                  ? 'Context compaction was interrupted.'
                  : 'Review was interrupted.',
                { isError: true, code: 'canceled' },
              ),
            );
            state.queue.push({
              type: 'error',
              message: 'turn interrupted',
              code: 'canceled',
            });
          } else {
            const error = record(turn.error);
            const message = codexErrorMessage(error, 'codex turn failed');
            const code = mapCodexError(error);
            state.queue.push(
              this.localCommandEvent(command.name, command.args ?? '', message, {
                isError: true,
                code,
              }),
            );
            state.queue.push({ type: 'error', message, code });
          }
          state.terminal = true;
          state.queue.end();
          return;
        }
        if (status === 'completed') {
          if (
            state.modeKind === 'plan' &&
            state.proposedPlan !== undefined &&
            state.proposedPlan.trim().length > 0
          ) {
            state.queue.push({
              type: 'plan_proposed',
              text: state.proposedPlan,
              source: 'plan_item',
              ...(state.contextUsage === undefined
                ? {}
                : { contextUsage: state.contextUsage }),
            });
          }
          state.queue.push({ type: 'completed', text: '' });
        } else if (status === 'interrupted') {
          state.queue.push({ type: 'error', message: 'turn interrupted', code: 'canceled' });
        } else {
          const error = record(turn.error);
          state.queue.push({
            type: 'error',
            message: codexErrorMessage(error, 'codex turn failed'),
            code: mapCodexError(error),
          });
        }
        state.terminal = true;
        state.queue.end();
        return;
      }
      case 'error': {
        // ErrorNotification: { error: TurnError, threadId, turnId, willRetry }.
        // willRetry=true is an interim failure the app-server will retry; keep
        // the turn alive and only surface the final reason.
        if (data.willRetry === true) return;
        const error = record(data.error);
        const message = codexErrorMessage(error, 'codex error');
        const code = mapCodexError(error);
        if (state.command !== undefined) {
          state.queue.push(
            this.localCommandEvent(state.command.name, state.command.args ?? '', message, {
              isError: true,
              code,
            }),
          );
        }
        state.queue.push({ type: 'error', message, code });
        state.terminal = true;
        state.queue.end();
        return;
      }
      default:
        return;
    }
  }

  private interceptCommandItem(
    state: TurnState,
    method: 'item/started' | 'item/completed',
    item: Record<string, unknown>,
  ): boolean {
    const command = state.command;
    if (command === undefined) return false;
    const type = stringValue(item.type);
    if (command.kind === 'compact' && type === 'contextCompaction') {
      return true;
    }
    if (
      command.kind === 'review' &&
      (type === 'enteredReviewMode' || type === 'exitedReviewMode')
    ) {
      if (type === 'exitedReviewMode' && method === 'item/completed') {
        const review = stringValue(item.review);
        if (review !== undefined) command.reviewOutput = review;
      }
      return true;
    }
    return false;
  }

  private collectCommandTurnItems(state: TurnState, turn: Record<string, unknown>): void {
    const items = Array.isArray(turn.items) ? turn.items : [];
    for (const value of items) {
      this.interceptCommandItem(state, 'item/completed', record(value));
    }
  }

  private async handleServerRequest(method: string, params: unknown): Promise<unknown> {
    const data = record(params);
    if (
      method === 'item/commandExecution/requestApproval' ||
      method === 'item/fileChange/requestApproval'
    ) {
      const requestId =
        stringValue(data.approvalId) ?? stringValue(data.itemId) ?? randomUUID();
      const allow = await new Promise<boolean>((resolve) => {
        this.pendingPermissions.set(requestId, resolve);
        this.current?.queue.push({
          type: 'permission_request',
          requestId,
          kind: method.includes('fileChange') ? 'file' : 'command',
          detail: stringValue(data.command) ?? stringValue(data.reason) ?? method,
        });
      });
      this.pendingPermissions.delete(requestId);
      return { decision: allow ? 'accept' : 'decline' };
    }
    throw new Error(`unsupported codex server request: ${method}`);
  }
}
