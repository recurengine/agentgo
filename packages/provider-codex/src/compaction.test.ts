import { appendFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createCodexCompactionWatcher,
  findCodexRolloutPath,
  markCodexRollout,
  readCodexCompactionSummary,
} from './compaction.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempCodexHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-codex-compaction-'));
  dirs.push(dir);
  return dir;
}

function compacted(message: string): string {
  return JSON.stringify({
    timestamp: '2026-01-01T00:00:00.000Z',
    type: 'compacted',
    payload: { message, replacement_history: [{ type: 'message', role: 'user', content: [] }] },
  });
}

async function createRollout(
  codexHome: string,
  threadId: string,
  lines: readonly string[],
): Promise<string> {
  const dir = join(codexHome, 'sessions', '2026', '01', '01');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `rollout-2026-01-01T00-00-00-${threadId}.jsonl`);
  await appendFile(path, `${lines.join('\n')}\n`);
  return path;
}

describe('codex compaction rollout reader', () => {
  it('locates the rollout file by thread id suffix', async () => {
    const codexHome = await tempCodexHome();
    const path = await createRollout(codexHome, 'thread-1', [
      JSON.stringify({ type: 'session_meta', payload: { id: 'thread-1' } }),
    ]);
    expect(findCodexRolloutPath(codexHome, 'thread-1')).toBe(path);
    expect(findCodexRolloutPath(codexHome, 'thread-2')).toBeNull();
  });

  it('reads the summary appended after the mark, ignoring older compactions', async () => {
    const codexHome = await tempCodexHome();
    const path = await createRollout(codexHome, 'thread-1', [compacted('old summary')]);
    const mark = markCodexRollout(codexHome, 'thread-1');
    expect(mark.path).toBe(path);
    expect(readCodexCompactionSummary(mark)).toBeUndefined();

    await appendFile(
      path,
      `${JSON.stringify({ type: 'response_item', payload: { type: 'message' } })}\n${compacted('new summary')}\n`,
    );
    expect(readCodexCompactionSummary(mark)).toBe('new summary');
  });

  it('returns the last compaction in the appended range', async () => {
    const codexHome = await tempCodexHome();
    const path = await createRollout(codexHome, 'thread-1', []);
    const mark = markCodexRollout(codexHome, 'thread-1');
    await appendFile(path, `${compacted('first')}\n${compacted('second')}\n`);
    expect(readCodexCompactionSummary(mark)).toBe('second');
  });

  it('tolerates malformed, unrelated, and empty records', async () => {
    const codexHome = await tempCodexHome();
    const path = await createRollout(codexHome, 'thread-1', []);
    const mark = markCodexRollout(codexHome, 'thread-1');
    await appendFile(
      path,
      [
        '{not valid json',
        JSON.stringify({ type: 'response_item', payload: { type: 'message' } }),
        compacted('   '),
        compacted('valid summary'),
        '',
      ].join('\n'),
    );
    expect(readCodexCompactionSummary(mark)).toBe('valid summary');
  });

  it('finds a rollout created after the mark', async () => {
    const codexHome = await tempCodexHome();
    const mark = markCodexRollout(codexHome, 'thread-late');
    expect(mark.path).toBeNull();
    await createRollout(codexHome, 'thread-late', [compacted('late summary')]);
    expect(readCodexCompactionSummary(mark)).toBe('late summary');
  });

  it('returns undefined when nothing was appended', async () => {
    const codexHome = await tempCodexHome();
    await createRollout(codexHome, 'thread-1', [compacted('old')]);
    const mark = markCodexRollout(codexHome, 'thread-1');
    expect(readCodexCompactionSummary(mark)).toBeUndefined();
  });

  it('returns undefined for a missing codex home', async () => {
    const codexHome = join(await tempCodexHome(), 'does-not-exist');
    const mark = markCodexRollout(codexHome, 'thread-1');
    expect(mark.path).toBeNull();
    expect(readCodexCompactionSummary(mark)).toBeUndefined();
  });
});

describe('codex compaction rollout watcher', () => {
  it('emits each compacted record exactly once across polls', async () => {
    const codexHome = await tempCodexHome();
    const path = await createRollout(codexHome, 'thread-1', [compacted('old')]);
    const watcher = createCodexCompactionWatcher({ codexHome, threadId: 'thread-1' });
    expect(watcher.poll()).toEqual([]);
    await appendFile(path, `${compacted('first')}\n`);
    expect(watcher.poll()).toEqual([{ summary: 'first' }]);
    expect(watcher.poll()).toEqual([]);
    await appendFile(path, `${compacted('second')}\n${compacted('   ')}\n`);
    expect(watcher.poll()).toEqual([{ summary: 'second' }, {}]);
    watcher.dispose();
    expect(watcher.poll()).toEqual([]);
  });

  it('waits for a complete line before parsing it', async () => {
    const codexHome = await tempCodexHome();
    const path = await createRollout(codexHome, 'thread-1', []);
    const watcher = createCodexCompactionWatcher({ codexHome, threadId: 'thread-1' });
    const line = compacted('late summary');
    await appendFile(path, line.slice(0, 20));
    expect(watcher.poll()).toEqual([]);
    await appendFile(path, `${line.slice(20)}\n`);
    expect(watcher.poll()).toEqual([{ summary: 'late summary' }]);
    watcher.dispose();
  });

  it('finds a rollout created after the watcher started', async () => {
    const codexHome = await tempCodexHome();
    const watcher = createCodexCompactionWatcher({ codexHome, threadId: 'thread-late' });
    expect(watcher.poll()).toEqual([]);
    await createRollout(codexHome, 'thread-late', [compacted('late summary')]);
    expect(watcher.poll()).toEqual([{ summary: 'late summary' }]);
    watcher.dispose();
  });
});
