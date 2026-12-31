import type {
  AgentMessageItem,
  AgentSwitchItem,
  ModelSwitchItem,
  ModelSwitchReason,
  ReasoningItem,
  ToolCallItem,
  TranscriptAttachment,
  TranscriptItem,
  TurnStatusItem,
  UserTranscriptItem,
} from './types.js';
import {
  MIRRORED_LINE_TYPES,
  contentBlocks,
  isRecord,
  isSyntheticNoResponseLine,
  isTranscriptLine,
  record,
  steeredUserLineUuid,
  stringValue,
  textFromContent,
  toolKind,
  type TranscriptLine,
  type TranscriptRow,
} from './lines.js';
import {
  localCommandText,
  parseLocalCommandText,
  stripAnsiEscapes,
  type LocalCommand,
} from './local-command.js';
import { stripHandoffWrapper } from './render.js';
import {
  anchorPlanApprovalCards,
  planApprovalItemId,
  planApprovalItemOf,
  resolvedPlanApprovalItem,
} from './plan-approval.js';

let nextId = 0;

function generatedId(prefix: string): string {
  nextId += 1;
  return `${prefix}-${nextId}`;
}

function modelRefOf(
  value: unknown,
): { providerId: string; modelId: string } | undefined {
  const ref = record(value);
  const providerId = stringValue(ref.providerId);
  const modelId = stringValue(ref.modelId);
  if (providerId === undefined || modelId === undefined) return undefined;
  return { providerId, modelId };
}

function modelSwitchReasonOf(value: unknown): ModelSwitchReason | undefined {
  return value === 'agent_switch' || value === 'auto_fallback' ? value : undefined;
}

function timestamp(row: TranscriptRow): number | undefined {
  if (row.createdAt !== undefined) return row.createdAt;
  if (row.timestamp !== undefined) {
    const parsed = Date.parse(row.timestamp);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

export interface TranscriptBuilderOptions {
  /** Deterministic id prefix for tests; production can use the default. */
  idPrefix?: string;
}

interface TurnBinding {
  clientTurnId?: string;
  agentId?: string;
  provider?: string;
  handoff?: boolean;
  attachments?: TranscriptAttachment[];
  /** Pending native history this turn intentionally did not deliver. */
  deferred?: { fromSeq: number; throughSeq: number };
}

function transcriptAttachments(value: unknown): TranscriptAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const attachments: TranscriptAttachment[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (
      typeof record.id !== 'string' ||
      typeof record.name !== 'string' ||
      typeof record.mimeType !== 'string' ||
      typeof record.size !== 'number' ||
      typeof record.sha256 !== 'string'
    ) {
      continue;
    }
    attachments.push({
      id: record.id,
      name: record.name,
      mimeType: record.mimeType,
      size: record.size,
      sha256: record.sha256,
    });
  }
  return attachments.length === 0 ? undefined : attachments;
}

function deferredContext(value: unknown): { fromSeq: number; throughSeq: number } | undefined {
  const context = record(value);
  if (context.mode !== 'deferred') return undefined;
  const fromSeq = context.fromSeq;
  const throughSeq = context.throughSeq;
  return typeof fromSeq === 'number' && typeof throughSeq === 'number'
    ? { fromSeq, throughSeq }
    : undefined;
}

export class TranscriptBuilder {
  private readonly durableItems: TranscriptItem[] = [];
  private readonly turnBindings = new Map<string, TurnBinding>();
  private readonly usersByClientTurnId = new Map<string, UserTranscriptItem>();
  private readonly realUserTurns = new Set<string>();
  private readonly fallbackUserByTurn = new Map<string, UserTranscriptItem>();
  private readonly itemsById = new Map<string, TranscriptItem>();
  /** Position of each item in `durableItems`, so upserts stay O(1). */
  private readonly indexById = new Map<string, number>();
  /** Cached array snapshot; item objects are shared and never mutated in place. */
  private snapshot: TranscriptItem[] | null = null;
  private readonly sidechainByAgentId = new Map<string, TranscriptItem[]>();
  private readonly agentIdToToolUseId = new Map<string, string>();
  /** Most recent local command, used to attach its stdout system row. */
  private lastLocalCommandItem: UserTranscriptItem | null = null;
  private lastSeqValue = 0;
  private readonly idPrefix: string;

  constructor(options: TranscriptBuilderOptions = {}) {
    this.idPrefix = options.idPrefix ?? 'item';
  }

  get lastSeq(): number {
    return this.lastSeqValue;
  }

  addOptimisticUser(
    clientTurnId: string,
    text: string,
    id?: string,
    attachments?: TranscriptAttachment[],
  ): UserTranscriptItem {
    const existing = this.usersByClientTurnId.get(clientTurnId);
    if (existing !== undefined) {
      const next: UserTranscriptItem = {
        ...existing,
        text,
        ...(attachments === undefined ? {} : { attachments }),
      };
      this.replaceItem(existing, next);
      this.usersByClientTurnId.set(clientTurnId, next);
      return next;
    }
    const item: UserTranscriptItem = {
      type: 'user',
      id: id ?? generatedId(`${this.idPrefix}-user`),
      clientTurnId,
      text,
      ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
      optimistic: true,
    };
    this.usersByClientTurnId.set(clientTurnId, item);
    this.pushItem(item);
    return item;
  }

  applyDurable(event: TranscriptRow): void {
    if (event.seq !== undefined) {
      if (event.seq <= this.lastSeqValue) return;
      this.lastSeqValue = event.seq;
    }
    if (event.rowKind === 'line') {
      this.applyLine(event);
      return;
    }
    this.applyDaemonRow(event);
  }

  /**
   * Immutable snapshot of the projected items. Item objects are shared between
   * snapshots; every mutation replaces the affected item (copy-on-write), so a
   * previously returned snapshot never observes later changes.
   */
  durable(): TranscriptItem[] {
    if (this.snapshot === null) this.snapshot = this.durableItems.slice();
    return this.snapshot.slice();
  }

  /** Apply a page of rows without projecting on every row. */
  applyDurableBatch(rows: readonly TranscriptRow[]): void {
    for (const row of rows) this.applyDurable(row);
  }

  private applyDaemonRow(event: TranscriptRow): void {
    const payload = record(event.payload);
    switch (event.type) {
      case 'turn.started': {
        const turnId = stringValue(payload.turnId) ?? event.turnId;
        if (turnId === undefined) return;
        const clientTurnId = stringValue(payload.clientTurnId);
        const agentId = stringValue(payload.agentId);
        const provider = stringValue(payload.provider);
        const deferred = deferredContext(payload.context);
        const attachments = transcriptAttachments(payload.attachments);
        const binding: TurnBinding = {
          ...(clientTurnId === undefined ? {} : { clientTurnId }),
          ...(agentId === undefined ? {} : { agentId }),
          ...(provider === undefined ? {} : { provider }),
          ...(attachments === undefined ? {} : { attachments }),
          ...(payload.handoff === true ? { handoff: true } : {}),
          ...(deferred === undefined ? {} : { deferred }),
        };
        this.turnBindings.set(turnId, binding);
        return;
      }
      case 'turn.completed': {
        return;
      }
      case 'turn.failed':
      case 'turn.canceled': {
        const turnId = stringValue(payload.turnId) ?? event.turnId;
        if (turnId === undefined) return;
        const code = stringValue(payload.code);
        const message = stringValue(payload.message);
        const status: TurnStatusItem = {
          type: 'turnStatus',
          id: `turn-status-${turnId}`,
          turnId,
          status: event.type === 'turn.failed' ? 'failed' : 'canceled',
          ...(code === undefined ? {} : { code }),
          ...(message === undefined ? {} : { message }),
          ...(event.createdAt === undefined ? {} : { createdAt: event.createdAt }),
        };
        this.pushItem(status);
        return;
      }
      case 'session.agent.changed': {
        const agentId = stringValue(payload.agentId);
        if (agentId === undefined) return;
        const previousAgentId = stringValue(payload.previousAgentId);
        const item: AgentSwitchItem = {
          type: 'agentSwitch',
          id: event.seq === undefined ? generatedId(`${this.idPrefix}-switch`) : `agent-switch-${event.seq}`,
          agentId,
          ...(previousAgentId === undefined ? {} : { previousAgentId }),
          ...(event.createdAt === undefined ? {} : { createdAt: event.createdAt }),
        };
        this.pushItem(item);
        return;
      }
      case 'session.model.changed': {
        const model = modelRefOf(payload.model);
        const previousModel = modelRefOf(payload.previousModel);
        const reason = modelSwitchReasonOf(payload.reason);
        if (model === undefined || reason === undefined) return;
        if (
          previousModel !== undefined &&
          previousModel.providerId === model.providerId &&
          previousModel.modelId === model.modelId
        ) {
          return;
        }
        const item: ModelSwitchItem = {
          type: 'modelSwitch',
          id:
            event.seq === undefined
              ? generatedId(`${this.idPrefix}-model-switch`)
              : `model-switch-${event.seq}`,
          model,
          ...(previousModel === undefined ? {} : { previousModel }),
          reason,
          ...(event.createdAt === undefined ? {} : { createdAt: event.createdAt }),
        };
        this.pushItem(item);
        return;
      }
      case 'plan.approval.requested': {
        const item = planApprovalItemOf(payload, event.turnId);
        if (item === null || this.itemsById.has(item.id)) return;
        if (item.placement === 'in_turn' && item.turnId !== undefined) {
          this.pushItem({
            ...item,
            requestIndex: this.nextPlanApprovalIndex(item.turnId),
          });
          return;
        }
        this.pushItem(item);
        return;
      }
      case 'plan.approval.resolved': {
        const approvalId = stringValue(payload.approvalId);
        if (approvalId === undefined) return;
        const existing = this.itemsById.get(planApprovalItemId(approvalId));
        if (existing === undefined || existing.type !== 'planApproval') return;
        if (existing.approvalStatus !== 'pending') return;
        this.replaceItem(existing, resolvedPlanApprovalItem(existing, payload));
        return;
      }
      default:
        return;
    }
  }

  private applyLine(row: TranscriptRow): void {
    if (!isTranscriptLine(row.payload)) return;
    const line = row.payload as TranscriptLine;
    if (!MIRRORED_LINE_TYPES.has(line.type)) return;
    // CLI bookkeeping ("No response requested.") must never surface as an
    // assistant message, live, replayed, or in sessions stored before this rule.
    if (isSyntheticNoResponseLine(line)) return;
    if (row.isSidechain === true || (row.subpath !== undefined && row.subpath !== '')) {
      this.applySidechainLine(row, line);
      return;
    }
    switch (line.type) {
      case 'user':
        this.applyUserLine(row, line);
        return;
      case 'assistant':
        this.applyAssistantLine(row, line);
        return;
      case 'system':
        this.applySystemLine(row, line);
        return;
      default:
        return;
    }
  }

  private applyUserLine(row: TranscriptRow, line: TranscriptLine): void {
    const turnId = row.turnId;
    const binding = turnId === undefined ? undefined : this.turnBindings.get(turnId);
    const provider = this.lineProvider(row, line, binding);
    const createdAt = timestamp(row);
    const content = record(line.message).content;
    const text = textFromContent(content);
    // Claude Code records CLI-injected, model-facing context (skill bodies,
    // reminders, image annotations) as user rows flagged isMeta. They are not
    // human input, so they never surface as user messages -- including rows
    // stored before this rule. Tool results still merge.
    if (line.isMeta === true) {
      this.mergeToolResults(row, line, createdAt);
      return;
    }
    if (line.agentgoClientMessageId !== undefined) {
      if (line.isCompactSummary !== true && text.length > 0) {
        this.applySteeredUserLine(
          row,
          line,
          line.agentgoClientMessageId,
          text,
          turnId,
          provider,
          binding,
          createdAt,
        );
      }
      this.mergeToolResults(row, line, createdAt);
      return;
    }
    const hasAttachments =
      binding?.attachments !== undefined && binding.attachments.length > 0;
    if (line.isCompactSummary !== true && (text.length > 0 || hasAttachments)) {
      const rendered = binding?.handoff === true ? stripHandoffWrapper(text) : text;
      const parsed = parseLocalCommandText(rendered);
      if (parsed?.kind === 'caveat') {
        // Model-facing context for a local command, not a user message.
        this.mergeToolResults(row, line, createdAt);
        return;
      }
      if (parsed?.kind === 'command') {
        const command: LocalCommand = {
          name: parsed.command.name,
          ...(parsed.command.args === undefined ? {} : { args: parsed.command.args }),
          ...(parsed.command.message === undefined
            ? {}
            : { message: parsed.command.message }),
        };
        const item = this.upsertUserItem(
          row,
          line,
          text,
          localCommandText(command),
          turnId,
          provider,
          binding,
          createdAt,
          command,
        );
        if (item !== null) this.lastLocalCommandItem = item;
        this.mergeToolResults(row, line, createdAt);
        return;
      }
      if (parsed?.kind === 'output') {
        this.applyLocalCommandOutput(parsed.text);
        this.mergeToolResults(row, line, createdAt);
        return;
      }
      this.lastLocalCommandItem = null;
      if (rendered.length > 0 && line.agentgoFallback !== true) {
        this.upsertUserItem(row, line, text, rendered, turnId, provider, binding, createdAt);
      } else if (rendered.length > 0) {
        this.applyFallbackUser(row, line, rendered, turnId, provider, binding, createdAt);
      } else if (hasAttachments && line.agentgoFallback !== true) {
        this.upsertUserItem(row, line, text, '', turnId, provider, binding, createdAt);
      } else if (hasAttachments) {
        this.applyFallbackUser(row, line, '', turnId, provider, binding, createdAt);
      }
    }
    this.mergeToolResults(row, line, createdAt);
  }

  private applySteeredUserLine(
    row: TranscriptRow,
    line: TranscriptLine,
    clientMessageId: string,
    text: string,
    turnId: string | undefined,
    provider: string | undefined,
    binding: TurnBinding | undefined,
    createdAt: number | undefined,
  ): void {
    const id = line.uuid ?? steeredUserLineUuid(clientMessageId);
    const item: UserTranscriptItem = {
      type: 'user',
      id,
      ...(turnId === undefined ? {} : { turnId }),
      ...(binding?.agentId === undefined ? {} : { agentId: binding.agentId }),
      ...(provider === undefined ? {} : { provider }),
      text,
      status: 'completed',
      optimistic: false,
      steered: true,
      ...(createdAt === undefined ? {} : { createdAt }),
    };
    if (turnId !== undefined) this.realUserTurns.add(turnId);
    this.pushItem(item);
  }

  private applyLocalCommandOutput(text: string, isError = false, code?: string): void {
    const item = this.lastLocalCommandItem;
    if (item === null || item.localCommand === undefined) return;
    const output = stripAnsiEscapes(text).trim();
    if (output.length === 0) return;
    const next: UserTranscriptItem = {
      ...item,
      localCommand: {
        ...item.localCommand,
        output,
        ...(isError ? { isError: true } : {}),
        ...(code === undefined ? {} : { code }),
      },
    };
    this.replaceItem(item, next);
    if (next.clientTurnId !== undefined && this.usersByClientTurnId.get(next.clientTurnId) === item) {
      this.usersByClientTurnId.set(next.clientTurnId, next);
    }
    this.lastLocalCommandItem = next;
  }

  private upsertUserItem(
    row: TranscriptRow,
    line: TranscriptLine,
    rawText: string,
    text: string,
    turnId: string | undefined,
    provider: string | undefined,
    binding: TurnBinding | undefined,
    createdAt: number | undefined,
    localCommand?: LocalCommand,
  ): UserTranscriptItem | null {
    const clientTurnId = binding?.clientTurnId;
    if (clientTurnId !== undefined) {
      const optimistic = this.usersByClientTurnId.get(clientTurnId);
      if (optimistic !== undefined) {
        // Normalize to the durable line id so incremental projection and a
        // cold replay of the same rows agree. The previous snapshot keeps
        // pointing at the old optimistic object, so it is never rewritten.
        const id =
          line.uuid ??
          (row.seq === undefined ? generatedId(`${this.idPrefix}-user`) : `line-${row.seq}`);
        const next: UserTranscriptItem = {
          ...optimistic,
          id,
          text,
          optimistic: false,
          status: 'completed',
          ...(binding?.attachments === undefined ? {} : { attachments: binding.attachments }),
          ...(localCommand === undefined ? {} : { localCommand }),
          ...(turnId === undefined ? {} : { turnId }),
          ...(provider === undefined ? {} : { provider }),
          ...(binding?.agentId === undefined ? {} : { agentId: binding.agentId }),
          ...(binding?.deferred === undefined ? {} : { contextDeferred: binding.deferred }),
          ...(createdAt === undefined ? {} : { createdAt }),
        };
        this.replaceItem(optimistic, next);
        this.usersByClientTurnId.set(clientTurnId, next);
        if (turnId !== undefined && localCommand === undefined) {
          this.realUserTurns.add(turnId);
        }
        return next;
      }
    }
    if (localCommand === undefined) {
      if (turnId !== undefined) {
        const fallback = this.fallbackUserByTurn.get(turnId);
        if (fallback !== undefined) {
          const next: UserTranscriptItem = {
            ...fallback,
            text,
            optimistic: false,
            ...(binding?.attachments === undefined ? {} : { attachments: binding.attachments }),
            ...(binding?.deferred === undefined ? {} : { contextDeferred: binding.deferred }),
          };
          this.replaceItem(fallback, next);
          this.fallbackUserByTurn.delete(turnId);
          this.realUserTurns.add(turnId);
          return next;
        }
        if (this.realUserTurns.has(turnId)) return null;
      }
    }
    const item: UserTranscriptItem = {
      type: 'user',
      id: line.uuid ?? (row.seq === undefined ? generatedId(`${this.idPrefix}-user`) : `line-${row.seq}`),
      ...(turnId === undefined ? {} : { turnId }),
      ...(clientTurnId === undefined ? {} : { clientTurnId }),
      ...(binding?.agentId === undefined ? {} : { agentId: binding.agentId }),
      ...(binding?.attachments === undefined ? {} : { attachments: binding.attachments }),
      ...(binding?.deferred === undefined ? {} : { contextDeferred: binding.deferred }),
      ...(provider === undefined ? {} : { provider }),
      text,
      ...(localCommand === undefined ? {} : { localCommand }),
      status: 'completed',
      optimistic: false,
      ...(createdAt === undefined ? {} : { createdAt }),
    };
    if (clientTurnId !== undefined) this.usersByClientTurnId.set(clientTurnId, item);
    if (turnId !== undefined && localCommand === undefined) this.realUserTurns.add(turnId);
    this.pushItem(item);
    return item;
  }

  private applyFallbackUser(
    row: TranscriptRow,
    line: TranscriptLine,
    text: string,
    turnId: string | undefined,
    provider: string | undefined,
    binding: TurnBinding | undefined,
    createdAt: number | undefined,
  ): void {
    if (turnId !== undefined && this.realUserTurns.has(turnId)) return;
    const item: UserTranscriptItem = {
      type: 'user',
      id:
        line.uuid ??
        (row.seq === undefined ? generatedId(`${this.idPrefix}-user`) : `line-${row.seq}`),
      ...(turnId === undefined ? {} : { turnId }),
      ...(binding?.attachments === undefined ? {} : { attachments: binding.attachments }),
      ...(binding?.deferred === undefined ? {} : { contextDeferred: binding.deferred }),
      text,
      status: 'completed',
      ...(provider === undefined ? {} : { provider }),
      ...(createdAt === undefined ? {} : { createdAt }),
    };
    if (turnId !== undefined) this.fallbackUserByTurn.set(turnId, item);
    this.pushItem(item);
  }

  private applyAssistantLine(row: TranscriptRow, line: TranscriptLine): void {
    const turnId = row.turnId;
    const binding = turnId === undefined ? undefined : this.turnBindings.get(turnId);
    const provider = this.lineProvider(row, line, binding);
    const createdAt = timestamp(row);
    const blocks = contentBlocks(line);
    const lineUuid = line.uuid ?? (row.seq === undefined ? undefined : `line-${row.seq}`);
    const single = blocks.length === 1 && line.agentgoItemId !== undefined;
    blocks.forEach((rawBlock, index) => {
      if (!isRecord(rawBlock)) return;
      const block = rawBlock;
      const blockType = stringValue(block.type) ?? 'unknown';
      const fallbackId = lineUuid === undefined ? generatedId(`${this.idPrefix}-block`) : undefined;
      if (blockType === 'text') {
        const text = stringValue(block.text) ?? '';
        if (text.length === 0) return;
        const id = single
          ? (line.agentgoItemId as string)
          : lineUuid === undefined
            ? (fallbackId as string)
            : `${lineUuid}:text:${index}`;
        const item: AgentMessageItem = {
          type: 'agentMessage',
          id,
          ...(turnId === undefined ? {} : { turnId }),
          text,
          status: 'completed',
          ...(provider === undefined ? {} : { provider }),
          ...(createdAt === undefined ? {} : { completedAt: createdAt }),
        };
        this.upsertItem(item);
        return;
      }
      if (blockType === 'thinking' || blockType === 'redacted_thinking') {
        const redacted = blockType === 'redacted_thinking';
        const id = single
          ? (line.agentgoItemId as string)
          : lineUuid === undefined
            ? (fallbackId as string)
            : `${lineUuid}:thinking:${index}`;
        const item: ReasoningItem = {
          type: 'reasoning',
          id,
          ...(turnId === undefined ? {} : { turnId }),
          summary: [],
          content: [],
          ...(typeof block.thinking === 'string' ? { text: block.thinking } : {}),
          ...(typeof block.signature === 'string' ? { signature: block.signature } : {}),
          ...(redacted && typeof block.data === 'string'
            ? { redacted: true, encrypted: block.data }
            : {}),
          ...(!redacted && typeof block.data === 'string' ? { encrypted: block.data } : {}),
          status: 'completed',
          ...(provider === undefined ? {} : { provider }),
          raw: block,
          ...(createdAt === undefined ? {} : { completedAt: createdAt }),
        };
        this.upsertItem(item);
        return;
      }
      if (
        blockType === 'tool_use' ||
        blockType === 'server_tool_use' ||
        blockType === 'mcp_tool_use'
      ) {
        const id =
          stringValue(block.id) ??
          (lineUuid === undefined
            ? (fallbackId as string)
            : `${lineUuid}:tool:${index}`);
        const item: ToolCallItem = {
          type: 'toolCall',
          id,
          ...(turnId === undefined ? {} : { turnId }),
          name: stringValue(block.name) ?? 'tool',
          kind: toolKind(stringValue(block.name), blockType),
          status: 'inProgress',
          input: block.input,
          ...(provider === undefined ? {} : { provider }),
          raw: block,
          ...(createdAt === undefined ? {} : { startedAt: createdAt }),
        };
        this.upsertItem(item);
        if (item.name === 'ExitPlanMode') {
          this.reanchorPlanApproval();
        }
        return;
      }
      if (blockType === 'tool_result') {
        this.mergeToolResult(
          stringValue(block.tool_use_id) ?? stringValue(block.id),
          block,
          line,
          provider,
          turnId,
          createdAt,
        );
        return;
      }
      if (blockType === 'agentgo_raw') {
        const id = single
          ? (line.agentgoItemId as string)
          : lineUuid === undefined
            ? (fallbackId as string)
            : `${lineUuid}:raw:${index}`;
        this.upsertItem({
          type: 'raw',
          id,
          ...(turnId === undefined ? {} : { turnId }),
          itemType: stringValue(block.itemType) ?? 'raw',
          item: block.item ?? block,
          status: 'completed',
          ...(provider === undefined ? {} : { provider }),
        });
        return;
      }
      const id = lineUuid === undefined ? (fallbackId as string) : `${lineUuid}:raw:${index}`;
      this.upsertItem({
        type: 'raw',
        id,
        ...(turnId === undefined ? {} : { turnId }),
        itemType: blockType,
        item: block,
        status: 'completed',
        ...(provider === undefined ? {} : { provider }),
      });
    });
  }

  private applySystemLine(row: TranscriptRow, line: TranscriptLine): void {
    if (line.subtype === 'local_command') {
      const content = stringValue(line.content);
      if (content !== undefined) {
        if (line.agentgoLocalCommandRaw === true) {
          this.applyLocalCommandOutput(
            content,
            line.agentgoLocalCommandError === true,
            stringValue(line.agentgoLocalCommandCode),
          );
        } else {
          const parsed = parseLocalCommandText(content);
          this.applyLocalCommandOutput(parsed?.kind === 'output' ? parsed.text : content);
        }
      }
      return;
    }
    if (line.subtype !== 'compact_boundary') return;
    const item: TranscriptItem = {
      type: 'raw',
      id:
        line.uuid === undefined
          ? (row.seq === undefined ? generatedId(`${this.idPrefix}-compact`) : `line-${row.seq}`)
          : line.uuid,
      ...(row.turnId === undefined ? {} : { turnId: row.turnId }),
      itemType: 'compact_boundary',
      item: line,
      status: 'completed',
      ...(row.provider === undefined ? {} : { provider: row.provider }),
    };
    this.upsertItem(item);
  }

  /**
   * Subagent lines are stored under their own subpath. They never join the
   * main chain; when a Task tool result exposes the agent id they are attached
   * to that tool call for future nested rendering.
   */
  private applySidechainLine(row: TranscriptRow, line: TranscriptLine): void {
    // Meta user rows are model-facing context in subagent transcripts too.
    if (line.type === 'user' && line.isMeta === true) return;
    const parentToolUseId = stringValue(line.agentgoParentToolUseId);
    if (parentToolUseId !== undefined) {
      const target = this.itemsById.get(parentToolUseId);
      if (target !== undefined && target.type === 'toolCall') {
        this.attachSubagentItems(
          parentToolUseId,
          this.parseStandaloneItems(row, line, this.lineProvider(row, line, undefined)),
        );
        return;
      }
    }
    const agentId =
      stringValue(line.agentId) ?? stringValue(row.subpath)?.replace(/^subagents\/agent-/, '');
    const provider = this.lineProvider(row, line, undefined);
    const items = this.parseStandaloneItems(row, line, provider);
    if (items.length === 0) return;
    if (agentId === undefined) return;
    const existing = this.sidechainByAgentId.get(agentId);
    if (existing === undefined) this.sidechainByAgentId.set(agentId, items);
    else existing.push(...items);
    const toolUseId = this.agentIdToToolUseId.get(agentId);
    if (toolUseId !== undefined) this.attachSubagentItems(toolUseId, items);
  }

  private parseStandaloneItems(
    row: TranscriptRow,
    line: TranscriptLine,
    provider: string | undefined,
  ): TranscriptItem[] {
    const items: TranscriptItem[] = [];
    const createdAt = timestamp(row);
    const lineKey =
      line.uuid ??
      (row.seq === undefined ? generatedId(`${this.idPrefix}-subline`) : `line-${row.seq}`);
    for (const [index, rawBlock] of contentBlocks(line).entries()) {
      if (!isRecord(rawBlock)) continue;
      const blockType = stringValue(rawBlock.type) ?? 'unknown';
      const text = stringValue(rawBlock.text) ?? '';
      const id = `${lineKey}:sub:${index}`;
      if (blockType === 'text' && text.length > 0) {
        items.push({
          type: 'agentMessage',
          id,
          ...(row.turnId === undefined ? {} : { turnId: row.turnId }),
          text,
          status: 'completed',
          ...(provider === undefined ? {} : { provider }),
          ...(createdAt === undefined ? {} : { completedAt: createdAt }),
        });
        continue;
      }
      if (blockType === 'thinking' || blockType === 'redacted_thinking') {
        items.push({
          type: 'reasoning',
          id,
          ...(row.turnId === undefined ? {} : { turnId: row.turnId }),
          summary: [],
          content: [],
          ...(typeof rawBlock.thinking === 'string' ? { text: rawBlock.thinking } : {}),
          status: 'completed',
          ...(provider === undefined ? {} : { provider }),
        });
        continue;
      }
      items.push({
        type: 'raw',
        id,
        ...(row.turnId === undefined ? {} : { turnId: row.turnId }),
        itemType: 'subagent',
        item: rawBlock,
        status: 'completed',
        ...(provider === undefined ? {} : { provider }),
      });
    }
    return items;
  }

  private attachSubagentItems(toolUseId: string, items: TranscriptItem[]): void {
    const item = this.itemsById.get(toolUseId);
    if (item === undefined || item.type !== 'toolCall') return;
    const existing = item.subagentItems ?? [];
    const known = new Set(existing.map((entry) => entry.id));
    const next: ToolCallItem = {
      ...item,
      subagentItems: [...existing, ...items.filter((entry) => !known.has(entry.id))],
    };
    this.replaceItem(item, next);
  }

  private mergeToolResults(
    row: TranscriptRow,
    line: TranscriptLine,
    createdAt: number | undefined,
  ): void {
    const provider = this.lineProvider(row, line, undefined);
    const turnId = row.turnId;
    for (const rawBlock of contentBlocks(line)) {
      if (!isRecord(rawBlock) || rawBlock.type !== 'tool_result') continue;
      this.mergeToolResult(
        stringValue(rawBlock.tool_use_id),
        rawBlock,
        line,
        provider,
        turnId,
        createdAt,
      );
    }
  }

  private mergeToolResult(
    toolUseId: string | undefined,
    block: Record<string, unknown>,
    line: TranscriptLine,
    provider: string | undefined,
    turnId: string | undefined,
    createdAt: number | undefined,
  ): void {
    if (toolUseId === undefined) return;
    const isError = block.is_error === true;
    const structured = line.toolUseResult;
    const existing = this.itemsById.get(toolUseId);
    if (existing !== undefined && existing.type === 'toolCall') {
      const next: ToolCallItem = {
        ...existing,
        status: isError ? 'failed' : 'completed',
        result: {
          content: block.content,
          ...(structured === undefined ? {} : { structured }),
        },
        ...(isError ? { isError: true } : {}),
        ...(createdAt === undefined ? {} : { completedAt: createdAt }),
      };
      this.replaceItem(existing, next);
    } else {
      const item: ToolCallItem = {
        type: 'toolCall',
        id: toolUseId,
        ...(turnId === undefined ? {} : { turnId }),
        name: 'tool',
        kind: 'other',
        status: isError ? 'failed' : 'completed',
        result: {
          content: block.content,
          ...(structured === undefined ? {} : { structured }),
        },
        ...(isError ? { isError: true } : {}),
        ...(provider === undefined ? {} : { provider }),
        ...(createdAt === undefined ? {} : { completedAt: createdAt }),
      };
      this.pushItem(item);
    }
    const resultRecord = record(structured);
    const agentId = stringValue(resultRecord.agentId);
    if (agentId !== undefined) {
      this.agentIdToToolUseId.set(agentId, toolUseId);
      const parked = this.sidechainByAgentId.get(agentId);
      if (parked !== undefined) {
        this.attachSubagentItems(toolUseId, parked);
        this.sidechainByAgentId.delete(agentId);
      }
    }
  }

  private lineProvider(
    row: TranscriptRow,
    line: TranscriptLine,
    binding: TurnBinding | undefined,
  ): string | undefined {
    return line.agentgoProvider ?? row.provider ?? binding?.provider;
  }

  /** Next ordinal for an in-turn plan approval card of this turn. */
  private nextPlanApprovalIndex(turnId: string): number {
    let index = 0;
    for (const item of this.durableItems) {
      if (
        item.type === 'planApproval' &&
        item.placement === 'in_turn' &&
        item.turnId === turnId &&
        item.requestIndex !== undefined &&
        item.requestIndex > index
      ) {
        index = item.requestIndex;
      }
    }
    return index + 1;
  }

  /**
   * Keep in-turn cards after their ExitPlanMode tool calls. The daemon mirrors
   * native lines before emitting the requested event, but a delayed mirror (or
   * a session recorded before that rule) can arrive afterwards.
   */
  private reanchorPlanApproval(): void {
    const anchored = anchorPlanApprovalCards(this.durableItems);
    if (anchored === this.durableItems) return;
    this.durableItems.splice(0, this.durableItems.length, ...anchored);
    this.indexById.clear();
    for (let index = 0; index < this.durableItems.length; index += 1) {
      const item = this.durableItems[index];
      if (item !== undefined) this.indexById.set(item.id, index);
    }
    this.snapshot = null;
  }

  /** Upsert by id: a duplicate id replaces the existing durable item. */
  private upsertItem(item: TranscriptItem): void {
    const existing = this.itemsById.get(item.id);
    if (existing === undefined) {
      this.pushItem(item);
      return;
    }
    this.replaceItem(existing, item);
  }

  private pushItem(item: TranscriptItem): void {
    this.indexById.set(item.id, this.durableItems.length);
    this.durableItems.push(item);
    this.itemsById.set(item.id, item);
    this.snapshot = null;
  }

  /** Replace an existing item object; previous snapshots keep the old object. */
  private replaceItem(existing: TranscriptItem, next: TranscriptItem): void {
    let index = this.indexById.get(existing.id);
    if (index === undefined || this.durableItems[index] !== existing) {
      index = this.durableItems.indexOf(existing);
      if (index >= 0) this.indexById.set(existing.id, index);
    }
    if (index >= 0) {
      this.durableItems[index] = next;
    } else {
      index = this.durableItems.length;
      this.durableItems.push(next);
    }
    if (this.indexById.get(existing.id) === index && existing.id !== next.id) {
      this.indexById.delete(existing.id);
    }
    this.indexById.set(next.id, index);
    if (this.itemsById.get(existing.id) === existing) {
      this.itemsById.delete(existing.id);
    }
    this.itemsById.set(next.id, next);
    this.snapshot = null;
  }
}

export function buildDurableTranscript(events: readonly TranscriptRow[]): TranscriptItem[] {
  const builder = new TranscriptBuilder();
  for (const event of events) builder.applyDurable(event);
  return builder.durable();
}
