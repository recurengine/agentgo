import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildContextBundle } from '@agentgo/core/context';
import type { TranscriptItem } from '@agentgo/core/transcript';
import { appendClaudeTranscript, seedClaudeTranscript } from './context.js';
import { readClaudeTranscript } from './transcript-tail.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-claude-context-'));
  dirs.push(dir);
  return dir;
}

async function reread(filePath: string): Promise<Array<Record<string, unknown>>> {
  return (await readFile(filePath, 'utf8'))
    .trim()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const items: TranscriptItem[] = [
  { type: 'user', id: 'u1', text: 'hello' },
  { type: 'agentMessage', id: 'a1', text: 'hi', provider: 'anthropic' },
  {
    type: 'toolCall',
    id: 't1',
    name: 'Bash',
    kind: 'command',
    input: { cmd: 'ls' },
    result: 'ok',
    provider: 'anthropic',
  },
];

function bundle(mode: 'seed' | 'delta' = 'seed') {
  return buildContextBundle(items, {
    fromSeq: 0,
    throughSeq: 10,
    mode,
    targetProvider: 'anthropic',
  });
}

describe('[claude-adapter/native-context-seed] 原生 JSONL 播种', () => {
  it('creates a new session file with chained seed lines and a leaf pointer', async () => {
    const projectDir = await tempDir();
    const result = seedClaudeTranscript({
      projectDir,
      sessionId: 'native-1',
      cwd: '/work',
      bundle: bundle(),
      transferId: 'transfer-1',
    });
    const lines = await reread(result.filePath);
    expect(lines.map((line) => line.type)).toEqual([
      'user',
      'assistant',
      'assistant',
      'user',
      'last-prompt',
    ]);
    const messages = lines.filter((line) => line.type !== 'last-prompt');
    expect(messages.every((line) => line.agentgoSeed === true)).toBe(true);
    expect(messages.every((line) => line.agentgoTransferId === 'transfer-1')).toBe(true);
    expect(messages[0]?.parentUuid).toBeNull();
    expect(messages[1]?.parentUuid).toBe(messages[0]?.uuid);
    expect(messages[2]?.parentUuid).toBe(messages[1]?.uuid);
    expect(lines.at(-1)).toMatchObject({
      type: 'last-prompt',
      leafUuid: messages.at(-1)?.uuid,
      sessionId: 'native-1',
      agentgoSeed: true,
      agentgoSynthetic: true,
    });
    expect(lines.at(-1)).not.toHaveProperty('lastPrompt');
    expect(result.seedUuids).toEqual(messages.map((line) => line.uuid));
  });
});

describe('[session-chat/switch-back-delta] 切回增量 JSONL 链', () => {
  it('appends a delta after the recorded conversation leaf', async () => {
    const projectDir = await tempDir();
    const seeded = seedClaudeTranscript({
      projectDir,
      sessionId: 'native-1',
      cwd: '/work',
      bundle: bundle(),
      transferId: 'transfer-1',
    });
    const before = readClaudeTranscript(seeded.filePath, 0);
    const appended = appendClaudeTranscript({
      filePath: seeded.filePath,
      sessionId: 'native-1',
      cwd: '/work',
      bundle: bundle('delta'),
      transferId: 'transfer-2',
    });
    const after = readClaudeTranscript(seeded.filePath, before.nextOffset);
    expect(appended.uuids).toHaveLength(4);
    expect(after.entries).toHaveLength(5);
    expect(after.entries[0]?.agentgoTransferId).toBe('transfer-2');
    expect(after.entries[0]?.parentUuid).toBe(seeded.seedUuids.at(-1));
    expect(after.entries.at(-1)).toMatchObject({
      type: 'last-prompt',
      leafUuid: appended.uuids.at(-1),
    });
  });

  it('ignores trailing bookkeeping lines and continues the last-prompt leaf', async () => {
    const projectDir = await tempDir();
    const filePath = join(projectDir, 'native-2.jsonl');
    await writeFile(
      filePath,
      `${[
        {
          type: 'user',
          uuid: 'u-1',
          parentUuid: null,
          sessionId: 'native-2',
          message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        },
        {
          type: 'assistant',
          uuid: 'a-1',
          parentUuid: 'u-1',
          sessionId: 'native-2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] },
        },
        {
          type: 'last-prompt',
          lastPrompt: 'hi',
          leafUuid: 'a-1',
          sessionId: 'native-2',
        },
        { type: 'atis-latch', atis: '', sessionId: 'native-2' },
        { type: 'cost-state', sessionId: 'native-2', totalCostUSD: 0.1 },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n')}\n`,
      'utf8',
    );

    const appended = appendClaudeTranscript({
      filePath,
      sessionId: 'native-2',
      cwd: '/work',
      bundle: bundle('delta'),
      transferId: 'transfer-3',
    });
    const lines = await reread(filePath);
    const firstAppended = lines[5];
    expect(firstAppended?.parentUuid).toBe('a-1');
    expect(firstAppended?.agentgoTransferId).toBe('transfer-3');
    expect(lines.at(-1)).toMatchObject({
      type: 'last-prompt',
      leafUuid: appended.uuids.at(-1),
      sessionId: 'native-2',
    });
  });

  it('falls back when the newest last-prompt checkpoint is withdrawn or stale', async () => {
    const projectDir = await tempDir();
    const filePath = join(projectDir, 'native-4.jsonl');
    await writeFile(
      filePath,
      `${[
        {
          type: 'user',
          uuid: 'u-1',
          parentUuid: null,
          sessionId: 'native-4',
          message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        },
        {
          type: 'assistant',
          uuid: 'a-1',
          parentUuid: 'u-1',
          sessionId: 'native-4',
          message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] },
        },
        { type: 'last-prompt', leafUuid: null, sessionId: 'native-4' },
        { type: 'cost-state', sessionId: 'native-4', totalCostUSD: 0.1 },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n')}\n`,
      'utf8',
    );

    appendClaudeTranscript({
      filePath,
      sessionId: 'native-4',
      cwd: '/work',
      bundle: bundle('delta'),
      transferId: 'transfer-5',
    });
    const lines = await reread(filePath);
    expect(lines[4]?.parentUuid).toBe('a-1');
  });

  it('injects agent switch notes into the native chain', async () => {
    const projectDir = await tempDir();
    const noteBundle = buildContextBundle(
      [
        { type: 'agentSwitch', id: 's1', agentId: 'codex', previousAgentId: 'claude' },
        { type: 'user', id: 'u1', text: 'from codex' },
        { type: 'agentSwitch', id: 's2', agentId: 'claude', previousAgentId: 'codex' },
      ],
      { fromSeq: 0, throughSeq: 3, mode: 'seed', targetProvider: 'anthropic' },
    );
    const seeded = seedClaudeTranscript({
      projectDir,
      sessionId: 'native-5',
      cwd: '/work',
      bundle: noteBundle,
      transferId: 'transfer-6',
    });
    const lines = await reread(seeded.filePath);
    expect(lines.map((line) => line.type)).toEqual([
      'user',
      'user',
      'last-prompt',
    ]);
    expect(lines[0]).toMatchObject({
      type: 'user',
      isMeta: true,
      message: {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<system-reminder>[Agent switched to codex from claude]</system-reminder>',
          },
        ],
      },
    });
    expect(lines[1]).toMatchObject({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'from codex' }] },
    });
    // The marker for the switch into the current Agent is delivered through
    // the turn system prompt instead of leaving a trailing user message.
    expect(seeded.trailingNote).toBe('[Agent switched to claude from codex]');
  });

  it('falls back to the last uuid-bearing non-sidechain line without last-prompt', async () => {
    const projectDir = await tempDir();
    const filePath = join(projectDir, 'native-3.jsonl');
    await writeFile(
      filePath,
      `${[
        {
          type: 'user',
          uuid: 'u-1',
          parentUuid: null,
          sessionId: 'native-3',
          message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        },
        {
          type: 'assistant',
          uuid: 'a-1',
          parentUuid: 'u-1',
          sessionId: 'native-3',
          message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] },
        },
        {
          type: 'assistant',
          uuid: 'side-1',
          parentUuid: 'a-1',
          isSidechain: true,
          sessionId: 'native-3',
          message: { role: 'assistant', content: [{ type: 'text', text: 'subagent' }] },
        },
        { type: 'cost-state', sessionId: 'native-3', totalCostUSD: 0.1 },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n')}\n`,
      'utf8',
    );

    appendClaudeTranscript({
      filePath,
      sessionId: 'native-3',
      cwd: '/work',
      bundle: bundle('delta'),
      transferId: 'transfer-4',
    });
    const lines = await reread(filePath);
    expect(lines[4]?.parentUuid).toBe('a-1');
  });
});

describe('compaction summary seeding', () => {
  it('seeds the summary as a user message before post-compaction messages', async () => {
    const projectDir = await tempDir();
    const seeded = seedClaudeTranscript({
      projectDir,
      sessionId: 'native-compact',
      cwd: '/work',
      bundle: buildContextBundle([{ type: 'user', id: 'u2', text: 'after' }], {
        fromSeq: 0,
        throughSeq: 5,
        mode: 'seed',
        targetProvider: 'anthropic',
        compaction: { compacted: true, summary: 'summary of earlier work' },
      }),
      transferId: 'transfer-compact',
    });
    const lines = await reread(seeded.filePath);
    const messages = lines.filter((line) => line.type !== 'last-prompt');
    expect(messages).toHaveLength(2);
    expect(JSON.stringify(messages[0]?.message)).toContain('[Compacted conversation summary]');
    expect(JSON.stringify(messages[0]?.message)).toContain('summary of earlier work');
    expect(JSON.stringify(messages[1]?.message)).toContain('after');
  });
});
