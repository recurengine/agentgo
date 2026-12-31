import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { isRecord } from '@agentgo/core/json';
import { parseCodexCompactedLine } from './compaction.js';
import { walkCodexRollouts } from './rollout-files.js';
import {
  NATIVE_IMPORT_MAX_LINES,
  NATIVE_IMPORT_MAX_SOURCE_BYTES,
  NativeImportError,
  NativeImportLineBuilder,
  parseJson,
  parseJsonLines as parseLines,
  readChunk,
  truncate,
  type NativeImportPayload,
  type NativeImportProject,
  type NativeImportSessionSummary,
  type NativeSessionSource,
} from '@agentgo/provider';

const META_CHUNK_BYTES = 256 * 1024;
/** Stop scanning ahead for the first user prompt after this many bytes. */
const HEAD_SCAN_LIMIT = 4 * 1024 * 1024;

export interface CodexNativeImportOptions {
  codexHome: string;
}

interface RolloutMeta {
  id: string;
  cwd: string;
  createdAt: number;
  cliVersion: string;
}

interface RolloutSummary {
  firstUserText: string;
  lastUserAt: number;
  updatedAt: number;
}

function lineTimestamp(line: Record<string, unknown>): number | undefined {
  if (typeof line.timestamp === 'string') {
    const parsed = Date.parse(line.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  const payload = isRecord(line.payload) ? line.payload : undefined;
  for (const key of ['completed_at_ms', 'started_at_ms']) {
    const value = payload?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function cleanUserText(text: string): string {
  const trimmed = text.trim();
  if (trimmed === '') return '';
  const blocked = [
    '<environment_context>',
    '<user_instructions>',
    '<turn_aborted>',
    '# AGENTS.md instructions',
    '<AGENTS.md',
  ];
  return blocked.some((prefix) => trimmed.startsWith(prefix)) ? '' : trimmed;
}

function contentText(content: unknown, types: readonly string[]): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (block): block is { type: string; text: string } =>
        isRecord(block) && typeof block.type === 'string' && typeof block.text === 'string',
    )
    .filter((block) => types.includes(block.type))
    .map((block) => block.text)
    .join('\n');
}

/** Extract a user prompt from one rollout line, if it carries one. */
function userTextFromLine(line: Record<string, unknown>): string {
  if (line.type === 'event_msg') {
    const payload = isRecord(line.payload) ? line.payload : undefined;
    if (payload?.type !== 'item_completed') return '';
    const item = isRecord(payload.item) ? payload.item : undefined;
    if (item?.type !== 'UserMessage') return '';
    return cleanUserText(contentText(item.content, ['text', 'input_text']));
  }
  if (line.type === 'response_item') {
    const payload = isRecord(line.payload) ? line.payload : undefined;
    if (payload?.type !== 'message' || payload.role !== 'user') return '';
    return cleanUserText(contentText(payload.content, ['input_text', 'text']));
  }
  return '';
}

function sessionIdFromFile(path: string): string {
  const match = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(
    basename(path),
  );
  return match?.[1] ?? '';
}

function readRolloutMeta(path: string): RolloutMeta | null {
  const head = readChunk(path, 0, META_CHUNK_BYTES);
  for (const line of parseLines(head)) {
    if (line.type !== 'session_meta' || !isRecord(line.payload)) continue;
    const payload = line.payload;
    const id =
      typeof payload.id === 'string'
        ? payload.id
        : typeof payload.session_id === 'string'
          ? payload.session_id
          : sessionIdFromFile(path);
    if (id === '') return null;
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
    const created = typeof payload.timestamp === 'string' ? Date.parse(payload.timestamp) : NaN;
    return {
      id,
      cwd,
      createdAt:
        Number.isFinite(created) && created > 0
          ? created
          : (lineTimestamp(line) ?? Date.now()),
      cliVersion: typeof payload.cli_version === 'string' ? payload.cli_version : '',
    };
  }
  return null;
}

/** Find the first real user prompt by streaming the head of the rollout. */
function findFirstUserText(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    let offset = 0;
    let carried = '';
    while (offset < size && offset < HEAD_SCAN_LIMIT) {
      const count = Math.min(META_CHUNK_BYTES, size - offset, HEAD_SCAN_LIMIT - offset);
      const buffer = Buffer.alloc(count);
      readSync(fd, buffer, 0, count, offset);
      offset += count;
      const parts = `${carried}${buffer.toString('utf8')}`.split('\n');
      carried = parts.pop() ?? '';
      for (const raw of parts) {
        const line = parseJson(raw);
        if (line === null) continue;
        const text = userTextFromLine(line);
        if (text !== '') return text;
      }
    }
    return '';
  } finally {
    closeSync(fd);
  }
}

function summarizeRollout(path: string, meta: RolloutMeta): RolloutSummary {
  let firstUserText = '';
  try {
    firstUserText = findFirstUserText(path);
  } catch {
    // Keep the session listable even when the head is unreadable.
  }
  let lastUserAt = 0;
  let updatedAt = meta.createdAt;
  try {
    const fd = openSync(path, 'r');
    try {
      const size = fstatSync(fd).size;
      const start = Math.max(0, size - META_CHUNK_BYTES);
      const buffer = Buffer.alloc(Math.min(META_CHUNK_BYTES, size));
      readSync(fd, buffer, 0, buffer.length, start);
      let text = buffer.toString('utf8');
      if (start > 0) {
        const firstBreak = text.indexOf('\n');
        text = firstBreak >= 0 ? text.slice(firstBreak + 1) : '';
      }
      for (const line of parseLines(text)) {
        const ts = lineTimestamp(line);
        if (ts !== undefined && ts > updatedAt) updatedAt = ts;
        if (userTextFromLine(line) !== '' && ts !== undefined && ts > lastUserAt) {
          lastUserAt = ts;
        }
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Tail metadata is best-effort; the import itself re-validates.
  }
  if (lastUserAt === 0) lastUserAt = updatedAt;
  return { firstUserText, lastUserAt, updatedAt };
}

function readAllLines(path: string): Record<string, unknown>[] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    if (size > NATIVE_IMPORT_MAX_SOURCE_BYTES) {
      throw new NativeImportError(
        'session_too_large',
        `rollout exceeds ${NATIVE_IMPORT_MAX_SOURCE_BYTES} bytes`,
      );
    }
    const buffer = Buffer.alloc(size);
    readSync(fd, buffer, 0, size, 0);
    const lines: Record<string, unknown>[] = [];
    for (const raw of buffer.toString('utf8').split('\n')) {
      const line = parseJson(raw);
      if (line === null) continue;
      lines.push(line);
      if (lines.length > NATIVE_IMPORT_MAX_LINES) {
        throw new NativeImportError(
          'session_too_large',
          `rollout exceeds ${NATIVE_IMPORT_MAX_LINES} lines`,
        );
      }
    }
    return lines;
  } finally {
    closeSync(fd);
  }
}

function reasoningText(payload: Record<string, unknown>): string {
  const collect = (value: unknown): string => {
    if (!Array.isArray(value)) return '';
    return value
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (isRecord(entry) && typeof entry.text === 'string') return entry.text;
        return '';
      })
      .filter((text) => text.trim() !== '')
      .join('\n');
  };
  const summary = collect(payload.summary ?? payload.summary_text);
  return summary !== '' ? summary : collect(payload.raw_content);
}

interface EmitContext {
  builder: NativeImportLineBuilder;
  timestamp: number | undefined;
  sourceId?: string;
  /** `compacted` rollout records already carry the authoritative marker. */
  skipCompactionMarkers?: boolean;
}

function emitEventItem(
  item: Record<string, unknown>,
  context: EmitContext,
): boolean {
  const { builder } = context;
  const meta = {
    ...(context.timestamp === undefined ? {} : { timestamp: context.timestamp }),
    ...(typeof item.id === 'string' ? { id: item.id } : {}),
  };
  switch (item.type) {
    case 'UserMessage': {
      const text = cleanUserText(contentText(item.content, ['text', 'input_text']));
      if (text === '') return false;
      builder.userText(text, meta);
      return true;
    }
    case 'AgentMessage': {
      const text = contentText(item.content, ['Text', 'text', 'output_text']);
      if (text.trim() === '') return false;
      builder.assistantText(text, meta);
      return true;
    }
    case 'Plan': {
      if (typeof item.text !== 'string' || item.text.trim() === '') return false;
      builder.assistantText(item.text, meta);
      return true;
    }
    case 'Reasoning': {
      const text = reasoningText(item);
      if (text === '') return false;
      builder.thinking(text, meta);
      return true;
    }
    case 'CommandExecution': {
      const id = typeof item.id === 'string' ? item.id : `command-${context.sourceId ?? ''}`;
      builder.toolUse(
        {
          id,
          name: 'exec_command',
          input: {
            ...(Array.isArray(item.command) ? { command: item.command } : {}),
            ...(typeof item.cwd === 'string' ? { cwd: item.cwd } : {}),
          },
        },
        meta,
      );
      const output = typeof item.aggregated_output === 'string' ? item.aggregated_output : '';
      if (output !== '' || typeof item.exit_code === 'number') {
        builder.toolResult(
          {
            toolUseId: id,
            content: truncate(output),
            ...(typeof item.exit_code === 'number' && item.exit_code !== 0
              ? { isError: true }
              : {}),
          },
          { ...meta, ...(context.timestamp === undefined ? {} : { timestamp: context.timestamp }) },
        );
      }
      return true;
    }
    case 'McpToolCall': {
      const id = typeof item.id === 'string' ? item.id : `mcp-${context.sourceId ?? ''}`;
      const server = typeof item.server === 'string' ? item.server : 'mcp';
      const tool = typeof item.tool === 'string' ? item.tool : 'call';
      builder.toolUse({ id, name: `mcp__${server}__${tool}`, input: item.arguments }, meta);
      const result = isRecord(item.result) ? item.result : undefined;
      if (result !== undefined) {
        const text = contentText(result.content, ['text']);
        builder.toolResult(
          {
            toolUseId: id,
            content: truncate(text === '' ? JSON.stringify(result) : text),
            ...(item.status === 'failed' ? { isError: true } : {}),
          },
          meta,
        );
      }
      return true;
    }
    case 'Extension': {
      const id = typeof item.id === 'string' ? item.id : `extension-${context.sourceId ?? ''}`;
      const kind = typeof item.kind === 'string' ? item.kind : 'extension';
      builder.toolUse(
        {
          id,
          name: kind === 'web.search' ? 'web_search' : kind,
          input: {
            ...(typeof item.query === 'string' ? { query: item.query } : {}),
            ...(item.action === undefined ? {} : { action: item.action }),
          },
        },
        meta,
      );
      if (kind === 'web.search' && Array.isArray(item.results)) {
        const summary = item.results
          .filter((entry): entry is Record<string, unknown> => isRecord(entry))
          .map((entry) =>
            [entry.title, entry.url, entry.snippet]
              .filter((part): part is string => typeof part === 'string')
              .join('\n'),
          )
          .join('\n\n');
        if (summary !== '') {
          builder.toolResult({ toolUseId: id, content: truncate(summary) }, meta);
        }
      }
      return true;
    }
    case 'FileChange': {
      const id = typeof item.id === 'string' ? item.id : `file-${context.sourceId ?? ''}`;
      builder.toolUse({ id, name: 'apply_patch', input: { changes: item.changes } }, meta);
      return true;
    }
    case 'ImageView': {
      const id = typeof item.id === 'string' ? item.id : `image-${context.sourceId ?? ''}`;
      builder.toolUse(
        { id, name: 'view_image', input: { path: item.path } },
        meta,
      );
      return true;
    }
    case 'ContextCompaction':
      if (context.skipCompactionMarkers !== true) builder.compaction(undefined, meta);
      return true;
    case 'EnteredReviewMode':
      builder.system('review_mode', { entered: true }, meta);
      return true;
    case 'ExitedReviewMode':
      builder.system(
        'review_mode',
        { entered: false, ...(item.review_output === undefined ? {} : { output: item.review_output }) },
        meta,
      );
      return true;
    default:
      return false;
  }
}

function emitResponseItem(item: Record<string, unknown>, context: EmitContext): boolean {
  const { builder } = context;
  const meta = {
    ...(context.timestamp === undefined ? {} : { timestamp: context.timestamp }),
    ...(typeof item.id === 'string' ? { id: item.id } : {}),
  };
  switch (item.type) {
    case 'message': {
      if (item.role === 'user') {
        const text = cleanUserText(contentText(item.content, ['input_text', 'text']));
        if (text === '') return false;
        builder.userText(text, meta);
        return true;
      }
      if (item.role === 'assistant') {
        const text = contentText(item.content, ['output_text', 'text']);
        if (text.trim() === '') return false;
        builder.assistantText(text, meta);
        return true;
      }
      return false;
    }
    case 'reasoning': {
      const text = reasoningText(item);
      if (text === '') return false;
      builder.thinking(text, meta);
      return true;
    }
    case 'custom_tool_call': {
      const id = typeof item.call_id === 'string' ? item.call_id : `call-${context.sourceId ?? ''}`;
      builder.toolUse(
        { id, name: typeof item.name === 'string' ? item.name : 'tool', input: item.input },
        meta,
      );
      return true;
    }
    case 'custom_tool_call_output': {
      const id = typeof item.call_id === 'string' ? item.call_id : '';
      if (id === '') return false;
      const text = contentText(item.output, ['input_text', 'text']);
      builder.toolResult(
        {
          toolUseId: id,
          content: truncate(text === '' ? JSON.stringify(item.output ?? '') : text),
        },
        meta,
      );
      return true;
    }
    case 'function_call': {
      const id = typeof item.call_id === 'string' ? item.call_id : '';
      if (id === '') return false;
      let input: unknown = item.arguments;
      if (typeof item.arguments === 'string') {
        try {
          input = JSON.parse(item.arguments);
        } catch {
          input = item.arguments;
        }
      }
      builder.toolUse({ id, name: typeof item.name === 'string' ? item.name : 'tool', input }, meta);
      return true;
    }
    case 'function_call_output': {
      const id = typeof item.call_id === 'string' ? item.call_id : '';
      if (id === '') return false;
      builder.toolResult(
        { toolUseId: id, content: truncate(contentText(item.output, ['text', 'input_text', 'output_text']) || JSON.stringify(item.output ?? '')) },
        meta,
      );
      return true;
    }
    default:
      return false;
  }
}

function hasCompletedItems(lines: readonly Record<string, unknown>[]): boolean {
  return lines.some((line) => {
    if (line.type !== 'event_msg') return false;
    const payload = isRecord(line.payload) ? line.payload : undefined;
    return payload?.type === 'item_completed' && isRecord(payload.item);
  });
}

function buildLines(
  lines: readonly Record<string, unknown>[],
  input: { nativeSessionId: string; startedAt: number },
): NativeImportLineBuilder {
  const builder = new NativeImportLineBuilder({
    nativeSessionId: input.nativeSessionId,
    provider: 'openai',
    start: input.startedAt,
  });
  const useItems = hasCompletedItems(lines);
  const hasCompactedLines = lines.some((line) => line.type === 'compacted');
  for (const line of lines) {
    const payload = isRecord(line.payload) ? line.payload : undefined;
    if (payload === undefined) continue;
    const timestamp = lineTimestamp(line);
    if (line.type === 'compacted') {
      const observation = parseCodexCompactedLine(line);
      if (observation !== null) {
        builder.compaction(
          observation.summary,
          timestamp === undefined ? {} : { timestamp },
        );
      }
      continue;
    }
    if (useItems) {
      if (line.type === 'event_msg' && payload.type === 'item_completed') {
        const item = isRecord(payload.item) ? payload.item : undefined;
        if (item !== undefined) emitEventItem(item, { builder, timestamp, ...(hasCompactedLines ? { skipCompactionMarkers: true } : {}) });
      } else if (line.type === 'event_msg' && payload.type === 'turn_aborted') {
        builder.system(
          'turn_aborted',
          { reason: payload.reason ?? '' },
          { ...(timestamp === undefined ? {} : { timestamp }) },
        );
      }
    } else if (line.type === 'response_item') {
      emitResponseItem(payload, { builder, timestamp });
    }
  }
  return builder;
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value);
}

function safeSessionId(value: string): boolean {
  return value !== '' && /^[A-Za-z0-9._-]+$/.test(value);
}

export class CodexNativeSessionSource implements NativeSessionSource {
  readonly agentId = 'codex';

  constructor(private readonly options: CodexNativeImportOptions) {}

  private get root(): string {
    return this.options.codexHome;
  }

  private get sessionsRoot(): string {
    return join(this.root, 'sessions');
  }

  async scan(): Promise<NativeImportProject[]> {
    const projects = new Map<string, NativeImportProject>();
    for (const path of walkCodexRollouts(this.sessionsRoot)) {
      try {
        const meta = readRolloutMeta(path);
        if (meta === null || meta.cwd === '' || !isAbsolutePath(meta.cwd)) continue;
        const summary = summarizeRollout(path, meta);
        const title =
          summary.firstUserText === ''
            ? meta.id
            : summary.firstUserText.replace(/\s+/g, ' ').trim().slice(0, 80);
        const preview = summary.firstUserText.replace(/\s+/g, ' ').trim().slice(0, 200);
        const session: NativeImportSessionSummary = {
          id: meta.id,
          title,
          preview,
          createdAt: meta.createdAt,
          updatedAt: summary.updatedAt,
          lastUserMessageAt: summary.lastUserAt,
        };
        let project = projects.get(meta.cwd);
        if (project === undefined) {
          project = {
            key: meta.cwd,
            path: meta.cwd,
            name: basename(meta.cwd) || meta.cwd,
            updatedAt: 0,
            sessions: [],
          };
          projects.set(meta.cwd, project);
        }
        project.sessions.push(session);
        if (summary.updatedAt > project.updatedAt) project.updatedAt = summary.updatedAt;
      } catch {
        // Skip unreadable rollouts; one bad file must not fail the page.
      }
    }
    const result = [...projects.values()];
    for (const project of result) {
      project.sessions.sort(
        (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
      );
    }
    result.sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
    return result;
  }

  async read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null> {
    if (!isAbsolutePath(projectKey) || projectKey.includes('\0')) {
      throw new NativeImportError('unknown_project', 'invalid Codex project key');
    }
    if (!safeSessionId(nativeSessionId)) {
      throw new NativeImportError('unknown_session', 'invalid Codex session id');
    }
    if (projectKey.split(sep).includes('..')) {
      throw new NativeImportError('unknown_project', 'project is outside the Codex root');
    }
    for (const path of walkCodexRollouts(this.sessionsRoot)) {
      if (!basename(path).includes(nativeSessionId)) continue;
      let meta: RolloutMeta | null;
      try {
        meta = readRolloutMeta(path);
      } catch {
        continue;
      }
      if (meta === null || meta.id !== nativeSessionId || meta.cwd !== projectKey) continue;
      const summary = summarizeRollout(path, meta);
      const lines = readAllLines(path);
      const builder = buildLines(lines, {
        nativeSessionId,
        startedAt: meta.createdAt,
      });
      const firstUser = summary.firstUserText.replace(/\s+/g, ' ').trim();
      return {
        kind: 'codex-thread',
        nativeSessionId,
        workspacePath: meta.cwd,
        storageRoot: this.root,
        provider: 'openai',
        title: firstUser === '' ? nativeSessionId : firstUser.slice(0, 80),
        createdAt: meta.createdAt,
        updatedAt: summary.updatedAt,
        lastUserMessageAt: summary.lastUserAt,
        ...(meta.cliVersion === '' ? {} : { agentVersion: meta.cliVersion }),
        lines: [...builder.lines],
      };
    }
    return null;
  }
}

export function createCodexNativeSessionSource(
  options: CodexNativeImportOptions,
): NativeSessionSource {
  return new CodexNativeSessionSource(options);
}
