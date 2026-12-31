import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createCompactionMonitor } from './index.js';
import type { CompactionContext } from './types.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempHome(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `agentgo-${prefix}-compaction-`));
  dirs.push(dir);
  return dir;
}

function context(agentId: string, sessionId: string, workspacePath: string, env: NodeJS.ProcessEnv): CompactionContext {
  return { agentId, sessionId, workspacePath, route: 'native', env };
}

describe('Qwen compaction monitor', () => {
  it('reads new chat_compression records and extracts the summary', async () => {
    const home = await tempHome('qwen');
    const cwd = '/work/demo';
    const chats = join(home, 'projects', '-work-demo', 'chats');
    await mkdir(chats, { recursive: true });
    const file = join(chats, 'qwen-1.jsonl');
    await writeFile(file, `${JSON.stringify({ sessionId: 'qwen-1' })}\n`);
    const monitor = createCompactionMonitor(
      context('qwen', 'qwen-1', cwd, { QWEN_HOME: home }),
    );
    expect(monitor).not.toBeNull();
    expect(monitor?.poll()).toEqual([]);

    const record = {
      type: 'system',
      subtype: 'chat_compression',
      systemPayload: {
        info: { compressionStatus: 1 },
        contextPrefixLength: 1,
        compressedHistory: [
          { role: 'user', parts: [{ text: 'startup context' }] },
          {
            role: 'user',
            parts: [
              {
                text: 'Summary body.\n\nResume the prior task using the summary above. Continue from the last in-flight step.',
              },
            ],
          },
          { role: 'model', parts: [{ text: 'Got it.' }] },
        ],
      },
    };
    await appendFile(file, `${JSON.stringify(record)}\n`);
    expect(monitor?.poll()).toEqual([{ summary: 'Summary body.' }]);
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });

  it('returns a marker-only observation when no summary is recognizable', async () => {
    const home = await tempHome('qwen');
    const chats = join(home, 'projects', '-work-demo', 'chats');
    await mkdir(chats, { recursive: true });
    const file = join(chats, 'qwen-1.jsonl');
    await writeFile(file, `${JSON.stringify({ sessionId: 'qwen-1' })}\n`);
    const monitor = createCompactionMonitor(
      context('qwen', 'qwen-1', '/work/demo', { QWEN_HOME: home }),
    );
    await appendFile(
      file,
      `${JSON.stringify({ type: 'system', subtype: 'chat_compression', systemPayload: {} })}\n`,
    );
    expect(monitor?.poll()).toEqual([{}]);
    monitor?.dispose();
  });

  it('returns nothing when the chat file is missing', () => {
    const monitor = createCompactionMonitor(
      context('qwen', 'missing', '/work/demo', { QWEN_HOME: '/nonexistent-agentgo-home' }),
    );
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });
});

describe('Kimi compaction monitor', () => {
  it('reads context.apply_compaction records from the main agent wire log', async () => {
    const home = await tempHome('kimi');
    const dir = join(home, 'sessions', 'ws-1', 'kimi-1', 'agents', 'main');
    await mkdir(dir, { recursive: true });
    const file = join(dir, 'wire.jsonl');
    await writeFile(file, `${JSON.stringify({ type: 'turn.prompt' })}\n`);
    const monitor = createCompactionMonitor(
      context('kimi', 'kimi-1', '/work/demo', { KIMI_CODE_HOME: home }),
    );
    expect(monitor?.poll()).toEqual([]);

    await appendFile(
      file,
      `${JSON.stringify({ type: 'context.apply_compaction', summary: 'Kimi summary', compactedCount: 4 })}\n${JSON.stringify(
        {
          type: 'context.apply_compaction',
          contextSummary: { content: [{ type: 'text', text: 'Second summary' }] },
        },
      )}\n`,
    );
    expect(monitor?.poll()).toEqual([{ summary: 'Kimi summary' }, { summary: 'Second summary' }]);
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });

  it('returns nothing when the wire log is absent', () => {
    const monitor = createCompactionMonitor(
      context('kimi', 'kimi-1', '/work/demo', { KIMI_CODE_HOME: '/nonexistent-agentgo-home' }),
    );
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });
});

describe('opencode compaction monitor', () => {
  function createDb(path: string): DatabaseSync {
    const db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    `);
    return db;
  }

  it('reads new compaction messages and their text parts from sqlite', async () => {
    const dataHome = await tempHome('opencode');
    const root = join(dataHome, 'opencode');
    await mkdir(root, { recursive: true });
    const db = createDb(join(root, 'opencode.db'));
    db.prepare(
      'INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)',
    ).run('m-1', 'open-1', 1, 1, JSON.stringify({ id: 'm-1', role: 'assistant', mode: 'build' }));
    const monitor = createCompactionMonitor(
      context('opencode', 'open-1', '/work/demo', { XDG_DATA_HOME: dataHome }),
    );
    expect(monitor?.poll()).toEqual([]);

    db.prepare(
      'INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)',
    ).run(
      'm-2',
      'open-1',
      2,
      2,
      JSON.stringify({
        id: 'm-2',
        role: 'assistant',
        mode: 'compaction',
        summary: true,
        time: { created: 2, completed: 3 },
      }),
    );
    db.prepare(
      'INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      'p-1',
      'm-2',
      'open-1',
      2,
      2,
      JSON.stringify({ type: 'text', text: 'opencode summary' }),
    );
    db.close();
    expect(monitor?.poll()).toEqual([{ summary: 'opencode summary' }]);
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });

  it('falls back to the legacy JSON storage', async () => {
    const dataHome = await tempHome('opencode');
    const root = join(dataHome, 'opencode', 'storage');
    const messageDir = join(root, 'message', 'open-2');
    const partDir = join(root, 'part', 'm-compact');
    await mkdir(messageDir, { recursive: true });
    await mkdir(partDir, { recursive: true });
    const monitor = createCompactionMonitor(
      context('opencode', 'open-2', '/work/demo', { XDG_DATA_HOME: dataHome }),
    );
    await writeFile(
      join(messageDir, 'm-compact.json'),
      JSON.stringify({ id: 'm-compact', role: 'assistant', mode: 'compaction', summary: true }),
    );
    await writeFile(
      join(partDir, 'p.json'),
      JSON.stringify({ type: 'text', text: 'legacy summary' }),
    );
    expect(monitor?.poll()).toEqual([{ summary: 'legacy summary' }]);
    monitor?.dispose();
  });
});

describe('DeepSeek Harness compaction monitor', () => {
  async function writeSession(path: string, lines: readonly string[]): Promise<void> {
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, zstdCompressSync(Buffer.from(`${lines.join('\n')}\n`)));
  }

  it('detects new compaction/summary events and extracts text blocks', async () => {
    const home = await tempHome('dsh');
    const file = join(home, 'sessions', 'proj', 'dsh-1', 'session.v4.jsonl.zstd');
    const header = JSON.stringify({ type: 'session', id: 'dsh-1' });
    await writeSession(file, [header]);
    const monitor = createCompactionMonitor(
      context('deepseek', 'dsh-1', '/work/demo', { DSH_HOME: home }),
    );
    expect(monitor?.poll()).toEqual([]);
    await writeSession(file, [
      header,
      JSON.stringify({
        type: 'compaction/summary',
        data: { summary: [{ type: 'text', text: 'DSH summary' }] },
      }),
    ]);
    expect(monitor?.poll()).toEqual([{ summary: 'DSH summary' }]);
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });

  it('returns nothing when the session file is absent', () => {
    const monitor = createCompactionMonitor(
      context('deepseek', 'dsh-1', '/work/demo', { DSH_HOME: '/nonexistent-agentgo-home' }),
    );
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });
});

describe('Gemini compaction monitor', () => {
  const cwd = '/work/demo';

  function chatPath(home: string, sessionId: string): string {
    const hash = createHash('sha256').update(cwd).digest('hex');
    return join(home, '.gemini', 'tmp', hash, 'chats', `session-1-${sessionId}.jsonl`);
  }

  it('detects a new state snapshot summary message', async () => {
    const home = await tempHome('gemini');
    const file = chatPath(home, 'gem-1');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(
      file,
      `${JSON.stringify({ sessionId: 'gem-1' })}\n${JSON.stringify({ type: 'user', id: 'u-1', content: 'hi' })}\n`,
    );
    const monitor = createCompactionMonitor(
      context('gemini', 'gem-1', cwd, { GEMINI_CLI_HOME: home }),
    );
    expect(monitor?.poll()).toEqual([]);
    await appendFile(
      file,
      `${JSON.stringify({ type: 'user', id: 'u-sum', content: [{ text: '<state_snapshot>Gemini summary</state_snapshot>' }] })}\n${JSON.stringify({ type: 'gemini', id: 'g-ack', content: 'Got it.' })}\n${JSON.stringify({ $patch: { removeIds: ['u-1'] } })}\n`,
    );
    expect(monitor?.poll()).toEqual([{ summary: '<state_snapshot>Gemini summary</state_snapshot>' }]);
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });

  it('ignores existing summaries present at snapshot time', async () => {
    const home = await tempHome('gemini');
    const file = chatPath(home, 'gem-2');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(
      file,
      `${JSON.stringify({ sessionId: 'gem-2' })}\n${JSON.stringify({ type: 'user', id: 'u-sum', content: '<state_snapshot>old</state_snapshot>' })}\n`,
    );
    const monitor = createCompactionMonitor(
      context('gemini', 'gem-2', cwd, { GEMINI_CLI_HOME: home }),
    );
    expect(monitor?.poll()).toEqual([]);
    monitor?.dispose();
  });
});
