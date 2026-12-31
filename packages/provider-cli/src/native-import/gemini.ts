import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  NativeImportError,
  NativeImportLineBuilder,
  type NativeImportPayload,
  type NativeImportProject,
  type NativeImportSessionSummary,
  type NativeSessionSource,
} from '@agentgo/provider';
import { geminiCompactionSummary, qwenCompactionSummary } from '../compaction/records.js';
import {
  cleanUserText,
  isDirectory,
  isRecord,
  jsonString,
  listDirectories,
  listFiles,
  nameFromPath,
  parseJson,
  previewOf,
  readTextFile,
  sortSessions,
  textFromContent,
  timestamp,
  titleOf,
  truncate,
} from './helpers.js';

export interface ParsedChat {
  sessionId: string;
  createdAt: number;
  updatedAt: number;
  messages: Record<string, unknown>[];
}

export function metadataFromMessages(messages: readonly Record<string, unknown>[]): {
  firstUserText: string;
  createdAt: number;
  updatedAt: number;
  lastUserMessageAt: number;
} {
  let firstUserText = '';
  let createdAt = 0;
  let updatedAt = 0;
  let lastUserMessageAt = 0;
  for (const message of messages) {
    const ts = timestamp(message.timestamp);
    if (ts !== undefined) {
      if (createdAt === 0 || ts < createdAt) createdAt = ts;
      if (ts > updatedAt) updatedAt = ts;
    }
    if (message.type === 'user') {
      const body = isRecord(message.message) ? message.message : message;
      const content = body.content ?? body.parts ?? message.content;
      const text = cleanUserText(content);
      if (text !== '') {
        if (firstUserText === '') firstUserText = text;
        if (ts !== undefined && ts > lastUserMessageAt) lastUserMessageAt = ts;
      }
    }
  }
  return { firstUserText, createdAt, updatedAt, lastUserMessageAt };
}

export function parseChatFile(path: string): ParsedChat {
  const raw = readTextFile(path);
  if (path.endsWith('.json')) {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new NativeImportError('unreadable', 'invalid Gemini chat JSON');
    }
    if (!isRecord(value)) throw new NativeImportError('unreadable', 'invalid Gemini chat JSON');
    const messages = Array.isArray(value.messages)
      ? value.messages.filter((message): message is Record<string, unknown> => isRecord(message))
      : [];
    const meta = metadataFromMessages(messages);
    const start = timestamp(value.startTime) ?? meta.createdAt;
    const updated = timestamp(value.lastUpdated) ?? meta.updatedAt;
    return {
      sessionId: typeof value.sessionId === 'string' ? value.sessionId : nameFromPath(path),
      createdAt: start,
      updatedAt: Math.max(updated, meta.updatedAt),
      messages,
    };
  }
  // JSONL: the first record is session metadata, following records are messages.
  const records = raw
    .split('\n')
    .map((line) => parseJson(line))
    .filter((record): record is Record<string, unknown> => record !== null);
  let sessionId = nameFromPath(path);
  let startTime: number | undefined;
  let lastUpdated: number | undefined;
  const messages: Record<string, unknown>[] = [];
  for (const record of records) {
    if (record.$set !== undefined) continue;
    if (typeof record.sessionId === 'string' && record.type === undefined) {
      sessionId = record.sessionId;
      startTime = timestamp(record.startTime) ?? startTime;
      lastUpdated = timestamp(record.lastUpdated) ?? lastUpdated;
      continue;
    }
    if (typeof record.type === 'string') messages.push(record);
  }
  const meta = metadataFromMessages(messages);
  return {
    sessionId,
    createdAt: startTime ?? meta.createdAt,
    updatedAt: Math.max(lastUpdated ?? 0, meta.updatedAt),
    messages,
  };
}

function toolCallResult(call: Record<string, unknown>): string | undefined {
  const result = call.result;
  if (typeof result === 'string') return result;
  if (Array.isArray(result)) {
    const parts: string[] = [];
    for (const entry of result) {
      if (!isRecord(entry)) continue;
      const response = isRecord(entry.functionResponse)
        ? entry.functionResponse.response
        : entry.response;
      if (typeof response === 'string') {
        parts.push(response);
      } else if (isRecord(response)) {
        const output = response.output ?? response.error ?? response.result;
        parts.push(typeof output === 'string' ? output : jsonString(output ?? response));
      } else if (response !== undefined) {
        parts.push(jsonString(response));
      }
    }
    if (parts.length > 0) return parts.join('\n');
  }
  if (isRecord(result)) return jsonString(result);
  return undefined;
}

function messageTextParts(message: Record<string, unknown>): { text: string; thinking: string } {
  const body = isRecord(message.message) ? message.message : message;
  const content = body.content ?? message.content;
  if (content !== undefined) {
    return { text: textFromContent(content), thinking: '' };
  }
  const parts = Array.isArray(body.parts)
    ? body.parts
    : Array.isArray(message.parts)
      ? message.parts
      : [];
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  for (const part of parts) {
    if (!isRecord(part)) continue;
    const text = textFromContent(part);
    if (text === '') continue;
    if (part.thought === true) thinkingParts.push(text);
    else textParts.push(text);
  }
  return { text: textParts.join('\n'), thinking: thinkingParts.join('\n') };
}

export function buildChatLines(
  chat: ParsedChat,
  input: { nativeSessionId: string; provider: string; start: number },
): NativeImportLineBuilder {
  const builder = new NativeImportLineBuilder({
    nativeSessionId: input.nativeSessionId,
    provider: input.provider,
    start: input.start,
  });
  for (const message of chat.messages) {
    const ts = timestamp(message.timestamp);
    const meta = {
      ...(ts === undefined ? {} : { timestamp: ts }),
      ...(typeof message.id === 'string' ? { id: message.id } : {}),
    };
    if (message.type === 'system' && message.subtype === 'chat_compression') {
      builder.compaction(qwenCompactionSummary(message), meta);
      continue;
    }
    const compactionSummary = geminiCompactionSummary(message);
    if (compactionSummary !== undefined) {
      builder.compaction(compactionSummary, meta);
      continue;
    }
    if (message.type === 'user') {
      const text = cleanUserText(messageTextParts(message).text);
      if (text !== '') builder.userText(text, meta);
      continue;
    }
    if (
      message.type !== 'gemini' &&
      message.type !== 'assistant' &&
      message.type !== 'model'
    ) {
      continue;
    }
    const extracted = messageTextParts(message);
    const thoughts = message.thoughts;
    let thinkingText = extracted.thinking;
    if (Array.isArray(thoughts)) {
      const thoughtText = thoughts
        .filter((entry): entry is string => typeof entry === 'string')
        .join('\n')
        .trim();
      if (thoughtText !== '') thinkingText = thoughtText;
    }
    if (thinkingText.trim() !== '') builder.thinking(thinkingText, meta);
    const text = extracted.text;
    if (text.trim() !== '') builder.assistantText(text, meta);
    if (!Array.isArray(message.toolCalls)) continue;
    let index = 0;
    for (const call of message.toolCalls) {
      if (!isRecord(call)) continue;
      index += 1;
      const id =
        typeof call.id === 'string' ? call.id : `${input.nativeSessionId}-tool-${index}`;
      builder.toolUse(
        {
          id,
          name: typeof call.name === 'string' ? call.name : 'tool',
          input: call.args ?? {},
        },
        meta,
      );
      const output = toolCallResult(call);
      if (output !== undefined) {
        builder.toolResult({ toolUseId: id, content: truncate(output) }, meta);
      }
    }
  }
  return builder;
}

/** Directory name → absolute project path for Gemini's projects.json. */
export function geminiProjectDirs(home: string): Map<string, string> {
  const map = new Map<string, string>();
  const raw = (() => {
    try {
      return readTextFile(join(home, 'projects.json'), 1024 * 1024);
    } catch {
      return null;
    }
  })();
  if (raw === null) return map;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return map;
  }
  if (!isRecord(value) || !isRecord(value.projects)) return map;
  for (const [path, slug] of Object.entries(value.projects)) {
    if (typeof slug !== 'string' || slug === '') continue;
    map.set(slug, path);
    map.set(createHash('sha256').update(path).digest('hex'), path);
  }
  return map;
}

export interface GeminiNativeImportOptions {
  geminiHome: string;
}

export class GeminiNativeSessionSource implements NativeSessionSource {
  readonly agentId = 'gemini';

  constructor(private readonly options: GeminiNativeImportOptions) {}

  private get root(): string {
    return this.options.geminiHome;
  }

  async scan(): Promise<NativeImportProject[]> {
    const dirs = geminiProjectDirs(this.root);
    const projects: NativeImportProject[] = [];
    for (const dirName of listDirectories(join(this.root, 'tmp'))) {
      const path = dirs.get(dirName);
      if (path === undefined) continue;
      const chatsDir = join(this.root, 'tmp', dirName, 'chats');
      if (!isDirectory(chatsDir)) continue;
      const sessions: NativeImportSessionSummary[] = [];
      for (const name of listFiles(chatsDir)) {
        if (!/^session-.*\.(json|jsonl)$/.test(name)) continue;
        try {
          const chat = parseChatFile(join(chatsDir, name));
          const meta = metadataFromMessages(chat.messages);
          sessions.push({
            id: chat.sessionId,
            title:
              meta.firstUserText === ''
                ? chat.sessionId
                : titleOf(meta.firstUserText),
            preview: previewOf(meta.firstUserText),
            createdAt: chat.createdAt,
            updatedAt: chat.updatedAt,
            lastUserMessageAt:
              meta.lastUserMessageAt === 0
                ? chat.updatedAt
                : meta.lastUserMessageAt,
          });
        } catch {
          // Skip unreadable session files; one bad file must not fail the page.
        }
      }
      if (sessions.length === 0) continue;
      sortSessions(sessions);
      projects.push({
        key: dirName,
        path,
        name: nameFromPath(path),
        updatedAt: sessions[0]?.updatedAt ?? 0,
        sessions,
      });
    }
    projects.sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
    return projects;
  }

  async read(projectKey: string, nativeSessionId: string): Promise<NativeImportPayload | null> {
    const dirs = geminiProjectDirs(this.root);
    const path = dirs.get(projectKey);
    if (path === undefined) {
      throw new NativeImportError('unknown_project', 'unknown Gemini project');
    }
    const chatsDir = join(this.root, 'tmp', projectKey, 'chats');
    for (const name of listFiles(chatsDir)) {
      if (!/^session-.*\.(json|jsonl)$/.test(name)) continue;
      let chat: ParsedChat;
      try {
        chat = parseChatFile(join(chatsDir, name));
      } catch {
        continue;
      }
      if (chat.sessionId !== nativeSessionId) continue;
      const meta = metadataFromMessages(chat.messages);
      const builder = buildChatLines(chat, {
        nativeSessionId,
        provider: 'google',
        start: chat.createdAt === 0 ? chat.updatedAt : chat.createdAt,
      });
      return {
        kind: 'acp-session',
        nativeSessionId,
        workspacePath: path,
        storageRoot: this.root,
        provider: 'google',
        title:
          meta.firstUserText === '' ? chat.sessionId : titleOf(meta.firstUserText),
        createdAt: chat.createdAt === 0 ? chat.updatedAt : chat.createdAt,
        updatedAt: chat.updatedAt,
        lastUserMessageAt:
          meta.lastUserMessageAt === 0 ? chat.updatedAt : meta.lastUserMessageAt,
        lines: [...builder.lines],
      };
    }
    return null;
  }
}

export function createGeminiNativeSessionSource(
  options: GeminiNativeImportOptions,
): NativeSessionSource {
  return new GeminiNativeSessionSource(options);
}
