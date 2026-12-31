import type { ContextBundle } from '@agentgo/core/context';
import type { AgentCommandList } from '@agentgo/core/agent-command';
import type { TranscriptItem } from '@agentgo/core/transcript';
import type { TokenUsage } from '@agentgo/core/usage-stats';
import type {
  NativeContextCapabilities,
  NativeContextRef,
  NativeContextStatus,
} from './native-context.js';
import type { NativeTranscriptFile, NativeTranscriptSink } from './native-transcript.js';
import type { TranscriptSource } from './transcript-source.js';

export type AgentInboundProtocol =
  | 'anthropic_messages'
  | 'openai_responses'
  | 'openai_chat'
  | 'gemini_generate_content'
  | 'fake_jsonl';

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'persistent';

export type AgentSwitchMode = 'perTurn' | 'sessionControl' | 'restartResume' | 'unsupported';

/** How an adapter applies mode/model changes while a turn is active. */
export type AgentSwitchTiming = 'live' | 'restart';

/** When an adapter asks the user to approve a proposed plan. */
export type PlanApprovalPlacement = 'in_turn' | 'post_turn';

/**
 * One plan-approval choice declared by an adapter. Ids are stable; clients
 * localize known ids and fall back to `label` and then `id`.
 */
export interface PlanApprovalOption {
  id: string;
  label?: string;
  kind: 'approve' | 'reject' | 'feedback';
  /** Generic mode the session switches to when this option is chosen. */
  targetMode?: string;
  /** Start the implementation turn with a fresh native context (Codex). */
  freshContext?: boolean;
  /** Surface captured context usage on this option. */
  showContextUsage?: boolean;
}

export interface PlanApprovalDescriptor {
  placement: PlanApprovalPlacement;
  options: readonly PlanApprovalOption[];
  /** Synthetic input for the implementation turn; defaults to Implement the plan. */
  implementPrompt?: string;
  /** Prefix prepended to the plan when starting a fresh native context. */
  freshContextPreamble?: string;
}

/** Context-window usage captured from an agent event. */
export interface PlanContextUsage {
  usedTokens: number;
  /** Provider-reported window; omitted when the adapter cannot know it. */
  windowTokens?: number;
}

export type ModelRoute = 'native' | 'gateway';

export interface GatewayTurnInfo {
  url: string;
  token: string;
  inboundProtocol: AgentInboundProtocol;
}

export interface ModelRef {
  providerId: string;
  modelId: string;
}

/** Preflight a persisted native session without starting a model turn. */
export interface NativeContextResumeInput {
  ref: NativeContextRef;
  route: ModelRoute;
  modelRef: ModelRef;
  gateway?: GatewayTurnInfo;
}

export type NativeContextResumeResult =
  | { ok: true }
  | { ok: false; code: string; message: string };

export interface AgentCapabilities {
  toolCalling: boolean;
  vision: boolean;
  reasoning: boolean;
  modelSwitch: boolean;
  /** Whether the adapter can inject user messages into a running turn. */
  steering?: boolean;
}

/**
 * Agent execution mode declared by an adapter.
 * Ids use a stable cross-agent vocabulary; clients localize known ids and
 * fall back to the raw id for future values.
 */
export interface AgentMode {
  id: string;
}

export interface AgentDescriptor {
  id: string;
  name: string;
  version: string;
  /** Provider family used for cross-provider reasoning filtering. */
  provider: string;
  inboundProtocol: AgentInboundProtocol;
  /** Model-switch mechanism used by the worker lifecycle. */
  switchMode: AgentSwitchMode;
  /**
   * How an active turn applies execution-mode changes. Missing means
   * `restart`: the Daemon interrupts and continues with a new turn.
   */
  execModeSwitch?: AgentSwitchTiming;
  /**
   * How an active turn applies model/effort changes. Missing means
   * `restart`.
   */
  modelSwitchTiming?: AgentSwitchTiming;
  capabilities: AgentCapabilities;
  /**
   * Execution modes this adapter can actually apply. The first entry is the
   * agent default. Undeclared agents expose no mode selection.
   */
  modes?: readonly AgentMode[];
  /**
   * Whether this adapter can route model traffic through the embedded gateway.
   * Undeclared adapters are treated as unsupported so new agents fail closed.
   */
  gatewayRouting?: boolean;
  /** Native-session capabilities actually provided by this adapter. */
  nativeContext?: NativeContextCapabilities;
  /**
   * Plan approval this adapter can produce. Only adapters that declare a
   * `plan` mode may declare it; missing means no plan approval.
   */
  planApproval?: PlanApprovalDescriptor;
}

export interface OpenSessionInput {
  sessionId: string;
  workspacePath: string;
  env?: Record<string, string>;
  /** Daemon sink for provider-native transcript lines. */
  transcriptSink?: NativeTranscriptSink;
  /** Native session to attach/resume when the worker opens. */
  nativeContext?: NativeContextRef;
}

export interface TurnAttachmentInput {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  /** Daemon-owned attachment path, readable by adapters. */
  daemonPath: string;
  /** Workspace-relative path visible to the Agent. */
  workspacePath: string;
}

export type AttachmentDelivery = 'native' | 'path';

export interface TurnInput {
  sessionId: string;
  turnId: string;
  agentId: string;
  input: string;
  modelRef: ModelRef;
  effort: EffortLevel;
  route: ModelRoute;
  /** Generic mode id frozen in the turn snapshot. */
  mode?: string;
  gateway?: GatewayTurnInfo;
  /** Native session that should serve this turn. */
  nativeContext?: NativeContextRef;
  /** Translated prior context when a seed/delta transfer is required. */
  context?: ContextBundle;
  /** User's original input without any daemon-injected handoff context. */
  originalInput?: string;
  /** Image and document attachments bound to this turn. */
  attachments?: TurnAttachmentInput[];
  /** Daemon-selected attachment delivery mode; adapters must not guess. */
  attachmentDelivery?: AttachmentDelivery;
  /** Daemon restart continuation: the synthetic input continues the task. */
  continuation?: boolean;
  /**
   * Start this turn in a fresh native context. Only adapters that support it
   * may honor it; others MUST fail with `fresh_context_unsupported`.
   */
  freshNativeContext?: boolean;
  /**
   * True when `input` is a slash command. Adapters MUST pass `input.input`
   * through unchanged and MUST NOT prepend fallback context text when context
   * delivery fails; they MUST fail with `context_handoff_failed` instead.
   */
  command?: boolean;
  /**
   * Optional out-of-turn callback for a predicted next user prompt produced by
   * the CLI after a successful turn. Adapters that do not support prompt
   * suggestions never call it. It is delivered after the turn is finalized and
   * must not be folded back into the turn's event stream.
   */
  onPromptSuggestion?: (text: string) => void;
}

/** A user message injected into an already running turn. */
export interface SteerTurnInput {
  sessionId: string;
  turnId: string;
  clientMessageId: string;
  input: string;
}

export interface WorkerHandle {
  respondPermission(requestId: string, allow: boolean): Promise<void>;
  /** Inject a user message into the running turn; omitted when unsupported. */
  steer?(input: SteerTurnInput): Promise<void>;
  /** Apply an execution mode to the active run; required for live adapters. */
  switchMode?(mode: string): Promise<SwitchResult>;
  /** Apply model/effort to the active run; required for live adapters. */
  switchModel?(ref: ModelRef, effort: EffortLevel): Promise<SwitchResult>;
  /** Resolve an in-turn plan approval; required for in_turn adapters. */
  respondPlanApproval?(
    approvalId: string,
    optionId: string,
    feedback?: string,
  ): Promise<SwitchResult>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
}

export type AgentEvent =
  | {
      type: 'delta';
      text: string;
      provider?: string;
      itemId?: string;
      parentToolUseId?: string | null;
    }
  | { type: 'item_started'; item: TranscriptItem }
  | { type: 'item_completed'; item: TranscriptItem }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'permission_request'; requestId: string; kind: string; detail: string }
  | {
      type: 'mode_observed';
      mode: string;
      source: 'system_init' | 'system_status';
    }
  | {
      type: 'plan_proposed';
      text: string;
      source: 'plan_item' | 'final_text';
      contextUsage?: PlanContextUsage;
    }
  | {
      type: 'plan_approval_request';
      approvalId: string;
      plan: string;
      options: readonly PlanApprovalOption[];
      contextUsage?: PlanContextUsage;
    }
  | ({ type: 'usage' } & TokenUsage)
  | ({ type: 'usage_progress' } & TokenUsage)
  | {
      type: 'context_usage';
      /** Tokens currently occupying the model context window. */
      usedTokens: number;
      /** Provider-reported window; Daemon falls back to model capabilities. */
      windowTokens?: number;
    }
  | {
      type: 'local_command';
      /** Command name without the leading slash. */
      name: string;
      /** Trimmed arguments; omitted when empty. */
      args?: string;
      /** User-visible output; empty string means no output. */
      output: string;
      /** Error output is shown in place without failing the turn. */
      isError?: boolean;
      /** Stable diagnostic code, e.g. command_invalid_argument. */
      code?: string;
    }
  | {
      /**
       * The CLI compacted its model context at this point in the stream,
       * whether triggered by a slash command or automatically by the CLI.
       * Emitted at detection time so the durable marker keeps stream order.
       */
      type: 'context_compaction';
      /** Summary written by the CLI when it can be read. */
      summary?: string;
    }
  | { type: 'completed'; text: string }
  | {
      type: 'native_context';
      action: 'bound' | 'resumed' | 'invalidated';
      ref: NativeContextRef;
      reason?: string;
    }
  | { type: 'error'; message: string; code?: string };

export interface AgentHealth {
  ok: boolean;
  detail?: string;
}

export type SwitchResult = { ok: true } | { ok: false; reason: string };

export type AgentModelState = 'ready' | 'unsupported' | 'unavailable' | 'error';

/** One model advertised by an Agent CLI's own catalog. */
export interface AgentModelEntry {
  modelId: string;
  contextWindow?: number;
  /** Native effort levels advertised by the Agent CLI for this model. */
  effortLevels?: EffortLevel[];
  vision?: boolean;
  reasoning?: boolean;
  toolCalling?: boolean;
}

/**
 * Result of asking an Agent CLI for its official model catalog. `state` is
 * observational: a failed or unsupported probe lets the Daemon fall back to
 * its static snapshot instead of treating the list as empty.
 */
export interface AgentModelCatalog {
  models: AgentModelEntry[];
  state: AgentModelState;
  /** The CLI's current/default model, when it reports one. */
  defaultModelId?: string;
  /** Whether the CLI can switch to another advertised model natively. */
  switchSupported?: boolean;
  /** Stable machine code for diagnostics (never a credential). */
  code?: string;
  detail?: string;
}

export interface AgentCommandQuery {
  modelRef: ModelRef;
  effort: EffortLevel;
  /** Resolved route for the next turn, when known. */
  route?: ModelRoute;
  /**
   * Short-lived gateway credentials for a probing-only initialize. Present
   * only for idle local gateway sessions; adapters must never persist it or
   * expose it in events, transcripts, logs or error details.
   */
  gateway?: GatewayTurnInfo;
  /** Generic mode id that the session would use for the next turn. */
  mode?: string;
  /** Ask the adapter to re-probe instead of serving its cache. */
  refresh?: boolean;
  /**
   * When true the adapter must not start a new process or ACP peer; it may
   * only answer from an existing cache (or return unavailable).
   */
  cachedOnly?: boolean;
  timeout?: number;
}

export interface ProviderAdapter extends WorkerHandle {
  describe(): AgentDescriptor;
  /** How this adapter's transcript lines reach durable storage. */
  transcriptSource(): TranscriptSource;
  /** Native-session capabilities, when the adapter supports them. */
  nativeContextCapabilities?(): NativeContextCapabilities | undefined;
  /** Attach/resume result for the session opened by openSession. */
  nativeContextStatus?(): NativeContextStatus;
  /** Preflight native resume before the Daemon writes a user turn. */
  resumeNativeContext?(
    input: NativeContextResumeInput,
  ): Promise<NativeContextResumeResult>;
  /** Flush any buffered native transcript lines before finalizing a turn. */
  flushNative?(): Promise<void>;
  /** Native transcript files the Daemon should tail into durable rows. */
  nativeTranscriptFiles?(): NativeTranscriptFile[];
  /** Slash-command catalog declared by the underlying CLI, when supported. */
  listCommands?(input: AgentCommandQuery): Promise<AgentCommandList>;
  openSession(input: OpenSessionInput): Promise<void>;
  startTurn(input: TurnInput): AsyncIterable<AgentEvent>;
  switchModel(ref: ModelRef, effort: EffortLevel): Promise<SwitchResult>;
  health(): Promise<AgentHealth>;
}
