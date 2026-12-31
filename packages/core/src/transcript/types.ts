import type { LocalCommand } from './local-command.js';

export type ItemStatus = 'inProgress' | 'completed' | 'failed' | 'canceled';

export interface TranscriptItemBase {
  id: string;
  turnId?: string;
  provider?: string;
  status?: ItemStatus;
  parentToolUseId?: string | null;
  startedAt?: number;
  completedAt?: number;
}

export interface AgentMessageItem extends TranscriptItemBase {
  type: 'agentMessage';
  text: string;
  phase?: 'commentary' | 'final_answer';
}

export interface ReasoningItem extends TranscriptItemBase {
  type: 'reasoning';
  summary: string[];
  content: string[];
  text?: string;
  signature?: string;
  encrypted?: string;
  redacted?: boolean;
  raw?: unknown;
}

export type ToolCallKind = 'command' | 'fileChange' | 'mcp' | 'webSearch' | 'dynamic' | 'other';

export interface ToolCallItem extends TranscriptItemBase {
  type: 'toolCall';
  name: string;
  kind: ToolCallKind;
  input?: unknown;
  result?: unknown;
  isError?: boolean;
  raw?: unknown;
  /** Parsed subagent transcript items linked to this Task tool call. */
  subagentItems?: TranscriptItem[];
}

export interface RawTranscriptItem extends TranscriptItemBase {
  type: 'raw';
  itemType?: string;
  item: unknown;
}

export interface TranscriptAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export interface UserTranscriptItem {
  type: 'user';
  id: string;
  turnId?: string;
  clientTurnId?: string;
  text: string;
  attachments?: TranscriptAttachment[];
  /** Set when this row is a CLI local slash command (e.g. /clear). */
  localCommand?: LocalCommand;
  /**
   * Set when this turn ran without delivering pending native history (ACP or
   * text handoff). Durable: rebuilt from turn.started context provenance.
   */
  contextDeferred?: { fromSeq: number; throughSeq: number };
  agentId?: string;
  provider?: string;
  status?: ItemStatus;
  completedAt?: number;
  createdAt?: number;
  optimistic?: boolean;
  /** Set when this user message was injected into a running turn (steering). */
  steered?: boolean;
}

export interface AgentSwitchItem {
  type: 'agentSwitch';
  id: string;
  turnId?: string;
  provider?: string;
  status?: ItemStatus;
  completedAt?: number;
  agentId: string;
  previousAgentId?: string;
  createdAt?: number;
}

export type ModelSwitchReason = 'agent_switch' | 'auto_fallback';

export interface ModelSwitchItem {
  type: 'modelSwitch';
  id: string;
  turnId?: string;
  provider?: string;
  status?: ItemStatus;
  completedAt?: number;
  model: { providerId: string; modelId: string };
  previousModel?: { providerId: string; modelId: string };
  reason: ModelSwitchReason;
  createdAt?: number;
}

export interface TurnStatusItem {
  type: 'turnStatus';
  id: string;
  turnId: string;
  provider?: string;
  status: 'failed' | 'canceled';
  completedAt?: number;
  code?: string;
  message?: string;
  createdAt?: number;
}

export type PlanApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'feedback'
  | 'superseded'
  | 'canceled'
  | 'error';

export interface PlanApprovalOptionView {
  id: string;
  label?: string;
  kind: 'approve' | 'reject' | 'feedback';
  targetMode?: string;
  freshContext?: boolean;
  showContextUsage?: boolean;
}

export interface PlanApprovalUsage {
  usedTokens: number;
  windowTokens: number;
}

export interface PlanApprovalItem extends TranscriptItemBase {
  type: 'planApproval';
  approvalId: string;
  /**
   * Ordinal among in-turn plan approvals of the same turn, used to re-anchor
   * the card after its ExitPlanMode tool call when the mirrored native line
   * arrives later than the requested event.
   */
  requestIndex?: number;
  placement: 'in_turn' | 'post_turn';
  plan: string;
  options: PlanApprovalOptionView[];
  contextUsage: PlanApprovalUsage | null;
  approvalStatus: PlanApprovalStatus;
  selectedOptionId?: string;
  feedback?: string;
  mode?: string;
  error?: string;
}

export type TranscriptItem =
  | UserTranscriptItem
  | AgentMessageItem
  | ReasoningItem
  | ToolCallItem
  | RawTranscriptItem
  | AgentSwitchItem
  | ModelSwitchItem
  | PlanApprovalItem
  | TurnStatusItem;

export type TranscriptItemKind = TranscriptItem['type'];

/**
 * Minimal event view shared by the daemon (EventEnvelope) and clients
 * (proto/MobileEvent converted to a payload object).
 */
export interface TranscriptEvent {
  type: string;
  payload: unknown;
  seq?: number;
  turnId?: string;
  createdAt?: number;
}
