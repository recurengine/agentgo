import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ContextBundle, ContextEntry } from '@agentgo/core/context';
import { formatCompactionSummary } from '@agentgo/core/transcript';

interface ClaudeMessageLine {
  type: 'user' | 'assistant';
  uuid: string;
  parentUuid: string | null;
  timestamp: string;
  sessionId: string;
  cwd: string;
  isSidechain: false;
  isMeta?: true;
  agentgoSeed: true;
  agentgoSynthetic: true;
  agentgoTransferId: string;
  message: { role: 'user' | 'assistant'; content: unknown[] };
}

/**
 * Claude Code records the conversation leaf in `last-prompt` lines. Appended
 * messages must continue that leaf; otherwise resume treats them as an
 * orphaned branch and drops them from the model context.
 */
interface ClaudeLeafLine {
  type: 'last-prompt';
  leafUuid: string;
  sessionId: string;
  agentgoSeed: true;
  agentgoSynthetic: true;
  agentgoTransferId: string;
}

type ClaudeLine = ClaudeMessageLine | ClaudeLeafLine;

function resultText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function entryLines(
  entry: ContextEntry,
  input: {
    sessionId: string;
    cwd: string;
    transferId: string;
    timestamp: string;
    nextUuid: () => string;
    parentUuid: () => string | null;
  },
): ClaudeMessageLine[] {
  const base = {
    timestamp: input.timestamp,
    sessionId: input.sessionId,
    cwd: input.cwd,
    isSidechain: false as const,
    agentgoSeed: true as const,
    agentgoSynthetic: true as const,
    agentgoTransferId: input.transferId,
  };
  const make = (
    type: 'user' | 'assistant',
    blocks: unknown[],
  ): ClaudeMessageLine => ({
    ...base,
    type,
    uuid: input.nextUuid(),
    parentUuid: input.parentUuid(),
    message: { role: type, content: blocks },
  });
  switch (entry.type) {
    case 'user':
      return entry.text.trim().length === 0
        ? []
        : [make('user', [{ type: 'text', text: entry.text }])];
    case 'assistant':
      return entry.text.trim().length === 0
        ? []
        : [make('assistant', [{ type: 'text', text: entry.text }])];
    case 'reasoning': {
      const blocks: unknown[] = [];
      if (entry.text.trim().length > 0) {
        if (entry.signature !== undefined) {
          blocks.push({ type: 'thinking', thinking: entry.text, signature: entry.signature });
        } else {
          // Claude rejects unsigned thinking blocks on resume; keep the visible
          // reasoning as assistant text when the opaque signature was stripped.
          blocks.push({ type: 'text', text: `[Prior reasoning]\n${entry.text}` });
        }
      }
      return blocks.length === 0 ? [] : [make('assistant', blocks)];
    }
    case 'toolCall': {
      const lines: ClaudeMessageLine[] = [
        make('assistant', [
          {
            type: 'tool_use',
            id: entry.id,
            name: entry.name,
            input: entry.input ?? {},
          },
        ]),
      ];
      if (entry.result !== undefined || entry.isError === true) {
        lines.push(
          make('user', [
            {
              type: 'tool_result',
              tool_use_id: entry.id,
              content: resultText(entry.result),
              ...(entry.isError === true ? { is_error: true } : {}),
            },
          ]),
        );
      }
      return lines;
    }
    case 'image':
      return [];
    case 'summary':
      return entry.text.trim().length === 0
        ? []
        : [make('user', [{ type: 'text', text: formatCompactionSummary(entry.text) }])];
    case 'note':
      // Provider-neutral markers (for example an agent switch) are injected as
      // synthetic meta lines so the resumed conversation can attribute the
      // turns that follow to the right Agent without being treated as a prompt.
      return entry.text.trim().length === 0
        ? []
        : [
            {
              ...make('user', [
                {
                  type: 'text',
                  text: `<system-reminder>${entry.text}</system-reminder>`,
                },
              ]),
              isMeta: true,
            },
          ];
  }
}

function buildLines(
  bundle: ContextBundle,
  input: { sessionId: string; cwd: string; transferId: string },
  initialParent: string | null = null,
): ClaudeMessageLine[] {
  let parent: string | null = initialParent;
  const nextUuid = (): string => randomUUID();
  const parentUuid = (): string | null => parent;
  const lines: ClaudeMessageLine[] = [];
  for (const entry of bundle.entries) {
    for (const line of entryLines(entry, {
      ...input,
      timestamp: new Date().toISOString(),
      nextUuid,
      parentUuid,
    })) {
      lines.push(line);
      parent = line.uuid;
    }
  }
  return lines;
}

function readRecords(filePath: string): Array<Record<string, unknown>> {
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  const records: Array<Record<string, unknown>> = [];
  for (const line of content.split('\n')) {
    if (line.trim().length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        records.push(parsed as Record<string, unknown>);
      }
    } catch {
      // ignore malformed lines
    }
  }
  return records;
}

/**
 * Claude Code resumes the conversation from the leaf recorded in the latest
 * `last-prompt` line, not from the physically last line of the JSONL file.
 * The tail is usually bookkeeping (`cost-state`, `atis-latch`, ...) without a
 * uuid, so appending to the last line produces an orphaned branch.
 */
function conversationLeaf(
  records: readonly Record<string, unknown>[],
  sessionId: string,
): string | null {
  const uuids = new Set<string>();
  let lastMainUuid: string | null = null;
  for (const record of records) {
    if (typeof record.uuid === 'string') {
      uuids.add(record.uuid);
      if (record.isSidechain !== true) lastMainUuid = record.uuid;
    }
  }
  // Only the newest checkpoint is authoritative. A withdrawn checkpoint
  // (`leafUuid: null`) must fall back to the physical main chain instead of
  // resurrecting an older leaf.
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    if (record === undefined || record.type !== 'last-prompt') continue;
    const matchesSession = record.sessionId === undefined || record.sessionId === sessionId;
    if (
      matchesSession &&
      typeof record.leafUuid === 'string' &&
      uuids.has(record.leafUuid)
    ) {
      return record.leafUuid;
    }
    break;
  }
  return lastMainUuid;
}

function leafLine(input: {
  sessionId: string;
  transferId: string;
  leafUuid: string;
}): ClaudeLeafLine {
  return {
    type: 'last-prompt',
    leafUuid: input.leafUuid,
    sessionId: input.sessionId,
    agentgoSeed: true,
    agentgoSynthetic: true,
    agentgoTransferId: input.transferId,
  };
}

function serializeLines(lines: readonly ClaudeLine[]): string {
  return `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`;
}

/**
 * The trailing marker describes the switch into the current Agent. Keeping it
 * in the resumed history leaves two consecutive user messages, and some models
 * answer the marker instead of the prompt. The adapter delivers it through the
 * turn system prompt instead.
 */
function splitTrailingNote(bundle: ContextBundle): {
  bundle: ContextBundle;
  trailingNote?: string;
} {
  const last = bundle.entries.at(-1);
  if (last === undefined || last.type !== 'note' || last.text.trim().length === 0) {
    return { bundle };
  }
  return {
    bundle: { ...bundle, entries: bundle.entries.slice(0, -1) },
    trailingNote: last.text,
  };
}

function writeLines(filePath: string, lines: ClaudeLine[], mode: 'create' | 'append'): string[] {
  if (lines.length === 0) return [];
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const payload = serializeLines(lines);
  if (mode === 'append') {
    // Append must never invent a new chain: the caller already resolved the
    // native session file, so a missing/unreadable file is a real failure.
    const existing = readFileSync(filePath, 'utf8');
    const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    appendFileSync(filePath, `${prefix}${payload}`, { mode: 0o600 });
  } else {
    const temp = `${filePath}.${randomUUID()}.tmp`;
    writeFileSync(temp, payload, { mode: 0o600 });
    renameSync(temp, filePath);
  }
  return lines.flatMap((line) => (line.type === 'last-prompt' ? [] : [line.uuid]));
}

/** Create a new native session file seeded with the translated context. */
export function seedClaudeTranscript(input: {
  projectDir: string;
  sessionId: string;
  cwd: string;
  bundle: ContextBundle;
  transferId: string;
}): { filePath: string; seedUuids: string[]; trailingNote?: string } {
  const filePath = join(input.projectDir, `${input.sessionId}.jsonl`);
  const { bundle, trailingNote } = splitTrailingNote(input.bundle);
  const lines = buildLines(bundle, {
    sessionId: input.sessionId,
    cwd: input.cwd,
    transferId: input.transferId,
  });
  const tip = lines.at(-1)?.uuid;
  const records: ClaudeLine[] =
    tip === undefined
      ? lines
      : [
          ...lines,
          leafLine({
            sessionId: input.sessionId,
            transferId: input.transferId,
            leafUuid: tip,
          }),
        ];
  mkdirSync(input.projectDir, { recursive: true, mode: 0o700 });
  const seedUuids = writeLines(filePath, records, 'create');
  return {
    filePath,
    seedUuids,
    ...(trailingNote === undefined ? {} : { trailingNote }),
  };
}

/** Append a delta to an existing native session file. */
export function appendClaudeTranscript(input: {
  filePath: string;
  sessionId: string;
  cwd: string;
  bundle: ContextBundle;
  transferId: string;
}): { uuids: string[]; trailingNote?: string } {
  const { bundle, trailingNote } = splitTrailingNote(input.bundle);
  const records = readRecords(input.filePath);
  const parent = conversationLeaf(records, input.sessionId);
  const lines = buildLines(
    bundle,
    {
      sessionId: input.sessionId,
      cwd: input.cwd,
      transferId: input.transferId,
    },
    parent,
  );
  if (lines.length === 0) {
    return { uuids: [], ...(trailingNote === undefined ? {} : { trailingNote }) };
  }
  const tip = lines.at(-1)!.uuid;
  const uuids = writeLines(
    input.filePath,
    [
      ...lines,
      leafLine({
        sessionId: input.sessionId,
        transferId: input.transferId,
        leafUuid: tip,
      }),
    ],
    'append',
  );
  return { uuids, ...(trailingNote === undefined ? {} : { trailingNote }) };
}
