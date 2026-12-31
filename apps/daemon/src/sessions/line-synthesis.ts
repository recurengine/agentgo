import { createHash } from 'node:crypto';
import { isObject } from '@agentgo/core/json';
import type { EventEnvelope } from '@agentgo/core/events';
import type { CommandIntent } from '@agentgo/core/agent-command';
import type { AgentEvent } from '@agentgo/provider';
import type { ReasoningItem, TranscriptItem } from '@agentgo/core/transcript';
import type { EventRepository } from '../store/index.js';
import { renderAcceptedUserContent } from './accepted-user-line.js';

export interface SynthesizeTurnInput {
  turnId: string;
  agentId: string;
  provider: string;
  /** Original user input, without any daemon-injected handoff wrapper. */
  input: string;
  /** Parsed slash-command intent, when the input is a command. */
  command?: CommandIntent;
  /**
   * Emit the synthetic user line for this turn. Continuation turns (restart
   * switches, plan-approval implementation turns) reuse the previous user row
   * and must only synthesize the provider output.
   */
  emitUserLine?: boolean;
}

export interface AgentEventHint {
  itemId?: string;
}

interface ChainState {
  parentUuid: string | null;
  pendingText: string;
  pendingItemId?: string | undefined;
  pendingReasoning?: { id: string; draft: LineDraft } | undefined;
  turnText: string;
}

interface LineDraft {
  type: 'user' | 'assistant' | 'system';
  message?: { role: 'user' | 'assistant' | 'system'; content: unknown[] | string };
  subtype?: string;
  content?: string;
  agentgoItemId?: string;
  isSidechain?: boolean;
  agentgoParentToolUseId?: string | null;
  agentgoLocalCommandRaw?: boolean;
  agentgoLocalCommandError?: boolean;
  agentgoLocalCommandCode?: string;
  /** Compaction summary carried by a successful /compact command. */
  summary?: string;
  toolUseResult?: unknown;
}

export interface DaemonLineSynthesizerOptions {
  sessionId: string;
  events: EventRepository;
  publishDurable: (event: EventEnvelope) => void;
  now: () => number;
}

function subpathFor(parentToolUseId: string | null | undefined): string {
  return parentToolUseId === null || parentToolUseId === undefined
    ? ''
    : `subagents/agent-${parentToolUseId}`;
}

/**
 * Synthesizes Claude-Code-shaped transcript lines from the normalized
 * `AgentEvent` stream for adapters that do not provide a native session store.
 */
export class DaemonLineSynthesizer {
  private turn: SynthesizeTurnInput | null = null;
  private counter = 0;
  private readonly chains = new Map<string, ChainState>();
  private readonly toolUseLines = new Map<string, string>();
  private readonly emittedItemText = new Set<string>();

  constructor(private readonly options: DaemonLineSynthesizerOptions) {}

  beginTurn(input: SynthesizeTurnInput): void {
    this.turn = input;
    this.toolUseLines.clear();
    this.emittedItemText.clear();
    const chain = this.chain('');
    chain.pendingText = '';
    chain.pendingItemId = undefined;
    chain.pendingReasoning = undefined;
    chain.turnText = '';
    if (input.emitUserLine === false) return;
    this.emit('', {
      type: 'user',
      message: { role: 'user', content: renderAcceptedUserContent(input.input, input.command) },
    });
  }

  agentEvent(event: AgentEvent, hint: AgentEventHint = {}): void {
    if (this.turn === null) return;
    switch (event.type) {
      case 'delta': {
        const subpath = subpathFor(event.parentToolUseId);
        // Text and reasoning snapshots must keep arrival order: flush the
        // pending thinking line before the first text delta after it.
        this.flushReasoning(subpath);
        const chain = this.chain(subpath);
        chain.pendingText += event.text;
        const itemId = hint.itemId ?? event.itemId;
        if (itemId !== undefined) chain.pendingItemId = itemId;
        return;
      }
      case 'item_started':
        this.applyItem(event.item);
        return;
      case 'item_completed':
        this.applyItem(event.item);
        return;
      case 'tool_use':
        this.emitToolUse('', { id: event.id, name: event.name, input: event.input });
        return;
      case 'local_command': {
        if (this.turn.command === undefined) return;
        const output = event.output.trim();
        if (output.length > 0) {
          this.flushAll();
          this.emit('', {
            type: 'system',
            subtype: 'local_command',
            content: output,
            agentgoLocalCommandRaw: true,
            ...(event.isError === true ? { agentgoLocalCommandError: true } : {}),
            ...(event.code === undefined ? {} : { agentgoLocalCommandCode: event.code }),
          });
        }
        return;
      }
      case 'context_compaction': {
        const summary = event.summary?.trim() ?? '';
        this.flushAll();
        this.emit('', {
          type: 'system',
          subtype: 'context_compaction',
          ...(summary.length === 0 ? {} : { summary }),
        });
        return;
      }
      case 'completed':
        this.finishTurnText(event.text);
        return;
      case 'error':
        this.flushAll();
        return;
      default:
        return;
    }
  }

  /** Emit buffered text/reasoning before an external durable row is appended. */
  flushPending(): void {
    this.flushAll();
  }

  endTurn(turnId?: string): void {
    // A superseded turn can finish after its continuation turn began; never
    // clear the newer turn's synthesis state from the old turn's finally.
    if (turnId !== undefined && this.turn !== null && this.turn.turnId !== turnId) return;
    this.flushAll();
    this.turn = null;
  }

  private applyItem(item: TranscriptItem): void {
    const parentToolUseId =
      'parentToolUseId' in item && typeof item.parentToolUseId === 'string'
        ? item.parentToolUseId
        : undefined;
    const subpath = subpathFor(parentToolUseId);
    // Any non-reasoning item ends the current thought segment, even when the
    // item itself produces no line (for example a result-less tool update).
    if (item.type !== 'reasoning') this.flushReasoning(subpath);
    switch (item.type) {
      case 'toolCall': {
        const itemParentToolUseId =
          item.parentToolUseId === null || item.parentToolUseId === undefined
            ? undefined
            : item.parentToolUseId;
        if (!this.toolUseLines.has(item.id) && item.input !== undefined && item.status !== 'completed') {
          this.emitToolUse(subpath, {
            id: item.id,
            name: item.name,
            input: item.input,
            ...(itemParentToolUseId === undefined
              ? {}
              : { parentToolUseId: itemParentToolUseId }),
          });
        }
        if (item.result !== undefined) {
          if (!this.toolUseLines.has(item.id)) {
            this.emitToolUse(subpath, {
              id: item.id,
              name: item.name,
              input: item.input,
              ...(itemParentToolUseId === undefined
                ? {}
                : { parentToolUseId: itemParentToolUseId }),
            });
          }
          this.flush(subpath);
          const parts = this.toolResultParts(item.result);
          this.emit(
            subpath,
            {
              type: 'user',
              message: {
                role: 'user',
                content: [
                  {
                    type: 'tool_result',
                    tool_use_id: item.id,
                    content: parts.content,
                    ...(item.isError === true ? { is_error: true } : {}),
                  },
                ],
              },
              ...(parts.structured === undefined ? {} : { toolUseResult: parts.structured }),
            },
            this.toolUseLines.get(item.id),
          );
        }
        return;
      }
      case 'reasoning': {
        this.flushText(subpath);
        this.bufferReasoning(subpath, item);
        return;
      }
      case 'agentMessage': {
        if (item.text.length === 0) return;
        const chain = this.chain(subpath);
        if (chain.pendingText.length > 0) {
          if (item.text.startsWith(chain.pendingText) && item.text.length > chain.pendingText.length) {
            chain.pendingText = item.text;
          }
          if (chain.pendingItemId === undefined) chain.pendingItemId = item.id;
          this.flush(subpath);
          this.emittedItemText.add(item.id);
          return;
        }
        if (this.emittedItemText.has(item.id)) return;
        this.emittedItemText.add(item.id);
        this.emit(subpath, {
          type: 'assistant',
          agentgoItemId: item.id,
          message: { role: 'assistant', content: [{ type: 'text', text: item.text }] },
        });
        this.chain(subpath).turnText += item.text;
        return;
      }
      case 'raw': {
        this.flush(subpath);
        this.emit(subpath, {
          type: 'assistant',
          agentgoItemId: item.id,
          message: {
            role: 'assistant',
            content: [
              { type: 'agentgo_raw', itemType: item.itemType ?? 'raw', item: item.item },
            ],
          },
        });
        return;
      }
      default:
        return;
    }
  }

  private emitToolUse(
    subpath: string,
    tool: {
      id: string;
      name: string;
      input: unknown;
      parentToolUseId?: string | null;
    },
  ): void {    this.flush(subpath);
    const uuid = this.emit(subpath, {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: tool.id, name: tool.name, input: tool.input }],
      },
    });
    if (uuid !== undefined) this.toolUseLines.set(tool.id, uuid);
  }

  private finishTurnText(text: string): void {
    this.flushAll();
    if (text.length === 0) return;
    const chain = this.chain('');
    if (chain.turnText.length === 0) {
      this.emit('', {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      });
      chain.turnText = text;
      return;
    }
    if (text.length > chain.turnText.length && text.startsWith(chain.turnText)) {
      const suffix = text.slice(chain.turnText.length);
      this.emit('', {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: suffix }] },
      });
      chain.turnText = text;
    }
  }

  private flush(subpath: string): void {
    this.flushReasoning(subpath);
    this.flushText(subpath);
  }

  /**
   * Buffer the latest reasoning snapshot per item id. ACP agents stream
   * thinking as chunks; emitting one line per chunk would multiply durable
   * rows, while replay merges by id anyway. A new id ends the segment.
   */
  private bufferReasoning(subpath: string, item: ReasoningItem): void {
    const chain = this.chain(subpath);
    if (chain.pendingReasoning !== undefined && chain.pendingReasoning.id !== item.id) {
      this.flushReasoning(subpath);
    }
    const block =
      item.redacted === true && item.encrypted !== undefined
        ? { type: 'redacted_thinking', data: item.encrypted }
        : {
            type: 'thinking',
            thinking: item.text ?? item.content.join('\n'),
            ...(item.signature === undefined ? {} : { signature: item.signature }),
            ...(item.encrypted === undefined ? {} : { data: item.encrypted }),
          };
    chain.pendingReasoning = {
      id: item.id,
      draft: {
        type: 'assistant',
        agentgoItemId: item.id,
        message: { role: 'assistant', content: [block] },
      },
    };
  }

  private flushReasoning(subpath: string): void {
    const chain = this.chain(subpath);
    const pending = chain.pendingReasoning;
    if (pending === undefined) return;
    // Clear before emitting so no nested flush can re-emit this segment.
    chain.pendingReasoning = undefined;
    this.emit(subpath, pending.draft);
  }

  private flushText(subpath: string): void {
    const chain = this.chain(subpath);
    if (chain.pendingText.length === 0) return;
    const text = chain.pendingText;
    const itemId = chain.pendingItemId;
    chain.pendingText = '';
    chain.pendingItemId = undefined;
    this.emit(subpath, {
      type: 'assistant',
      ...(itemId === undefined ? {} : { agentgoItemId: itemId }),
      message: { role: 'assistant', content: [{ type: 'text', text }] },
    });
    chain.turnText += text;
  }

  private flushAll(): void {
    for (const subpath of this.chains.keys()) this.flush(subpath);
  }

  private chain(subpath: string): ChainState {
    const existing = this.chains.get(subpath);
    if (existing !== undefined) return existing;
    const state: ChainState = {
      parentUuid: this.options.events.lastLineUuid(this.options.sessionId, subpath),
      pendingText: '',
      turnText: '',
    };
    this.chains.set(subpath, state);
    return state;
  }

  private emit(subpath: string, draft: LineDraft, parentOverride?: string): string | undefined {
    if (this.turn === null) return undefined;
    const chain = this.chain(subpath);
    this.counter += 1;
    const uuid = this.makeUuid(this.turn.turnId, draft.type, this.counter);
    const parentUuid = parentOverride ?? chain.parentUuid;
    const entry = {
      type: draft.type,
      uuid,
      parentUuid,
      isSidechain: subpath !== '' || draft.isSidechain === true,
      timestamp: new Date(this.options.now()).toISOString(),
      sessionId: this.options.sessionId,
      agentgoSynthetic: true,
      agentgoProvider: this.turn.provider,
      ...(draft.agentgoItemId === undefined ? {} : { agentgoItemId: draft.agentgoItemId }),
      ...(draft.message === undefined ? {} : { message: draft.message }),
      ...(draft.subtype === undefined ? {} : { subtype: draft.subtype }),
      ...(draft.content === undefined ? {} : { content: draft.content }),
      ...(draft.agentgoLocalCommandRaw === true ? { agentgoLocalCommandRaw: true } : {}),
      ...(draft.agentgoLocalCommandError === true ? { agentgoLocalCommandError: true } : {}),
      ...(draft.agentgoLocalCommandCode === undefined
        ? {}
        : { agentgoLocalCommandCode: draft.agentgoLocalCommandCode }),
      ...(draft.summary === undefined ? {} : { summary: draft.summary }),
      ...(draft.toolUseResult === undefined ? {} : { toolUseResult: draft.toolUseResult }),
      ...(subpath === ''
        ? {}
        : { agentgoParentToolUseId: subpath.slice('subagents/agent-'.length) }),
    };
    const [envelope] = this.options.events.appendLines([
      {
        sessionId: this.options.sessionId,
        turnId: this.turn.turnId,
        nativeSessionId: '',
        subpath,
        provider: this.turn.provider,
        entry,
        createdAt: this.options.now(),
      },
    ]);
    if (envelope !== undefined) this.options.publishDurable(envelope);
    chain.parentUuid = uuid;
    return uuid;
  }

  private makeUuid(turnId: string, kind: string, counter: number): string {
    const digest = createHash('sha256')
      .update(`${this.options.sessionId}:${turnId}:${kind}:${counter}`)
      .digest('hex');
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
  }

  private toolResultParts(result: unknown): { content: unknown; structured: unknown } {
    if (isObject(result) && 'content' in result) {
      return {
        content: result.content,
        structured: result.structured ?? result.structuredContent,
      };
    }
    return { content: result, structured: undefined };
  }
}
