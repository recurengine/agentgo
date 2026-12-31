import {
  NativeImportError,
  NativeImportLineBuilder,
  type NativeImportLineBuilder as Builder,
} from '@agentgo/provider';
import { AcpStdioPeer } from '../acp/jsonrpc.js';
import type { AcpInitializeResult } from '../acp/protocol.js';
import { isRecord, jsonString, textFromContent, truncate, timestamp } from './helpers.js';

export interface AcpCommandOptions {
  command: string;
  args: string[];
  /** Session workspace passed to ACP methods. */
  cwd: string;
  /** Process working directory; defaults to `cwd` when omitted. */
  spawnCwd?: string;
  env: NodeJS.ProcessEnv;
  timeout?: number;
}

export interface AcpSessionEntry {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt: number;
}

export interface AcpLoadedSession {
  updates: Record<string, unknown>[];
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_LIST_PAGES = 20;

function peerFor(
  options: AcpCommandOptions,
  onNotification: (method: string, params: unknown) => void,
): AcpStdioPeer {
  return new AcpStdioPeer({
    command: options.command,
    args: options.args,
    cwd: options.spawnCwd ?? options.cwd,
    env: options.env,
    onNotification,
    onServerRequest: async () => ({
      outcome: { outcome: 'cancelled' },
    }),
  });
}

async function withPeer<T>(
  options: AcpCommandOptions,
  run: (
    peer: AcpStdioPeer,
    timeout: number,
    notifications: Record<string, unknown>[],
  ) => Promise<T>,
): Promise<T> {
  const notifications: Record<string, unknown>[] = [];
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
  const peer = peerFor(options, (method, params) => {
    if (method !== 'session/update') return;
    const value = isRecord(params) ? params.update : undefined;
    if (isRecord(value)) notifications.push(value);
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
    void initialized;
    return await run(peer, timeout, notifications);
  } catch (error) {
    if (error instanceof NativeImportError) throw error;
    throw new NativeImportError(
      'unreadable',
      `ACP request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await peer.close().catch(() => undefined);
  }
}

/** List sessions through ACP `session/list`, following nextCursor pages. */
export async function listAcpSessions(
  options: AcpCommandOptions,
): Promise<AcpSessionEntry[]> {
  return withPeer(options, async (peer, timeout) => {
    const entries: AcpSessionEntry[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const result = (await peer.request(
        'session/list',
        cursor === undefined ? {} : { cursor },
        timeout,
      )) as unknown;
      if (!isRecord(result) || !Array.isArray(result.sessions)) break;
      for (const session of result.sessions) {
        if (!isRecord(session) || typeof session.sessionId !== 'string') continue;
        if (typeof session.cwd !== 'string' || session.cwd === '') continue;
        entries.push({
          sessionId: session.sessionId,
          cwd: session.cwd,
          title: typeof session.title === 'string' ? session.title : '',
          updatedAt: timestamp(session.updatedAt) ?? 0,
        });
      }
      if (typeof result.nextCursor !== 'string' || result.nextCursor === '') break;
      cursor = result.nextCursor;
    }
    return entries;
  });
}

/** Load one session and collect the `session/update` replay notifications. */
export async function loadAcpSession(
  options: AcpCommandOptions & { sessionId: string },
): Promise<AcpLoadedSession> {
  return withPeer(options, async (peer, timeout, notifications) => {
    await peer.request(
      'session/load',
      { sessionId: options.sessionId, cwd: options.cwd, mcpServers: [] },
      timeout,
    );
    // Replay updates are sent before the result in ACP; give a late
    // implementation a short grace period without blocking the import.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { updates: [...notifications] };
  });
}

interface PendingText {
  kind: 'user' | 'assistant' | 'thinking';
  messageId: string;
}

/**
 * Convert ACP replay updates into Claude-compatible lines. Chunk updates are
 * buffered per messageId so one ACP message becomes one durable line.
 */
export function buildAcpUpdateLines(
  updates: readonly Record<string, unknown>[],
  input: {
    nativeSessionId: string;
    provider: string;
    start: number;
    subpath?: string;
  },
): Builder {
  const builder = new NativeImportLineBuilder({
    nativeSessionId: input.nativeSessionId,
    provider: input.provider,
    start: input.start,
    ...(input.subpath === undefined ? {} : { subpath: input.subpath }),
  });
  let pendingText = '';
  let pending: PendingText | null = null;
  let counter = 0;

  const flush = (): void => {
    if (pending === null || pendingText === '') {
      pendingText = '';
      pending = null;
      return;
    }
    const meta = { id: pending.messageId };
    if (pending.kind === 'user') builder.userText(pendingText, meta);
    else if (pending.kind === 'assistant') builder.assistantText(pendingText, meta);
    else builder.thinking(pendingText, meta);
    pendingText = '';
    pending = null;
  };

  const appendChunk = (
    kind: PendingText['kind'],
    messageId: string | undefined,
    text: string,
  ): void => {
    if (text === '') return;
    const id = messageId ?? pending?.messageId ?? `acp-${input.nativeSessionId}-${counter}`;
    if (pending !== null && pending.messageId !== id) flush();
    if (pending === null) {
      counter += 1;
      pending = { kind, messageId: id };
    }
    pendingText += text;
  };

  for (const update of updates) {
    const kind = update.sessionUpdate;
    const messageId =
      typeof update.messageId === 'string' ? update.messageId : undefined;
    if (kind === 'user_message_chunk') {
      appendChunk('user', messageId, textFromContent(update.content));
      continue;
    }
    if (kind === 'agent_message_chunk') {
      appendChunk('assistant', messageId, textFromContent(update.content));
      continue;
    }
    if (kind === 'agent_thought_chunk') {
      appendChunk('thinking', messageId, textFromContent(update.content));
      continue;
    }
    if (kind === 'tool_call') {
      flush();
      counter += 1;
      const id =
        typeof update.toolCallId === 'string'
          ? update.toolCallId
          : `acp-tool-${input.nativeSessionId}-${counter}`;
      builder.toolUse(
        {
          id,
          name:
            typeof update.title === 'string' && update.title !== ''
              ? update.title
              : typeof update.kind === 'string'
                ? update.kind
                : 'tool',
          input: update.rawInput ?? {},
        },
        { id },
      );
      continue;
    }
    if (kind === 'tool_call_update') {
      if (typeof update.toolCallId !== 'string') continue;
      const status = update.status;
      if (status !== 'completed' && status !== 'failed') continue;
      if (update.rawOutput === undefined) continue;
      flush();
      const output =
        typeof update.rawOutput === 'string'
          ? update.rawOutput
          : jsonString(update.rawOutput);
      builder.toolResult(
        {
          toolUseId: update.toolCallId,
          content: truncate(output),
          ...(status === 'failed' ? { isError: true } : {}),
        },
        { id: update.toolCallId },
      );
    }
  }
  flush();
  return builder;
}
