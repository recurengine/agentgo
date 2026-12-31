import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { mkdir, open } from 'node:fs/promises';
import {
  query,
  type CanUseTool,
  type Options,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import {
  normalizeAgentCommands,
  type AgentCommand,
  type AgentCommandList,
} from '@agentgo/core/agent-command';
import {
  MAX_NATIVE_IMAGE_BYTES,
  normalizeImageMime,
  renderAttachmentHint,
  type ImageMimeType,
} from '@agentgo/core/attachments';
import { renderContextText } from '@agentgo/core/context';
import {
  MIRRORED_LINE_TYPES,
  isSyntheticNoResponseLine,
  type TranscriptLine,
} from '@agentgo/core/transcript';
import type {
  AgentCommandQuery,
  AgentDescriptor,
  AgentEvent,
  AgentHealth,
  EffortLevel,
  ModelRef,
  NativeContextCapabilities,
  NativeContextStatus,
  NativeTranscriptFile,
  OpenSessionInput,
  PlanApprovalOption,
  PlanContextUsage,
  ProviderAdapter,
  SteerTurnInput,
  SwitchResult,
  TranscriptSource,
  TurnAttachmentInput,
  TurnInput,
} from '@agentgo/provider';
import { AsyncQueue, buildNativeContextRef } from '@agentgo/provider';
import { appendClaudeTranscript, seedClaudeTranscript } from './context.js';
import { buildClaudeEnv } from './env.js';
import { findClaudeSettingsOverrides } from './settings.js';
import {
  mapClaudeMessage,
  type ClaudeAssistantMessage,
  type ClaudeMessage,
  type ClaudeResultMessage,
  type ClaudeSlashCommand,
  type ClaudeSystemMessage,
  type MappedClaudeMessage,
} from './messages.js';
import { CLAUDE_MODES, claudePermissionMode } from './modes.js';
import {
  claudeProjectDir,
  findClaudeTranscriptFiles,
  findClaudeTranscriptFilesIn,
} from './transcript-path.js';
import { readClaudeTranscript } from './transcript-tail.js';

export interface ClaudeQueryParams {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options: Options;
}

/** Minimal model catalog surface used to decide whether auto mode is available. */
export interface ClaudeModelInfo {
  value?: string;
  resolvedModel?: string;
  supportsAutoMode?: boolean;
}

/** Minimal Query surface the adapter relies on; the SDK Query satisfies it. */
/** Map AgentGo effort levels to the Claude Agent SDK effort vocabulary. */
function claudeEffort(effort: EffortLevel): 'low' | 'medium' | 'high' | 'xhigh' {
  switch (effort) {
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    default:
      return 'xhigh';
  }
}

export interface ClaudeQueryStream extends AsyncIterable<unknown> {
  supportedCommands?(): Promise<ClaudeSlashCommand[]>;
  supportedModels?(): Promise<readonly ClaudeModelInfo[]>;
  setPermissionMode?(mode: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto'): Promise<void>;
  setModel?(model?: string): Promise<void>;
  applyFlagSettings?(settings: { effortLevel?: 'low' | 'medium' | 'high' | 'xhigh' }): Promise<void>;
  close?(): void;
}

export type ClaudeQueryImpl = (params: ClaudeQueryParams) => ClaudeQueryStream;

export interface ClaudeProviderAdapterOptions {
  agentId?: string;
  name?: string;
  home: string;
  queryImpl?: ClaudeQueryImpl;
  /** 本机 Claude Code CLI 路径；缺省时 SDK 使用其受管的原生二进制。 */
  claudeExecutable?: string;
  baseEnv?: NodeJS.ProcessEnv;
  /** 是否转发子代理文本/thinking；默认开启以保留完整 transcript。 */
  forwardSubagentText?: boolean;
  /** 命令探测超时；默认 5000ms。 */
  commandProbeTimeout?: number;
  /** 是否请求每轮结束后的下一条输入建议；默认开启。 */
  promptSuggestions?: boolean;
  /** 终态后等待 CLI 建议的最长时间；默认 3000ms。 */
  promptSuggestionWindow?: number;
}

const defaultQuery: ClaudeQueryImpl = (params) =>
  query({ prompt: params.prompt, options: params.options }) as ClaudeQueryStream;

const CONTROL_TIMEOUT_MS = 5_000;
const PROMPT_SUGGESTION_WINDOW_MS = 3_000;

function withControlTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error('control_request_timeout')), CONTROL_TIMEOUT_MS);
    timer.unref?.();
  });
  return Promise.race([operation, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

const CLAUDE_AUTO_OPTION: PlanApprovalOption = {
  id: 'auto',
  label: 'Yes, and use auto mode',
  kind: 'approve',
  targetMode: 'auto',
};

/** Native fallback when auto mode is unavailable for the selected model. */
const CLAUDE_AUTO_EDITS_OPTION: PlanApprovalOption = {
  id: 'accept_edits',
  label: 'Yes, auto-accept edits',
  kind: 'approve',
  targetMode: 'acceptEdits',
};

const CLAUDE_MANUAL_OPTION: PlanApprovalOption = {
  id: 'manual',
  label: 'Yes, manually approve edits',
  kind: 'approve',
  targetMode: 'default',
};

const CLAUDE_FEEDBACK_OPTION: PlanApprovalOption = {
  id: 'feedback',
  label: 'Tell Claude what to change',
  kind: 'feedback',
};

const CLAUDE_PLAN_OPTIONS: readonly PlanApprovalOption[] = [
  CLAUDE_AUTO_OPTION,
  CLAUDE_MANUAL_OPTION,
  CLAUDE_FEEDBACK_OPTION,
];

interface PendingPlanApproval {
  decide(optionId: string, feedback: string | undefined): void;
  result: Promise<SwitchResult>;
  finish(result: SwitchResult): void;
}

function planTextOf(toolInput: unknown): string | undefined {
  if (typeof toolInput !== 'object' || toolInput === null) return undefined;
  const plan = (toolInput as { plan?: unknown }).plan;
  return typeof plan === 'string' && plan.trim().length > 0 ? plan : undefined;
}

const MAX_NATIVE_IMAGE_TOTAL_BYTES = 20 * 1024 * 1024;

async function buildInitialUserMessage(
  prompt: string,
  attachments: readonly TurnAttachmentInput[] | undefined,
): Promise<SDKUserMessage> {
  if (attachments === undefined || attachments.length === 0) {
    return {
      type: 'user',
      parent_tool_use_id: null,
      message: { role: 'user', content: prompt },
    };
  }
  try {
    const blocks: Array<
      | { type: 'text'; text: string }
      | {
          type: 'image';
          source: {
            type: 'base64';
            media_type: ImageMimeType;
            data: string;
          };
        }
    > = [];
    if (prompt.length > 0) blocks.push({ type: 'text', text: prompt });
    let totalBytes = 0;
    for (const attachment of attachments) {
      const mediaType = normalizeImageMime(attachment.mimeType);
      if (mediaType === undefined) throw new Error('native delivery requires images');
      totalBytes += attachment.size;
      if (
        !Number.isSafeInteger(attachment.size) ||
        attachment.size <= 0 ||
        attachment.size > MAX_NATIVE_IMAGE_BYTES ||
        totalBytes > MAX_NATIVE_IMAGE_TOTAL_BYTES
      ) {
        throw new Error('image exceeds native delivery limits');
      }
      // Keep reads bounded even if the file has changed since staging.
      const handle = await open(attachment.daemonPath, 'r');
      const data = Buffer.alloc(attachment.size);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size !== attachment.size ||
            (await handle.read(data)).bytesRead !== attachment.size) {
          throw new Error('image size changed after staging');
        }
      } finally {
        await handle.close();
      }
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: mediaType,
          data: data.toString('base64'),
        },
      });
    }
    return {
      type: 'user',
      parent_tool_use_id: null,
      message: { role: 'user', content: blocks },
    } as SDKUserMessage;
  } catch {
    return {
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [prompt, renderAttachmentHint(attachments)]
          .filter((part) => part.length > 0)
          .join('\n\n'),
      },
    };
  }
}

function envRecord(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') result[key] = value;
  }
  return result;
}

function toAgentCommand(command: ClaudeSlashCommand): AgentCommand {
  return {
    name: command.name,
    description: typeof command.description === 'string' ? command.description : '',
    ...(typeof command.argumentHint === 'string' && command.argumentHint.length > 0
      ? { argumentHint: command.argumentHint }
      : {}),
    ...(Array.isArray(command.aliases) ? { aliases: command.aliases } : {}),
    ...(command.builtin === true ? { builtin: true } : {}),
    source: 'claude',
  };
}

function probeError(error: unknown): AgentCommandList {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return { commands: [], state: 'error', code: 'timeout', detail: message };
  }
  if (
    lower.includes('login') ||
    lower.includes('auth') ||
    lower.includes('unauthorized') ||
    lower.includes('401')
  ) {
    return { commands: [], state: 'error', code: 'unauthenticated', detail: message };
  }
  if (lower.includes('enoent') || lower.includes('not found')) {
    return { commands: [], state: 'unavailable', code: 'agent_unavailable', detail: message };
  }
  return { commands: [], state: 'error', code: 'probe_failed', detail: message };
}

const CLAUDE_NATIVE_CAPABILITIES: NativeContextCapabilities = {
  supported: true,
  resume: true,
  export: 'structured',
  seed: 'native-jsonl',
  persistentHome: true,
  resetCommands: ['clear'],
};

export class ClaudeProviderAdapter implements ProviderAdapter {
  private openInput: OpenSessionInput | null = null;
  private resumeRef: string | undefined;
  private controller: AbortController | null = null;
  private queue: AsyncQueue<AgentEvent> | null = null;
  private inputQueue: AsyncQueue<SDKUserMessage> | null = null;
  /** Steers accepted into the input stream but not yet consumed by a result. */
  private readonly pendingSteers = new Set<string>();
  /** Client uuid of the initial user message for the active turn. */
  private initialSendUuid: string | null = null;
  /** True once a result has consumed the initial user message. */
  private initialSendConsumed = false;
  /** Set once the CLI result queue has drained; later steers must be rejected. */
  private turnSettled = false;
  /** Monotonic id so a finishing turn cannot settle the next one. */
  private turnGeneration = 0;
  private readonly pendingPermissions = new Map<string, (allow: boolean) => void>();
  private activeQuery: ClaudeQueryStream | null = null;
  /** Model catalog for the active query, used to gate auto mode. */
  private modelCatalogProbe: Promise<readonly ClaudeModelInfo[]> | null = null;
  private lastObservedMode: string | undefined;
  private lastAssistantText = '';
  private lastContextUsage: PlanContextUsage | undefined;
  private readonly pendingPlanApprovals = new Map<string, PendingPlanApproval>();
  private readonly nativeCursors = new Map<string, number>();
  private readonly transcriptProjectDirs = new Map<string, string>();
  private configDir: string | null = null;
  private currentTurnId: string | undefined;
  private commandCache: { commands: AgentCommand[]; fetchedAt: number; full: boolean } | null =
    null;
  private terminalCommands = new Set<string>();
  private commandProbe: Promise<AgentCommandList> | null = null;
  private commandProbeController: AbortController | null = null;
  /** Cancels the post-turn window that waits for a prompt suggestion. */
  private cancelSuggestionWait: (() => void) | null = null;

  constructor(private readonly options: ClaudeProviderAdapterOptions) {}

  describe(): AgentDescriptor {
    return {
      id: this.options.agentId ?? 'claude',
      name: this.options.name ?? 'Claude Code',
      version: '0.1.0',
      provider: 'anthropic',
      inboundProtocol: 'anthropic_messages',
      switchMode: 'perTurn',
      execModeSwitch: 'live',
      modelSwitchTiming: 'live',
      capabilities: {
        toolCalling: true,
        vision: true,
        reasoning: true,
        modelSwitch: true,
        steering: true,
      },
      modes: CLAUDE_MODES,
      gatewayRouting: true,
      nativeContext: CLAUDE_NATIVE_CAPABILITIES,
      planApproval: {
        placement: 'in_turn',
        options: CLAUDE_PLAN_OPTIONS,
      },
    };
  }

  transcriptSource(): TranscriptSource {
    return 'native-tail';
  }

  nativeContextCapabilities(): NativeContextCapabilities {
    return CLAUDE_NATIVE_CAPABILITIES;
  }

  nativeContextStatus(): NativeContextStatus {
    const ref = this.openInput?.nativeContext;
    if (ref !== undefined) return { state: 'attached', ref };
    return { state: 'none' };
  }

  nativeTranscriptFiles(): NativeTranscriptFile[] {
    const nativeSessionId = this.resumeRef;
    if (nativeSessionId === undefined) return [];
    const configDir =
      this.configDir ?? this.openInput?.env?.CLAUDE_CONFIG_DIR ?? null;
    const homeDir = process.env.HOME ?? this.options.home;
    const cachedDir = this.transcriptProjectDirs.get(nativeSessionId);
    if (cachedDir !== undefined) {
      const cachedFiles = findClaudeTranscriptFilesIn({
        projectDir: cachedDir,
        nativeSessionId,
      });
      if (cachedFiles.length > 0) {
        return cachedFiles.map((file) => ({
          ...file,
          nativeSessionId,
          provider: 'anthropic',
        }));
      }
      this.transcriptProjectDirs.delete(nativeSessionId);
    }
    const files = findClaudeTranscriptFiles({ configDir, homeDir, nativeSessionId });
    const main = files.find((file) => file.subpath === undefined);
    if (main !== undefined) {
      this.transcriptProjectDirs.set(nativeSessionId, dirname(main.path));
    }
    return files.map((file) => ({
      ...file,
      nativeSessionId,
      provider: 'anthropic',
    }));
  }

  async flushNative(): Promise<void> {
    const sink = this.openInput?.transcriptSink;
    if (sink === undefined) return;
    for (const file of this.nativeTranscriptFiles()) {
      const offset = this.nativeCursors.get(file.path) ?? 0;
      let chunk: ReturnType<typeof readClaudeTranscript>;
      try {
        chunk = readClaudeTranscript(file.path, offset);
      } catch {
        continue;
      }
      const lines = chunk.entries.filter(
        (entry) =>
          entry.agentgoSeed !== true &&
          entry.agentgoTransferId === undefined &&
          !isSyntheticNoResponseLine(entry) &&
          MIRRORED_LINE_TYPES.has(entry.type as string),
      );
      if (lines.length > 0) {
        await sink.append(
          lines.map((entry) => ({
            nativeSessionId: file.nativeSessionId,
            ...(file.subpath === undefined ? {} : { subpath: file.subpath }),
            provider: 'anthropic',
            entry: entry as TranscriptLine,
            ...(this.currentTurnId === undefined ? {} : { turnId: this.currentTurnId }),
          })),
        );
      }
      this.nativeCursors.set(file.path, chunk.nextOffset);
    }
  }

  async openSession(input: OpenSessionInput): Promise<void> {
    this.openInput = input;
    this.commandCache = null;
    this.terminalCommands = new Set();
    this.commandProbe = null;
    if (input.nativeContext !== undefined) {
      this.resumeRef = input.nativeContext.nativeSessionId;
    }
  }

  async listCommands(input: AgentCommandQuery): Promise<AgentCommandList> {
    if (input.cachedOnly) {
      return (
        this.cachedCommandList() ?? {
          commands: [],
          state: 'unavailable',
          code: 'turn_running',
        }
      );
    }
    const fresh =
      this.commandCache !== null &&
      Date.now() - this.commandCache.fetchedAt < 60_000;
    if (!input.refresh && this.commandCache?.full === true && fresh) {
      return this.cachedCommandList() as AgentCommandList;
    }
    if (this.commandProbe !== null) return this.commandProbe;
    const probe = this.probeCommands(input).finally(() => {
      this.commandProbe = null;
    });
    this.commandProbe = probe;
    return probe;
  }

  private cachedCommandList(): AgentCommandList | null {
    if (this.commandCache === null) return null;
    return { commands: [...this.commandCache.commands], state: 'ready' };
  }

  private async probeCommands(input: AgentCommandQuery): Promise<AgentCommandList> {
    const baseEnv = this.options.baseEnv ?? process.env;
    if (baseEnv.AGENTGO_COMMAND_PROBE === 'off') {
      return (
        this.cachedCommandList() ?? {
          commands: [],
          state: 'unavailable',
          code: 'probe_disabled',
        }
      );
    }
    const openInput = this.openInput;
    if (openInput === null) {
      return { commands: [], state: 'unavailable', code: 'worker_not_open' };
    }
    const route = input.route ?? 'native';
    if (route === 'gateway' && input.gateway === undefined) {
      // A gateway probe needs the short-lived gateway credentials the Daemon
      // mints for the next turn. Without them, fall back to the cache
      // populated by real turns.
      return (
        this.cachedCommandList() ?? {
          commands: [],
          state: 'unavailable',
          code: 'probe_requires_turn',
        }
      );
    }
    const overrides = await findClaudeSettingsOverrides({
      cwd: openInput.workspacePath,
      route,
    });
    if (overrides.length > 0) {
      return {
        commands: [],
        state: 'unavailable',
        code: 'agent_no_endpoint_override',
        detail: overrides.join(', '),
      };
    }
    const impl = this.options.queryImpl ?? defaultQuery;
    const controller = new AbortController();
    this.commandProbeController = controller;
    let stream: ClaudeQueryStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { env, configDir } = buildClaudeEnv({
        home: this.options.home,
        sessionId: openInput.sessionId,
        route,
        ...(input.gateway === undefined ? {} : { gateway: input.gateway }),
        ...(this.options.baseEnv === undefined ? {} : { baseEnv: this.options.baseEnv }),
      });
      if (configDir !== null) await mkdir(configDir, { recursive: true, mode: 0o700 });

      const idlePrompt: AsyncIterable<SDKUserMessage> = {
        [Symbol.asyncIterator]() {
          return {
            next: () =>
              new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
                if (controller.signal.aborted) {
                  resolve({ done: true, value: undefined });
                  return;
                }
                controller.signal.addEventListener(
                  'abort',
                  () => resolve({ done: true, value: undefined }),
                  { once: true },
                );
              }),
          };
        },
      };

      stream = impl({
        prompt: idlePrompt,
        options: {
          cwd: openInput.workspacePath,
          env: envRecord(env),
          settingSources: ['project', 'local'],
          abortController: controller,
          includePartialMessages: false,
          permissionMode: 'default',
          persistSession: false,
          ...(this.options.claudeExecutable === undefined
            ? {}
            : { pathToClaudeCodeExecutable: this.options.claudeExecutable }),
        },
      });
      if (stream.supportedCommands === undefined) {
        return {
          commands: [],
          state: 'unsupported',
          code: 'commands_unsupported',
        };
      }
      const timeout = input.timeout ?? this.options.commandProbeTimeout ?? 5_000;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('command probe timed out')), timeout);
        timer.unref?.();
      });
      const raw = await Promise.race([stream.supportedCommands(), timeoutPromise]);
      const commands = normalizeAgentCommands(
        raw
          .map(toAgentCommand)
          .filter((command) => !this.terminalCommands.has(command.name.toLowerCase())),
      );
      this.commandCache = { commands, fetchedAt: Date.now(), full: true };
      return { commands: [...commands], state: 'ready' };
    } catch (error) {
      return this.cachedCommandList() ?? probeError(error);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
      stream?.close?.();
      this.commandProbeController = null;
    }
  }

  private applyCommandSnapshot(mapped: MappedClaudeMessage): void {
    if (mapped.terminalCommandNames !== undefined) {
      this.terminalCommands = new Set(
        mapped.terminalCommandNames
          .map((name) => name.replace(/^\/+/, '').trim().toLowerCase())
          .filter((name) => name.length > 0),
      );
    }
    const terminal = this.terminalCommands;
    if (mapped.commands !== undefined) {
      this.commandCache = {
        commands: normalizeAgentCommands(
          mapped.commands
            .map(toAgentCommand)
            .filter((command) => !terminal.has(command.name.toLowerCase())),
        ),
        fetchedAt: Date.now(),
        full: true,
      };
      return;
    }
    if (mapped.commandNames === undefined) return;
    if (this.commandCache?.full === true) {
      if (terminal.size > 0) {
        this.commandCache = {
          ...this.commandCache,
          commands: normalizeAgentCommands(
            this.commandCache.commands.filter(
              (command) => !terminal.has(command.name.toLowerCase()),
            ),
          ),
        };
      }
      return;
    }
    const commands = normalizeAgentCommands(
      mapped.commandNames
        .map((name) => name.replace(/^\/+/, '').trim())
        .filter((name) => name.length > 0 && !terminal.has(name.toLowerCase()))
        .map((name) => ({ name, description: '', source: 'claude' })),
    );
    this.commandCache = { commands, fetchedAt: Date.now(), full: false };
  }

  private applyTurnCommandCatalog(raw: ClaudeSlashCommand[] | undefined): void {
    if (raw === undefined || this.openInput === null) return;
    if (this.commandCache?.full === true) return;
    const commands = normalizeAgentCommands(
      raw
        .map(toAgentCommand)
        .filter((command) => !this.terminalCommands.has(command.name.toLowerCase())),
    );
    this.commandCache = { commands, fetchedAt: Date.now(), full: true };
  }

  private async waitForTurnCommands(
    promise: Promise<ClaudeSlashCommand[] | undefined>,
  ): Promise<void> {
    if (this.commandCache?.full === true) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), 1_000);
      timer.unref?.();
    });
    const raw = await Promise.race([promise, timeout]);
    if (timer !== undefined) clearTimeout(timer);
    this.applyTurnCommandCatalog(raw);
  }

  async *startTurn(input: TurnInput): AsyncIterable<AgentEvent> {
    if (this.openInput === null) {
      yield { type: 'error', message: 'session is not open', code: 'worker_error' };
      return;
    }
    // A previous turn may still be waiting for its post-turn suggestion.
    this.cancelSuggestionWait?.();
    this.cancelSuggestionWait = null;
    // A command probe shares the session's Claude config directory. Abort and
    // settle it before starting a real turn so two CLI processes never race.
    if (this.commandProbe !== null) {
      this.commandProbeController?.abort();
      await this.commandProbe.catch(() => undefined);
    }
    this.currentTurnId = input.turnId;
    const turnGeneration = ++this.turnGeneration;
    this.pendingSteers.clear();
    this.initialSendUuid = null;
    this.initialSendConsumed = false;
    this.turnSettled = false;
    this.lastAssistantText = '';
    this.lastContextUsage = undefined;
    if (input.route === 'gateway' && input.gateway === undefined) {
      yield { type: 'error', message: 'gateway route requires gateway info', code: 'gateway_protocol_unsupported' };
      return;
    }
    const permissionMode = claudePermissionMode(input.mode);
    if (permissionMode === null) {
      yield {
        type: 'error',
        message: `mode not supported: ${input.mode ?? ''}`,
        code: 'invalid_mode',
      };
      return;
    }
    const workspacePath = this.openInput?.workspacePath ?? process.cwd();
    const overrides = await findClaudeSettingsOverrides({
      cwd: workspacePath,
      route: input.route,
    });
    if (overrides.length > 0) {
      yield {
        type: 'error',
        message: `claude settings override is not allowed: ${overrides.join(', ')}`,
        code: 'agent_no_endpoint_override',
      };
      return;
    }
    const { env, configDir } = buildClaudeEnv({
      home: this.options.home,
      sessionId: input.sessionId,
      route: input.route,
      ...(input.gateway === undefined ? {} : { gateway: input.gateway }),
      ...(this.options.baseEnv === undefined ? {} : { baseEnv: this.options.baseEnv }),
    });
    if (configDir !== null) await mkdir(configDir, { recursive: true });
    this.configDir = configDir;
    const queue = new AsyncQueue<AgentEvent>();
    this.queue = queue;
    const controller = new AbortController();
    this.controller = controller;
    const promptSuggestionsEnabled =
      this.options.promptSuggestions !== false &&
      input.command !== true &&
      input.onPromptSuggestion !== undefined;
    const promptSuggestionWindow =
      this.options.promptSuggestionWindow ?? PROMPT_SUGGESTION_WINDOW_MS;
    const canUseTool: CanUseTool = async (toolName, toolInput) => {
      if (toolName === 'ExitPlanMode') {
        return this.handleExitPlanMode(toolInput, input, queue);
      }
      const requestId = randomUUID();
      queue.push({ type: 'permission_request', requestId, kind: 'tool', detail: toolName });
      const allow = await new Promise<boolean>((resolve) => {
        this.pendingPermissions.set(requestId, resolve);
      });
      this.pendingPermissions.delete(requestId);
      return allow
        ? { behavior: 'allow', updatedInput: toolInput }
        : { behavior: 'deny', message: 'permission denied' };
    };
    const queryImpl = this.options.queryImpl ?? defaultQuery;
    const model = input.modelRef.modelId === 'default' ? undefined : input.modelRef.modelId;
    const homeDir = process.env.HOME ?? this.options.home;
    let resumeRef = input.nativeContext?.nativeSessionId;
    let promptText = input.input;
    let trailingNote: string | undefined;
    let seedAction: 'bound' | 'resumed' | undefined =
      resumeRef === undefined ? undefined : 'resumed';
    if (input.context !== undefined) {
      const transferId = `agentgo-context-transfer-${input.context.digest}`;
      try {
        if (resumeRef === undefined || input.context.mode === 'seed') {
          const projectDir = claudeProjectDir({ configDir, homeDir, cwd: workspacePath });
          const newSessionId = randomUUID();
          const seeded = seedClaudeTranscript({
            projectDir,
            sessionId: newSessionId,
            cwd: workspacePath,
            bundle: input.context,
            transferId,
          });
          trailingNote = seeded.trailingNote;
          if (seeded.seedUuids.length === 0) {
            // Nothing could be translated (for example a switch marker with no
            // real history); resuming a transcript that was never written
            // would fail in the CLI.
            resumeRef = undefined;
            seedAction = undefined;
          } else {
            resumeRef = newSessionId;
            seedAction = 'bound';
          }
        } else {
          const files = findClaudeTranscriptFiles({
            configDir,
            homeDir,
            nativeSessionId: resumeRef,
          });
          const main = files.find((file) => file.subpath === undefined);
          if (main === undefined) throw new Error('claude native transcript not found');
          const appended = appendClaudeTranscript({
            filePath: main.path,
            sessionId: resumeRef,
            cwd: workspacePath,
            bundle: input.context,
            transferId,
          });
          trailingNote = appended.trailingNote;
          seedAction = 'resumed';
        }
      } catch {
        if (input.command === true) {
          // A slash command must stay at the prompt head; never turn it into
          // plain text by prefixing the fallback transcript.
          this.queue = null;
          this.controller = null;
          yield {
            type: 'error',
            message: 'context seeding failed before a slash command',
            code: 'context_handoff_failed',
          };
          return;
        }
        const text = renderContextText(input.context);
        if (text.length > 0) promptText = `${text}\n\n${input.input}`;
        resumeRef = undefined;
        seedAction = undefined;
      }
    }
    const initialSendUuid = randomUUID();
    const initialMessage: SDKUserMessage = {
      ...(await buildInitialUserMessage(
        promptText,
        input.attachmentDelivery === 'native' ? input.attachments : undefined,
      )),
      uuid: initialSendUuid,
    };
    this.initialSendUuid = initialSendUuid;
    const inputQueue = new AsyncQueue<SDKUserMessage>();
    inputQueue.push(initialMessage);
    this.inputQueue = inputQueue;
    const systemAppend = trailingNote ?? '';
    this.resumeRef = resumeRef;
    let announcedSessionId = resumeRef;
    if (resumeRef !== undefined) {
      queue.push({
        type: 'native_context',
        action: seedAction ?? 'resumed',
        ref: buildNativeContextRef(input, resumeRef, 'claude-jsonl', this.openInput?.workspacePath ?? process.cwd()),
      });
    }
    const run = (async () => {
      let terminal = false;
      const progressMessageIds = new Set<string>();
      // CLI thinking-token estimate frames already forwarded for the current
      // response; a completed assistant usage replaces those estimates instead
      // of being added on top.
      let pendingEstimatedOutput = 0;
      let pendingError: Extract<AgentEvent, { type: 'error' }> | null = null;
      let awaitingSuggestion = false;
      let suggestionWaitAborted = false;
      let suggestionTimer: ReturnType<typeof setTimeout> | undefined;
      let cancelSuggestionWait: (() => void) | null = null;
      try {
        const stream = queryImpl({
          prompt: inputQueue,
          options: {
            ...(model === undefined ? {} : { model }),
            effort: claudeEffort(input.effort),
            cwd: this.openInput?.workspacePath ?? process.cwd(),
            ...(resumeRef === undefined ? {} : { resume: resumeRef }),
            env: envRecord(env),
            settingSources: ['project', 'local'],
            abortController: controller,
            includePartialMessages: false,
            forwardSubagentText: this.options.forwardSubagentText ?? true,
            canUseTool,
            permissionMode,
            persistSession: true,
            ...(promptSuggestionsEnabled ? { promptSuggestions: true } : {}),
            ...(systemAppend.length === 0
              ? {}
              : {
                  systemPrompt: {
                    type: 'preset' as const,
                    preset: 'claude_code' as const,
                    append: systemAppend,
                  },
                }),
            ...(this.options.claudeExecutable === undefined
              ? {}
              : { pathToClaudeCodeExecutable: this.options.claudeExecutable }),
          },
        });
        this.activeQuery = stream;
        this.modelCatalogProbe = (async () => {
          if (stream.supportedModels === undefined) return [];
          try {
            return await withControlTimeout(stream.supportedModels());
          } catch {
            return [];
          }
        })();
        // Fetch the full catalog (with descriptions) alongside the turn. This
        // is the only way to populate descriptions for gateway sessions, where
        // active probing is skipped, and it also refreshes native sessions.
        const commandCatalog = Promise.resolve()
          .then(() => stream.supportedCommands?.())
          .catch(() => undefined);
        void commandCatalog.then((raw) => this.applyTurnCommandCatalog(raw));
        for await (const raw of stream) {
          const message = raw as ClaudeMessage;
          const mapped = mapClaudeMessage(message);
          if (message.type === 'system') {
            const system = message as ClaudeSystemMessage;
            if (system.subtype === 'thinking_tokens') {
              for (const event of mapped.events) {
                if (event.type === 'usage_progress' && event.outputTokens !== undefined) {
                  pendingEstimatedOutput += event.outputTokens;
                }
              }
            }
          }
          if (message.type === 'assistant') {
            const messageId = (message as ClaudeAssistantMessage).message.id;
            const firstForMessage =
              typeof messageId !== 'string' ||
              messageId.length === 0 ||
              !progressMessageIds.has(messageId);
            if (typeof messageId === 'string' && messageId.length > 0) {
              if (progressMessageIds.has(messageId)) {
                mapped.events = mapped.events.filter(
                  (event) => event.type !== 'usage_progress',
                );
              } else {
                progressMessageIds.add(messageId);
              }
            }
            if (firstForMessage) {
              mapped.events = mapped.events.map((event) => {
                if (event.type !== 'usage_progress') return event;
                if (event.outputTokens === undefined || event.outputTokens <= 0) return event;
                return {
                  ...event,
                  outputTokens: event.outputTokens - pendingEstimatedOutput,
                };
              });
              pendingEstimatedOutput = 0;
            }
          }
          if (awaitingSuggestion) {
            // The turn is already finalized; keep reading only for the
            // predicted next prompt the CLI emits after the result.
            if (mapped.promptSuggestion !== undefined) {
              awaitingSuggestion = false;
              if (suggestionTimer !== undefined) clearTimeout(suggestionTimer);
              suggestionTimer = undefined;
              if (this.cancelSuggestionWait === cancelSuggestionWait) {
                this.cancelSuggestionWait = null;
              }
              cancelSuggestionWait = null;
              if (this.turnGeneration === turnGeneration && !suggestionWaitAborted) {
                try {
                  input.onPromptSuggestion?.(mapped.promptSuggestion);
                } catch {
                  // A suggestion consumer must never break turn teardown.
                }
              }
              break;
            }
            continue;
          }
          this.applyCommandSnapshot(mapped);
          if (mapped.sessionId !== undefined && mapped.sessionId !== announcedSessionId) {
            this.resumeRef = mapped.sessionId;
            announcedSessionId = mapped.sessionId;
            queue.push({
              type: 'native_context',
              action: 'bound',
              ref: buildNativeContextRef(input, mapped.sessionId, 'claude-jsonl', this.openInput?.workspacePath ?? process.cwd()),
            });
          }
          const result =
            message.type === 'result' ? (message as ClaudeResultMessage) : null;
          let metaResult = false;
          if (result !== null) {
            const consumed = Array.isArray(result.user_message_uuids)
              ? result.user_message_uuids
              : null;
            const consumedSteer =
              consumed !== null &&
              consumed.some((uuid) => this.pendingSteers.has(uuid));
            const resultFailed =
              result.is_error === true || result.subtype.startsWith('error_');
            const zeroUsage =
              result.usage === undefined ||
              ((result.usage.input_tokens ?? 0) === 0 &&
                (result.usage.output_tokens ?? 0) === 0 &&
                (result.usage.cache_read_input_tokens ?? 0) === 0 &&
                (result.usage.cache_creation_input_tokens ?? 0) === 0);
            // A successful result with no model round-trip and no correlation
            // to a send belongs to a system-generated meta turn (background
            // task notifications, session state changes). It must not end the
            // agentgo turn; the result for our own send follows.
            metaResult =
              !resultFailed &&
              result.num_turns === 0 &&
              zeroUsage &&
              consumed === null &&
              !this.initialSendConsumed &&
              (result.result ?? '').trim().length === 0 &&
              this.lastAssistantText.length === 0;
            if (!metaResult) {
              if (consumed !== null) {
                for (const uuid of consumed) this.pendingSteers.delete(uuid);
                // A consumed steer proves the turn had already taken the
                // initial send; the CLI processes its queue in order.
                if (
                  consumedSteer ||
                  (this.initialSendUuid !== null &&
                    consumed.includes(this.initialSendUuid))
                ) {
                  this.initialSendConsumed = true;
                }
              } else {
                // Older CLIs do not correlate a result with the sends it took;
                // assume anything already accepted was folded into this turn.
                this.pendingSteers.clear();
                this.initialSendConsumed = true;
              }
            }
          }
          if (metaResult) {
            // Drop the meta result's usage/terminal events and keep reading.
            continue;
          }
          // In streaming-input mode the CLI runs queued user messages as
          // further internal turns and emits one result per internal turn.
          // `queued_turn_count` is the CLI's own signal that the agentgo turn
          // is not over yet. Keep reading until the queue, our initial send
          // and our own accepted steers drain, so the Daemon does not finalize
          // and revoke the gateway token while the CLI is still working.
          const moreTurns =
            result !== null &&
            ((result.queued_turn_count ?? 0) > 0 ||
              this.pendingSteers.size > 0 ||
              (Array.isArray(result.user_message_uuids) && !this.initialSendConsumed));
          for (const event of mapped.events) {
            if (event.type === 'delta') this.lastAssistantText += event.text;
            if (event.type === 'context_usage') {
              this.lastContextUsage = {
                usedTokens: event.usedTokens,
                ...(event.windowTokens === undefined
                  ? {}
                  : { windowTokens: event.windowTokens }),
              };
            }
            if (event.type === 'mode_observed') {
              if (event.mode === this.lastObservedMode) continue;
              this.lastObservedMode = event.mode;
            }
            if (event.type === 'completed' || event.type === 'error') {
              if (moreTurns) {
                // Intermediate result: keep usage/context events, hold the
                // terminal event. A later successful result ends the turn; if
                // the stream ends first, the held error is reported instead.
                if (event.type === 'error') pendingError ??= event;
                continue;
              }
              terminal = true;
              pendingError = null;
              queue.push(event);
              continue;
            }
            queue.push(event);
          }
          if (mapped.terminal && !moreTurns) {
            if (this.turnGeneration === turnGeneration) this.turnSettled = true;
            // Local commands can finish before the control handshake does; give
            // the catalog a short window before the query goes away.
            await this.waitForTurnCommands(commandCatalog);
            const completed = mapped.events.some((event) => event.type === 'completed');
            if (
              completed &&
              promptSuggestionsEnabled &&
              promptSuggestionWindow > 0 &&
              !controller.signal.aborted
            ) {
              // Keep the query alive briefly for the post-result suggestion.
              // The turn's terminal event has already been queued.
              awaitingSuggestion = true;
              cancelSuggestionWait = () => {
                if (suggestionTimer !== undefined) clearTimeout(suggestionTimer);
                suggestionTimer = undefined;
                if (!awaitingSuggestion) return;
                awaitingSuggestion = false;
                suggestionWaitAborted = true;
                stream.close?.();
                controller.abort();
              };
              this.cancelSuggestionWait = cancelSuggestionWait;
              suggestionTimer = setTimeout(() => {
                suggestionTimer = undefined;
                if (!awaitingSuggestion) return;
                awaitingSuggestion = false;
                suggestionWaitAborted = true;
                stream.close?.();
                controller.abort();
              }, promptSuggestionWindow);
              suggestionTimer.unref?.();
              continue;
            }
            break;
          }
        }
        if (!terminal) {
          queue.push(
            pendingError ?? {
              type: 'error',
              message: 'claude query ended without a result',
              code: 'upstream_error',
            },
          );
        }
      } catch (error) {
        if (!suggestionWaitAborted) {
          queue.push({
            type: 'error',
            message: error instanceof Error ? error.message : 'claude query failed',
            code: controller.signal.aborted ? 'canceled' : 'upstream_error',
          });
        }
      } finally {
        if (suggestionTimer !== undefined) clearTimeout(suggestionTimer);
        suggestionTimer = undefined;
        if (
          cancelSuggestionWait !== null &&
          this.cancelSuggestionWait === cancelSuggestionWait
        ) {
          this.cancelSuggestionWait = null;
        }
        if (this.turnGeneration === turnGeneration) {
          this.turnSettled = true;
          this.pendingSteers.clear();
          this.initialSendUuid = null;
          this.initialSendConsumed = false;
          this.activeQuery = null;
          this.modelCatalogProbe = null;
        }
        queue.end();
        inputQueue.end();
        if (this.inputQueue === inputQueue) this.inputQueue = null;
      }
    })();
    for await (const event of queue) {
      yield event;
      if (event.type === 'completed' || event.type === 'error') return;
    }
    void run.catch(() => undefined);
  }

  /**
   * Auto mode is model-gated. The SDK model catalog reports
   * `supportsAutoMode`; when the catalog is unavailable (older CLI or a test
   * double) keep the previous conservative route heuristic.
   */
  private async autoModeAvailable(input: TurnInput): Promise<boolean> {
    const models = await (this.modelCatalogProbe ?? Promise.resolve([] as const));
    if (models.length > 0) {
      const match = models.find(
        (model) =>
          model.value === input.modelRef.modelId ||
          model.resolvedModel === input.modelRef.modelId,
      );
      if (match === undefined) return false;
      if (match.supportsAutoMode !== undefined) return match.supportsAutoMode;
      // The `default` alias may only expose capabilities on its resolved model.
      if (match.resolvedModel !== undefined) {
        const resolved = models.find((model) => model.value === match.resolvedModel);
        if (resolved?.supportsAutoMode !== undefined) return resolved.supportsAutoMode;
      }
      return false;
    }
    return input.route !== 'gateway' && input.modelRef.providerId === 'anthropic';
  }

  private async handleExitPlanMode(
    toolInput: Record<string, unknown>,
    input: TurnInput,
    queue: AsyncQueue<AgentEvent>,
  ): Promise<
    | { behavior: 'allow'; updatedInput: Record<string, unknown> }
    | { behavior: 'deny'; message: string }
  > {
    const approvalId = randomUUID();
    const plan = planTextOf(toolInput) ?? this.lastAssistantText.trim();
    const autoAvailable = await this.autoModeAvailable(input);
    const options: readonly PlanApprovalOption[] = autoAvailable
      ? CLAUDE_PLAN_OPTIONS
      : [CLAUDE_AUTO_EDITS_OPTION, CLAUDE_MANUAL_OPTION, CLAUDE_FEEDBACK_OPTION];
    let decide!: (optionId: string, feedback: string | undefined) => void;
    let finish!: (result: SwitchResult) => void;
    const result = new Promise<SwitchResult>((resolve) => {
      finish = resolve;
    });
    const decision = new Promise<{ optionId: string; feedback?: string }>((resolve) => {
      decide = (optionId, feedback) =>
        resolve(feedback === undefined ? { optionId } : { optionId, feedback });
    });
    this.pendingPlanApprovals.set(approvalId, {
      decide: (optionId, feedback) => decide(optionId, feedback),
      result,
      finish: (value) => finish(value),
    });
    queue.push({
      type: 'plan_approval_request',
      approvalId,
      plan,
      options,
      ...(this.lastContextUsage === undefined
        ? {}
        : { contextUsage: this.lastContextUsage }),
    });
    const selected = await decision;
    const option = options.find((candidate) => candidate.id === selected.optionId);
    const pending = this.pendingPlanApprovals.get(approvalId);
    try {
      if (option === undefined) {
        pending?.finish({ ok: false, reason: 'unknown_option' });
        return { behavior: 'deny', message: 'unknown plan approval option' };
      }
      if (option.kind === 'approve') {
        const target = claudePermissionMode(option.targetMode);
        const query = this.activeQuery;
        if (target === null || query?.setPermissionMode === undefined) {
          const reason = 'mode_switch_unsupported';
          pending?.finish({ ok: false, reason });
          return { behavior: 'deny', message: `plan approval failed: ${reason}` };
        }
        try {
          await withControlTimeout(query.setPermissionMode(target));
        } catch (error) {
          const reason =
            error instanceof Error ? error.message : 'mode_switch_failed';
          pending?.finish({ ok: false, reason });
          return { behavior: 'deny', message: `plan approval failed: ${reason}` };
        }
        pending?.finish({ ok: true });
        return { behavior: 'allow', updatedInput: toolInput };
      }
      pending?.finish({ ok: true });
      return {
        behavior: 'deny',
        message:
          option.kind === 'feedback'
            ? (selected.feedback ?? 'Please revise the plan.')
            : 'Plan rejected.',
      };
    } finally {
      this.pendingPlanApprovals.delete(approvalId);
    }
  }

  async respondPlanApproval(
    approvalId: string,
    optionId: string,
    feedback?: string,
  ): Promise<SwitchResult> {
    const pending = this.pendingPlanApprovals.get(approvalId);
    if (pending === undefined) return { ok: false, reason: 'plan_approval_not_found' };
    pending.decide(optionId, feedback);
    return pending.result;
  }

  async respondPermission(requestId: string, allow: boolean): Promise<void> {
    const resolve = this.pendingPermissions.get(requestId);
    this.pendingPermissions.delete(requestId);
    resolve?.(allow);
  }

  async steer(input: SteerTurnInput): Promise<void> {
    if (this.openInput === null) throw new Error('session is not open');
    if (
      this.turnSettled ||
      this.inputQueue === null ||
      this.currentTurnId !== input.turnId ||
      this.controller?.signal.aborted === true
    ) {
      throw new Error('no active turn to steer');
    }
    const uuid = randomUUID();
    this.pendingSteers.add(uuid);
    this.inputQueue.push({
      type: 'user',
      uuid,
      parent_tool_use_id: null,
      message: { role: 'user', content: input.input },
      priority: 'next',
      origin: { kind: 'human' },
    });
  }

  async interrupt(): Promise<void> {
    this.cancelSuggestionWait?.();
    this.cancelSuggestionWait = null;
    this.turnSettled = true;
    this.pendingSteers.clear();
    this.initialSendUuid = null;
    this.initialSendConsumed = false;
    this.inputQueue?.end();
    this.inputQueue = null;
    this.controller?.abort();
    for (const resolve of this.pendingPermissions.values()) resolve(false);
    this.pendingPermissions.clear();
    for (const pending of this.pendingPlanApprovals.values()) {
      pending.decide('', undefined);
      pending.finish({ ok: false, reason: 'canceled' });
    }
    this.pendingPlanApprovals.clear();
    this.queue?.end();
  }

  async close(): Promise<void> {
    await this.interrupt();
    this.commandProbeController?.abort();
    this.commandProbeController = null;
    this.commandProbe = null;
    this.commandCache = null;
    this.terminalCommands = new Set();
    this.controller = null;
    this.queue = null;
    // Native JSONL and the stable config directory must survive close so the
    // Daemon can resume this session after a worker rebuild or agent switch.
    this.openInput = null;
    this.nativeCursors.clear();
    this.currentTurnId = undefined;
  }

  async switchMode(mode: string): Promise<SwitchResult> {
    const permissionMode = claudePermissionMode(mode);
    if (permissionMode === null) return { ok: false, reason: 'invalid_mode' };
    const query = this.activeQuery;
    if (query?.setPermissionMode === undefined) {
      return { ok: false, reason: 'mode_switch_unsupported' };
    }
    try {
      await withControlTimeout(query.setPermissionMode(permissionMode));
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : 'mode_switch_failed',
      };
    }
  }

  async switchModel(ref: ModelRef, effort: EffortLevel): Promise<SwitchResult> {
    const query = this.activeQuery;
    if (query?.setModel === undefined || query.applyFlagSettings === undefined) {
      return { ok: false, reason: 'model_switch_unsupported' };
    }
    const model = ref.modelId === 'default' ? undefined : ref.modelId;
    try {
      await withControlTimeout(query.setModel(model));
      await withControlTimeout(query.applyFlagSettings({ effortLevel: claudeEffort(effort) }));
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : 'model_switch_failed',
      };
    }
  }

  async health(): Promise<AgentHealth> {
    return { ok: this.openInput !== null };
  }
}
