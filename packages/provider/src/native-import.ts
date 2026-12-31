import { createHash } from 'node:crypto';
import type { TranscriptLine } from '@agentgo/core/transcript';
import type { NativeContextKind } from './native-context.js';
import type { NativeTranscriptFile, NativeTranscriptLine } from './native-transcript.js';

/** Upper bound for one imported session's raw or decompressed bytes. */
export const NATIVE_IMPORT_MAX_SOURCE_BYTES = 64 * 1024 * 1024;

/** Upper bound for one imported session's transcript lines. */
export const NATIVE_IMPORT_MAX_LINES = 50_000;

export type NativeImportErrorCode =
  | 'unknown_agent'
  | 'unknown_project'
  | 'unknown_session'
  | 'session_too_large'
  | 'unreadable';

/** A diagnosable failure raised by a native session source. */
export class NativeImportError extends Error {
  readonly code: NativeImportErrorCode;

  constructor(code: NativeImportErrorCode, message: string) {
    super(message);
    this.name = 'NativeImportError';
    this.code = code;
  }
}

/** One native CLI session as listed in a project. */
export interface NativeImportSessionSummary {
  id: string;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt: number;
}

/** One native CLI project (a workspace directory) and its sessions. */
export interface NativeImportProject {
  /** Stable, source-specific key; must not be a bare client-supplied path. */
  key: string;
  path: string;
  name: string;
  updatedAt: number;
  sessions: NativeImportSessionSummary[];
}

/** Everything the Daemon needs to materialize one imported session. */
export interface NativeImportPayload {
  kind: NativeContextKind;
  nativeSessionId: string;
  workspacePath: string;
  storageRoot: string;
  provider: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt: number;
  agentVersion?: string;
  /**
   * Claude: native JSONL files handed to the existing NativeTranscriptTailer
   * so mirrored lines keep the CLI's own uuid/parent chain.
   */
  files?: NativeTranscriptFile[];
  /** Other CLIs: Claude-compatible durable lines translated from native logs. */
  lines?: NativeTranscriptLine[];
}

/** One Agent CLI's local history source. */
export interface NativeSessionSource {
  agentId: string;
  /** Enumerate projects and their sessions. Must be tolerant of bad files. */
  scan(): Promise<NativeImportProject[]>;
  /**
   * Read one session that was previously returned by {@link scan}.
   * Returns null when the project/session is no longer present.
   */
  read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null>;
}

/** Metadata for one translated durable line. */
export interface NativeImportLineMeta {
  /** Source timestamp; defaults to the builder clock. */
  timestamp?: number;
  /** Stable source id used to derive a deterministic transcript uuid. */
  id?: string;
  /** Explicit transcript uuid, when the source already has one. */
  uuid?: string;
}

export interface NativeImportLineBuilderOptions {
  nativeSessionId: string;
  provider: string;
  /** Fallback timestamp for lines without their own timestamp. */
  start: number;
  subpath?: string;
}

/**
 * Builds Claude-compatible durable lines for CLIs whose own storage format is
 * not a Claude transcript. The Daemon persists these lines unchanged so the
 * desktop/mobile transcript renderer only ever sees one line dialect.
 */
export class NativeImportLineBuilder {
  private readonly out: NativeTranscriptLine[] = [];
  private parentUuid: string | null = null;
  private clock: number;
  private counter = 0;

  constructor(private readonly options: NativeImportLineBuilderOptions) {
    this.clock = options.start;
  }

  get lines(): readonly NativeTranscriptLine[] {
    return this.out;
  }

  userText(text: string, meta: NativeImportLineMeta = {}): this {
    return this.push('user', { message: { role: 'user', content: text } }, meta);
  }

  userBlocks(content: unknown, meta: NativeImportLineMeta = {}): this {
    return this.push('user', { message: { role: 'user', content } }, meta);
  }

  assistantText(text: string, meta: NativeImportLineMeta = {}): this {
    return this.assistantBlocks([{ type: 'text', text }], meta);
  }

  assistantBlocks(content: unknown[], meta: NativeImportLineMeta = {}): this {
    if (content.length === 0) return this;
    return this.push(
      'assistant',
      { message: { role: 'assistant', content } },
      meta,
    );
  }

  thinking(text: string, meta: NativeImportLineMeta = {}): this {
    if (text.trim() === '') return this;
    return this.assistantBlocks([{ type: 'thinking', thinking: text }], meta);
  }

  toolUse(
    input: { id: string; name: string; input: unknown },
    meta: NativeImportLineMeta = {},
  ): this {
    return this.assistantBlocks(
      [{ type: 'tool_use', id: input.id, name: input.name, input: input.input }],
      meta,
    );
  }

  toolResult(
    input: { toolUseId: string; content: unknown; isError?: boolean },
    meta: NativeImportLineMeta = {},
  ): this {
    return this.userBlocks(
      [
        {
          type: 'tool_result',
          tool_use_id: input.toolUseId,
          content: input.content,
          ...(input.isError === true ? { is_error: true } : {}),
        },
      ],
      meta,
    );
  }

  system(
    subtype: string,
    fields: Record<string, unknown> = {},
    meta: NativeImportLineMeta = {},
  ): this {
    return this.push('system', { subtype, ...fields }, meta);
  }

  /** Record a CLI context compaction at its native position in the history. */
  compaction(summary?: string, meta: NativeImportLineMeta = {}): this {
    const text = summary?.trim() ?? '';
    return this.system('context_compaction', text.length > 0 ? { summary: text } : {}, meta);
  }

  raw(entry: TranscriptLine, meta: NativeImportLineMeta = {}): this {
    return this.push(entry.type, { ...entry }, meta);
  }

  private push(
    type: string,
    fields: Record<string, unknown>,
    meta: NativeImportLineMeta,
  ): this {
    const timestamp = meta.timestamp ?? this.clock;
    this.clock = Math.max(this.clock, timestamp);
    this.counter += 1;
    const uuid = meta.uuid ?? this.makeUuid(meta.id);
    const entry: TranscriptLine = {
      type,
      uuid,
      parentUuid: this.parentUuid,
      timestamp: new Date(timestamp).toISOString(),
      sessionId: this.options.nativeSessionId,
      agentgoSynthetic: true,
      agentgoProvider: this.options.provider,
      ...fields,
    };
    this.parentUuid = uuid;
    this.out.push({
      nativeSessionId: this.options.nativeSessionId,
      ...(this.options.subpath === undefined ? {} : { subpath: this.options.subpath }),
      provider: this.options.provider,
      entry,
      createdAt: timestamp,
    });
    return this;
  }

  private makeUuid(sourceId: string | undefined): string {
    // The per-line counter keeps uuids unique when one source id spans several
    // lines (for example a tool call and its result, or thinking and text).
    const digest = createHash('sha256')
      .update(
        `${this.options.provider}:${this.options.nativeSessionId}:${sourceId ?? ''}:${this.counter}`,
      )
      .digest('hex');
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
  }
}
