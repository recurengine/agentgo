import {
  isSyntheticNoResponseLine,
  toolKind,
  type TranscriptItem,
} from '@agentgo/core/transcript';
import type { TokenUsage } from '@agentgo/core/usage-stats';
import type { AgentEvent } from '@agentgo/provider';

export interface ClaudeUsageIteration {
  type?: string;
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
}

export interface ClaudeUsage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
  iterations?: ClaudeUsageIteration[];
}

export interface ClaudeContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  signature?: string;
  data?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
  [key: string]: unknown;
}

export interface ClaudeAssistantMessage {
  type: 'assistant';
  session_id?: string;
  /** Transcript line uuid; used to align live item ids with durable lines. */
  uuid?: string;
  error?: string;
  /** CLI marks locally synthesized rows (e.g. API errors). */
  isApiErrorMessage?: boolean;
  parent_tool_use_id?: string | null;
  message: {
    id?: string;
    content?: ClaudeContentBlock[];
    usage?: ClaudeUsage;
    model?: string;
  };
}

export interface ClaudeUserMessage {
  type: 'user';
  session_id?: string;
  parent_tool_use_id?: string | null;
  tool_use_result?: unknown;
  message: { role?: string; content?: ClaudeContentBlock[] | string };
}

export interface ClaudeResultMessage {
  type: 'result';
  subtype: string;
  is_error?: boolean;
  result?: string;
  usage?: ClaudeUsage;
  num_turns?: number;
  errors?: string[];
  /**
   * User messages still waiting in the CLI command queue when this result was
   * produced. Greater than zero means more user turns (and results) follow
   * without further input; the agentgo turn must stay open until they drain.
   */
  queued_turn_count?: number;
  /** Client uuid of the user message this internal turn answers. */
  user_message_uuid?: string;
  /** Client uuids of every user message this internal turn consumed. */
  user_message_uuids?: string[];
}

export interface ClaudeSystemMessage {
  type: 'system';
  subtype: string;
  session_id?: string;
  /** Live thinking-token estimate frames emitted by the CLI for the spinner. */
  estimated_tokens?: number;
  estimated_tokens_delta?: number;
  /** system/init and system/status report the CLI's effective permission mode. */
  permissionMode?: string;
  /** system/init: slash command names advertised by the CLI. */
  slash_commands?: unknown;
  /** system/init: commands whose UX is bound to the local terminal. */
  terminal_slash_commands?: unknown;
  /** system/commands_changed: full replacement command list. */
  commands?: unknown;
  /** system/local_command_output: local slash-command output. */
  content?: unknown;
}

export interface ClaudeSlashCommand {
  name: string;
  description?: string;
  argumentHint?: string;
  aliases?: string[];
  builtin?: boolean;
}

export interface ClaudeStreamEvent {
  type: 'stream_event';
  session_id?: string;
  event?: {
    type?: string;
    delta?: { type?: string; text?: string };
  };
}

export interface ClaudePromptSuggestionMessage {
  type: 'prompt_suggestion';
  suggestion?: string;
  uuid?: string;
  session_id?: string;
}

export type ClaudeMessage =
  | ClaudeAssistantMessage
  | ClaudeUserMessage
  | ClaudeResultMessage
  | ClaudeSystemMessage
  | ClaudeStreamEvent
  | ClaudePromptSuggestionMessage
  | { type: string };

export interface MappedClaudeMessage {
  events: AgentEvent[];
  sessionId?: string;
  terminal: boolean;
  /** system/init command names. */
  commandNames?: string[];
  /** system/init terminal-bound command names. */
  terminalCommandNames?: string[];
  /** system/commands_changed full command list. */
  commands?: ClaudeSlashCommand[];
  /** Predicted next user prompt emitted after a turn's result. */
  promptSuggestion?: string;
}

let blockCounter = 0;

function nextBlockId(prefix: string): string {
  blockCounter += 1;
  return `${prefix}-${blockCounter}`;
}

function parentOf(message: ClaudeAssistantMessage | ClaudeUserMessage): string | null | undefined {
  return message.parent_tool_use_id;
}

function reasoningItem(
  block: ClaudeContentBlock,
  parentToolUseId: string | null | undefined,
  id: string,
): TranscriptItem {
  const redacted = block.type === 'redacted_thinking';
  return {
    type: 'reasoning',
    id,
    provider: 'anthropic',
    status: 'completed',
    summary: [],
    content: [],
    ...(typeof block.thinking === 'string' ? { text: block.thinking } : {}),
    ...(typeof block.signature === 'string' ? { signature: block.signature } : {}),
    ...(redacted && typeof block.data === 'string' ? { redacted: true, encrypted: block.data } : {}),
    ...(parentToolUseId === undefined ? {} : { parentToolUseId }),
    raw: block,
  };
}

function toolCallItem(
  block: ClaudeContentBlock,
  parentToolUseId: string | null | undefined,
  status: 'inProgress' | 'completed' | 'failed',
  result?: unknown,
  isError?: boolean,
): TranscriptItem {
  return {
    type: 'toolCall',
    id: typeof block.id === 'string' ? block.id : nextBlockId('tool'),
    name: typeof block.name === 'string' ? block.name : 'tool',
    kind: toolKind(block.name, block.type),
    provider: 'anthropic',
    status,
    input: block.input,
    ...(result === undefined ? {} : { result }),
    ...(isError === true ? { isError: true } : {}),
    ...(parentToolUseId === undefined ? {} : { parentToolUseId }),
    raw: block,
  };
}

function toolResultItem(
  toolUseId: string,
  content: unknown,
  structured: unknown,
  isError: boolean,
  parentToolUseId: string | null | undefined,
): TranscriptItem {
  return {
    type: 'toolCall',
    id: toolUseId,
    name: 'tool',
    kind: 'other',
    provider: 'anthropic',
    status: isError ? 'failed' : 'completed',
    result: { content, ...(structured === undefined ? {} : { structured }) },
    ...(isError ? { isError: true } : {}),
    ...(parentToolUseId === undefined ? {} : { parentToolUseId }),
  };
}

function rawItem(
  block: ClaudeContentBlock,
  parentToolUseId: string | null | undefined,
  id: string,
): TranscriptItem {
  return {
    type: 'raw',
    id,
    provider: 'anthropic',
    status: 'completed',
    itemType: block.type,
    item: block,
    ...(parentToolUseId === undefined ? {} : { parentToolUseId }),
  };
}

function claudeContextUsage(raw: ClaudeUsage | undefined): number | undefined {
  if (raw === undefined) return undefined;
  let usage: ClaudeUsage = raw;
  const inputTotal = (value: ClaudeUsage): number =>
    (value.input_tokens ?? 0) +
    (value.cache_creation_input_tokens ?? 0) +
    (value.cache_read_input_tokens ?? 0);
  if (inputTotal(raw) > 0 && Array.isArray(raw.iterations)) {
    const last = [...raw.iterations]
      .reverse()
      .find((entry) => entry.type !== 'advisor_message' && entry.type !== 'compaction');
    if (
      last !== undefined &&
      typeof last.input_tokens === 'number' &&
      typeof last.cache_creation_input_tokens === 'number' &&
      typeof last.cache_read_input_tokens === 'number' &&
      typeof last.output_tokens === 'number' &&
      inputTotal(last) > 0
    ) {
      usage = last;
    }
  }
  const used = inputTotal(usage) + (usage.output_tokens ?? 0);
  return used > 0 ? used : undefined;
}

function claudeUsage(
  raw: ClaudeUsage | undefined,
  requestCount?: number,
): TokenUsage | undefined {
  if (raw === undefined) {
    return requestCount === undefined ? undefined : { requestCount };
  }
  const hasInput =
    raw.input_tokens !== undefined ||
    raw.cache_read_input_tokens !== undefined ||
    raw.cache_creation_input_tokens !== undefined;
  const hasOutput = raw.output_tokens !== undefined;
  if (!hasInput && !hasOutput && requestCount === undefined) return undefined;
  return {
    ...(hasInput
      ? {
          inputTokens:
            (raw.input_tokens ?? 0) +
            (raw.cache_read_input_tokens ?? 0) +
            (raw.cache_creation_input_tokens ?? 0),
        }
      : {}),
    ...(raw.cache_read_input_tokens === undefined
      ? {}
      : { cachedInputTokens: raw.cache_read_input_tokens }),
    ...(hasOutput ? { outputTokens: raw.output_tokens } : {}),
    ...(requestCount === undefined ? {} : { requestCount }),
  };
}

function mapAssistant(assistant: ClaudeAssistantMessage): AgentEvent[] {
  const events: AgentEvent[] = [];
  const parentToolUseId = parentOf(assistant);
  const lineUuid = assistant.uuid;
  const idAt = (kind: string, index: number, blockId?: unknown): string | undefined => {
    if (typeof blockId === 'string') return blockId;
    if (lineUuid === undefined) return undefined;
    return `${lineUuid}:${kind}:${index}`;
  };
  const blocks = assistant.message.content ?? [];
  blocks.forEach((block, index) => {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      const itemId = idAt('text', index);
      events.push({
        type: 'delta',
        text: block.text,
        provider: 'anthropic',
        ...(itemId === undefined ? {} : { itemId }),
        ...(parentToolUseId === undefined ? {} : { parentToolUseId }),
      });
      return;
    }
    if (block.type === 'thinking' || block.type === 'redacted_thinking') {
      events.push({
        type: 'item_completed',
        item: reasoningItem(
          block,
          parentToolUseId,
          idAt('thinking', index, block.id) ?? nextBlockId('reasoning'),
        ),
      });
      return;
    }
    if (
      block.type === 'tool_use' ||
      block.type === 'server_tool_use' ||
      block.type === 'mcp_tool_use'
    ) {
      events.push({
        type: 'item_started',
        item: toolCallItem(block, parentToolUseId, 'inProgress'),
      });
      return;
    }
    if (block.type === 'tool_result' || block.type.endsWith('_tool_result') || typeof block.tool_use_id === 'string') {
      const toolUseId =
        typeof block.tool_use_id === 'string'
          ? block.tool_use_id
          : typeof block.id === 'string'
            ? block.id
            : nextBlockId('result');
      events.push({
        type: 'item_completed',
        item: toolResultItem(
          toolUseId,
          block.content ?? block,
          undefined,
          block.is_error === true,
          parentToolUseId,
        ),
      });
      return;
    }
    events.push({
      type: 'item_completed',
      item: rawItem(
        block,
        parentToolUseId,
        idAt('raw', index, block.id) ?? nextBlockId('raw'),
      ),
    });
  });
  const progressUsage = claudeUsage(assistant.message.usage);
  if (progressUsage !== undefined) {
    events.push({ type: 'usage_progress', ...progressUsage });
  }
  const contextTokens = claudeContextUsage(assistant.message.usage);
  if (contextTokens !== undefined) {
    events.push({ type: 'context_usage', usedTokens: contextTokens });
  }
  return events;
}

function mapUser(user: ClaudeUserMessage): AgentEvent[] {
  const content = user.message.content;
  if (!Array.isArray(content)) return [];
  const events: AgentEvent[] = [];
  const parentToolUseId = parentOf(user);
  for (const block of content) {
    if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
    events.push({
      type: 'item_completed',
      item: toolResultItem(
        block.tool_use_id,
        block.content,
        user.tool_use_result,
        block.is_error === true,
        parentToolUseId,
      ),
    });
  }
  return events;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function slashCommandList(value: unknown): ClaudeSlashCommand[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const commands: ClaudeSlashCommand[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.name !== 'string' || record.name.length === 0) continue;
    const aliases = stringArray(record.aliases);
    commands.push({
      name: record.name,
      ...(typeof record.description === 'string' ? { description: record.description } : {}),
      ...(typeof record.argumentHint === 'string' ? { argumentHint: record.argumentHint } : {}),
      ...(aliases === undefined ? {} : { aliases }),
      ...(record.builtin === true ? { builtin: true } : {}),
    });
  }
  return commands;
}

export function mapClaudeMessage(message: ClaudeMessage): MappedClaudeMessage {
  if (message.type === 'system') {
    const system = message as ClaudeSystemMessage;
    const events: AgentEvent[] =
      system.subtype === 'local_command_output' &&
      typeof system.content === 'string' &&
      system.content.length > 0
        ? [{ type: 'delta', text: system.content, provider: 'anthropic' }]
        : [];
    if (
      system.subtype === 'thinking_tokens' &&
      typeof system.estimated_tokens_delta === 'number' &&
      Number.isFinite(system.estimated_tokens_delta) &&
      system.estimated_tokens_delta > 0
    ) {
      events.push({ type: 'usage_progress', outputTokens: system.estimated_tokens_delta });
    }
    if (
      typeof system.permissionMode === 'string' &&
      system.permissionMode.length > 0 &&
      (system.subtype === 'init' || system.subtype === 'status')
    ) {
      events.push({
        type: 'mode_observed',
        mode: system.permissionMode,
        source: system.subtype === 'init' ? 'system_init' : 'system_status',
      });
    }
    const commandNames = stringArray(system.slash_commands);
    const terminalCommandNames = stringArray(system.terminal_slash_commands);
    const commands = slashCommandList(system.commands);
    return {
      events,
      ...(system.session_id === undefined ? {} : { sessionId: system.session_id }),
      terminal: false,
      ...(commandNames === undefined ? {} : { commandNames }),
      ...(terminalCommandNames === undefined ? {} : { terminalCommandNames }),
      ...(commands === undefined ? {} : { commands }),
    };
  }
  if (message.type === 'assistant') {
    const assistant = message as ClaudeAssistantMessage;
    if (isSyntheticNoResponseLine(assistant)) {
      return {
        events: [],
        ...(assistant.session_id === undefined ? {} : { sessionId: assistant.session_id }),
        terminal: false,
      };
    }
    const events = mapAssistant(assistant);
    if (assistant.error !== undefined) {
      events.push({
        type: 'error',
        message: assistant.error,
        code: assistant.error,
      });
      return {
        events,
        ...(assistant.session_id === undefined ? {} : { sessionId: assistant.session_id }),
        terminal: true,
      };
    }
    return {
      events,
      ...(assistant.session_id === undefined ? {} : { sessionId: assistant.session_id }),
      terminal: false,
    };
  }
  if (message.type === 'user') {
    const user = message as ClaudeUserMessage;
    return {
      events: mapUser(user),
      ...(user.session_id === undefined ? {} : { sessionId: user.session_id }),
      terminal: false,
    };
  }
  if (message.type === 'stream_event') {
    const stream = message as ClaudeStreamEvent;
    const delta = stream.event?.delta;
    const events: AgentEvent[] =
      delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0
        ? [{ type: 'delta', text: delta.text, provider: 'anthropic' }]
        : [];
    return {
      events,
      ...(stream.session_id === undefined ? {} : { sessionId: stream.session_id }),
      terminal: false,
    };
  }
  if (message.type === 'prompt_suggestion') {
    const suggestion = (message as { suggestion?: unknown }).suggestion;
    return {
      events: [],
      terminal: false,
      ...(typeof suggestion === 'string' ? { promptSuggestion: suggestion } : {}),
    };
  }
  if (message.type === 'result') {
    const result = message as ClaudeResultMessage;
    const usage =
      result.usage === undefined && result.num_turns === undefined
        ? undefined
        : claudeUsage(result.usage, result.num_turns ?? 1);
    const events: AgentEvent[] = [];
    if (usage !== undefined) events.push({ type: 'usage', ...usage });
    if (result.is_error === true || result.subtype.startsWith('error_')) {
      events.push({
        type: 'error',
        message: result.errors?.join('; ') ?? result.subtype,
        code: mapClaudeError(result.subtype),
      });
    } else {
      events.push({ type: 'completed', text: result.result ?? '' });
    }
    return { events, terminal: true };
  }
  return { events: [], terminal: false };
}

export function mapClaudeError(subtype: string | undefined): string {
  switch (subtype) {
    case 'error_during_execution':
      return 'error_during_execution';
    case 'error_max_turns':
      return 'error_max_turns';
    case 'error_max_budget_usd':
      return 'error_max_budget_usd';
    case 'error_max_structured_output_retries':
      return 'error_max_structured_output_retries';
    default:
      return 'upstream_error';
  }
}
