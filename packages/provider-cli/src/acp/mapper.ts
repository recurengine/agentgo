import { record, stringValue } from '@agentgo/core/json';
import {
  normalizeAgentCommands,
  type AgentCommand,
} from '@agentgo/core/agent-command';
import type { ToolCallKind, TranscriptItem } from '@agentgo/core/transcript';
import type { TokenUsage } from '@agentgo/core/usage-stats';
import type { AgentEvent } from '@agentgo/provider';
import type {
  AcpAvailableCommand,
  AcpPermissionOption,
  AcpPermissionRequest,
  AcpSessionUpdateNotification,
} from './protocol.js';

function toolKind(kind: unknown): ToolCallKind {
  switch (kind) {
    case 'execute':
      return 'command';
    case 'edit':
      return 'fileChange';
    case 'fetch':
      return 'webSearch';
    case 'mcp':
      return 'mcp';
    case 'dynamic':
      return 'dynamic';
    default:
      return 'other';
  }
}

function numberField(raw: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

/**
 * Best-effort ACP token usage. ACP implementations disagree on camelCase vs
 * snake_case and expose context occupancy (`used`/`size`) without token counts;
 * only explicit token fields produce a usage event.
 */
export function mapAcpUsage(value: unknown): TokenUsage | null {
  const raw = record(value);
  const input = numberField(raw, 'inputTokens', 'input_tokens');
  const cached = numberField(raw, 'cachedReadTokens', 'cached_read_tokens');
  const output = numberField(raw, 'outputTokens', 'output_tokens');
  if (input === undefined && cached === undefined && output === undefined) return null;
  return {
    inputTokens: Math.max(0, input ?? 0, cached ?? 0),
    ...(cached === undefined ? {} : { cachedInputTokens: Math.max(0, cached) }),
    ...(output === undefined ? {} : { outputTokens: Math.max(0, output) }),
    requestCount: 1,
  };
}

function toolItem(
  update: Record<string, unknown>,
  status: 'inProgress' | 'completed' | 'failed' | 'canceled',
): TranscriptItem {
  const raw = record(update);
  const input = raw.rawInput;
  const output = raw.rawOutput ?? raw.content;
  return {
    type: 'toolCall',
    id:
      stringValue(raw.toolCallId) ??
      stringValue(raw.tool_call_id) ??
      `acp-tool-${Date.now()}`,
    name: stringValue(raw.title) ?? stringValue(raw.name) ?? 'tool',
    kind: toolKind(raw.kind),
    status,
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { result: output }),
    ...(raw.status === 'failed' ? { isError: true } : {}),
  };
}

export function mapAcpUpdate(
  notification: AcpSessionUpdateNotification,
  provider: string,
): AgentEvent[] {
  const update = notification.update;
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const content = record(update.content);
      if (content.type === 'text' && typeof content.text === 'string') {
        return [
          {
            type: 'delta',
            text: content.text,
            provider,
            ...(typeof update.messageId === 'string' ? { itemId: update.messageId } : {}),
          },
        ];
      }
      return [];
    }
    // `agent_thought_chunk` is accumulated per segment by `mapAcpThoughtChunk`;
    // see `AcpAgentAdapter.handleNotification`.
    case 'agent_thought_chunk':
      return [];
    case 'tool_call':
      return [{ type: 'item_started', item: toolItem(update, 'inProgress') }];
    case 'tool_call_update': {
      const status =
        update.status === 'completed'
          ? 'completed'
          : update.status === 'failed'
            ? 'failed'
            : 'inProgress';
      return [{ type: 'item_completed', item: toolItem(update, status) }];
    }
    case 'usage_update': {
      const usage = mapAcpUsage(update);
      return usage === null ? [] : [{ type: 'usage', ...usage }];
    }
    default:
      return [];
  }
}

/** One contiguous stream of ACP `agent_thought_chunk` updates. */
export interface AcpThoughtSegment {
  id: string;
  text: string;
  messageId?: string;
}

export interface MappedThoughtChunk {
  segment: AcpThoughtSegment;
  event: Extract<AgentEvent, { type: 'item_completed' }>;
}

/**
 * Accumulate an ACP `agent_thought_chunk` into the current reasoning segment.
 *
 * ACP thought chunks are deltas and agents such as Kimi omit `messageId`.
 * Downstream transcript items are merged by id with replace semantics, so each
 * chunk must update one stable item instead of becoming its own item.
 * `messageId` is only a segment hint: two different ids split a segment, while
 * a missing id never does.
 */
export function mapAcpThoughtChunk(
  update: Record<string, unknown>,
  provider: string,
  previous: AcpThoughtSegment | null,
  allocateId: () => string,
): MappedThoughtChunk | null {
  const content = record(update.content);
  if (content.type !== 'text' || typeof content.text !== 'string') return null;
  const chunk = content.text;
  if (chunk.length === 0) return null;
  const incomingMessageId =
    typeof update.messageId === 'string' && update.messageId.length > 0
      ? update.messageId
      : undefined;
  const splits =
    previous !== null &&
    previous.messageId !== undefined &&
    incomingMessageId !== undefined &&
    previous.messageId !== incomingMessageId;
  let segment: AcpThoughtSegment;
  if (previous === null || splits) {
    segment = {
      id: allocateId(),
      text: chunk,
      ...(incomingMessageId === undefined ? {} : { messageId: incomingMessageId }),
    };
  } else {
    const messageId = previous.messageId ?? incomingMessageId;
    segment = {
      id: previous.id,
      text: previous.text + chunk,
      ...(messageId === undefined ? {} : { messageId }),
    };
  }
  return {
    segment,
    event: {
      type: 'item_completed',
      item: {
        type: 'reasoning',
        id: segment.id,
        status: 'completed',
        provider,
        summary: [],
        content: [segment.text],
      },
    },
  };
}

/**
 * Parse an ACP `available_commands_update` payload.
 *
 * Returns `null` when the update does not carry command information (either
 * not the right `sessionUpdate` or no usable array), and `[]` when the agent
 * explicitly advertised an empty list.
 */
export function parseAcpAvailableCommands(
  update: Record<string, unknown>,
): AgentCommand[] | null {
  if (update.sessionUpdate !== 'available_commands_update') return null;
  const raw = Array.isArray(update.availableCommands)
    ? update.availableCommands
    : Array.isArray(update.commands)
      ? update.commands
      : null;
  if (raw === null) return null;
  const commands: AgentCommand[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as AcpAvailableCommand & Record<string, unknown>;
    if (typeof record.name !== 'string') continue;
    const input =
      typeof record.input === 'object' && record.input !== null
        ? (record.input as { hint?: unknown })
        : undefined;
    const hint =
      typeof input?.hint === 'string'
        ? input.hint
        : typeof record.argumentHint === 'string'
          ? record.argumentHint
          : typeof record.inputHint === 'string'
            ? record.inputHint
            : undefined;
    const aliases = Array.isArray(record.aliases)
      ? record.aliases.filter((alias): alias is string => typeof alias === 'string')
      : undefined;
    commands.push({
      name: record.name,
      description: typeof record.description === 'string' ? record.description : '',
      ...(hint === undefined ? {} : { argumentHint: hint }),
      ...(aliases === undefined ? {} : { aliases }),
      source: 'acp',
    });
  }
  return normalizeAgentCommands(commands);
}

export interface MappedPermission {
  event: Extract<AgentEvent, { type: 'permission_request' }>;
  options: AcpPermissionOption[];
}export function mapPermissionRequest(params: AcpPermissionRequest): MappedPermission {
  const toolCall = record(params.toolCall);
  const options = params.options ?? [];
  return {
    event: {
      type: 'permission_request',
      requestId: '',
      kind: stringValue(toolCall.kind) ?? 'tool',
      detail: stringValue(toolCall.title) ?? stringValue(toolCall.toolCallId) ?? 'permission',
    },
    options,
  };
}
