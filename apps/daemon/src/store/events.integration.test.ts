import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeDatabase, EventRepository, openDatabaseAt } from './index.js';
import type { AppendLineInput } from './index.js';

const dirs: string[] = [];

async function tempDb() {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-events-'));
  dirs.push(dir);
  const db = openDatabaseAt(join(dir, 'state.db'));
  return { db };
}

function line(overrides: Partial<AppendLineInput> = {}): AppendLineInput {
  return {
    sessionId: '1',
    nativeSessionId: 'native-1',
    provider: 'anthropic',
    entry: {
      type: 'assistant',
      uuid: 'line-1',
      parentUuid: null,
      timestamp: '2026-11-19T00:00:00.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
    },
    createdAt: 1,
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[events/cursor-monotonic] 事件 append-only 与游标', () => {
  it('追加事件获得严格递增的 seq', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const first = events.appendDaemonEvent({
      sessionId: '1',
      type: 'session.created',
      payload: { id: '1' },
      createdAt: 1,
    });
    const second = events.appendDaemonEvent({
      sessionId: '1',
      type: 'turn.started',
      payload: { turnId: '1' },
      createdAt: 2,
    });
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(events.lastSeq('1')).toBe(second.seq);
    closeDatabase(db);
  });

  it('[events/last-seq-batch] 批量最新游标使用字符串会话键', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const first = events.appendDaemonEvent({
      sessionId: '1',
      type: 'session.created',
      payload: { id: '1' },
      createdAt: 1,
    });
    const other = events.appendDaemonEvent({
      sessionId: '2',
      type: 'session.created',
      payload: { id: '2' },
      createdAt: 2,
    });
    const second = events.appendDaemonEvent({
      sessionId: '1',
      type: 'turn.started',
      payload: { turnId: '1' },
      createdAt: 3,
    });
    const map = events.lastSeqFor(['1', '2']);
    expect(map.get('1')).toBe(second.seq);
    expect(map.get('2')).toBe(other.seq);
    expect(map.get('1')).toBeGreaterThan(first.seq);
    expect(events.lastSeqFor([]).size).toBe(0);
    closeDatabase(db);
  });

  it('按游标读取只返回之后的事件，顺序稳定', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    for (let i = 0; i < 5; i += 1) {
      events.appendDaemonEvent({
        sessionId: i < 3 ? '1' : '2',
        type: 'test',
        payload: { i },
        createdAt: i,
      });
    }
    const s1 = events.readAfter('1', 0);
    expect(s1.map((event) => event.seq)).toEqual([...s1.map((event) => event.seq)].sort((a, b) => a - b));
    expect(s1).toHaveLength(3);
    const after = events.readAfter('1', s1[0]?.seq ?? 0);
    expect(after).toHaveLength(2);
    expect(events.readAfter('2', 0)).toHaveLength(2);
    closeDatabase(db);
  });

  it('按反向游标读取游标之前的最新一页，并返回最早游标', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const appended = Array.from({ length: 5 }, (_, i) =>
      events.appendDaemonEvent({ sessionId: '1', type: 'test', payload: { i }, createdAt: i }),
    );
    const seqs = appended.map((event) => event.seq);
    const page = events.readBefore('1', seqs[3]!, 2);
    expect(page.map((event) => event.seq)).toEqual([seqs[1], seqs[2]]);
    expect(events.readBefore('1', seqs[0]!, 5)).toEqual([]);
    expect(events.firstSeq('1')).toBe(seqs[0]);
    expect(events.firstSeq('missing')).toBe(0);
    expect(events.readBefore('1', Number.MAX_SAFE_INTEGER, 10)).toHaveLength(5);
    closeDatabase(db);
  });

  it('空会话的最早游标为 0', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    expect(events.firstSeq('1')).toBe(0);
    expect(events.readBefore('1', 100, 10)).toEqual([]);
    closeDatabase(db);
  });

  it('事件 payload 可 JSON 往返，且不被后续事件修改', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const payload = { nested: { value: 1 } };
    const first = events.appendDaemonEvent({ sessionId: '1', type: 'test', payload, createdAt: 1 });
    payload.nested.value = 2;
    const reread = events.readAfter('1', 0)[0];
    expect(first.payload).toEqual({ nested: { value: 1 } });
    expect(reread?.payload).toEqual({ nested: { value: 1 } });
    closeDatabase(db);
  });
});

describe('[events/line-row-per-jsonl] 一行 JSONL 对应一行记录', () => {
  it('原样保存行 JSON 与行信封', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const entry = line().entry;
    const [envelope] = events.appendLines([line()]);
    expect(envelope?.rowKind).toBe('line');
    expect(envelope?.type).toBe('assistant');
    expect(envelope?.uuid).toBe('line-1');
    expect(envelope?.nativeSessionId).toBe('native-1');
    expect(envelope?.timestamp).toBe('2026-11-19T00:00:00.000Z');
    expect(envelope?.payload).toEqual(entry);
    const reread = events.readAfter('1', 0);
    expect(reread[0]?.payload).toEqual(JSON.parse(JSON.stringify(entry)));
    closeDatabase(db);
  });

  it('同一 uuid 幂等，仅首次插入返回信封', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const first = events.appendLines([line(), line({ entry: { type: 'user', uuid: 'u-1' } })]);
    const second = events.appendLines([
      line(),
      line({ entry: { type: 'assistant', uuid: 'line-2' } }),
    ]);
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(1);
    expect(events.readAfter('1', 0)).toHaveLength(3);
    closeDatabase(db);
  });

  it('无 uuid 的行按契约不去重', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const noUuid = line({ entry: { type: 'system', subtype: 'compact_boundary' } });
    events.appendLines([noUuid]);
    events.appendLines([noUuid]);
    expect(events.readAfter('1', 0)).toHaveLength(2);
    closeDatabase(db);
  });
});

describe('[events/line-uuid-lookup] 主链行 UUID 查询', () => {
  it('只命中 nativeSessionId/subpath 为空的主链行', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    events.appendLines([
      line({ nativeSessionId: '', entry: { type: 'user', uuid: 'accepted-1' } }),
      line({ nativeSessionId: 'native-1', entry: { type: 'assistant', uuid: 'native-1' } }),
      line({
        nativeSessionId: '',
        subpath: 'subagents/agent-1',
        entry: { type: 'user', uuid: 'side-1' },
      }),
    ]);
    expect(events.hasLineUuid('1', 'accepted-1')).toBe(true);
    expect(events.hasLineUuid('1', 'native-1')).toBe(false);
    expect(events.hasLineUuid('1', 'side-1')).toBe(false);
    expect(events.hasLineUuid('1', 'missing')).toBe(false);
    closeDatabase(db);
  });
});

describe('[events/daemon-rows-mixed] 混合行共享游标', () => {
  it('line 与 daemon 行在同一单调序列中', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const daemon = events.appendDaemonEvent({
      sessionId: '1',
      type: 'turn.started',
      payload: { turnId: '1' },
      createdAt: 1,
    });
    const [firstLine] = events.appendLines([line({ turnId: '1' })]);
    const [secondLine] = events.appendLines([
      line({ turnId: '1', entry: { type: 'user', uuid: 'u-1' } }),
    ]);
    expect(daemon.rowKind).toBe('daemon');
    expect(firstLine?.rowKind).toBe('line');
    expect((firstLine?.seq ?? 0) > daemon.seq).toBe(true);
    expect((secondLine?.seq ?? 0) > (firstLine?.seq ?? 0)).toBe(true);
    expect(daemon.uuid).toBeUndefined();
    closeDatabase(db);
  });

  it('readAfter 支持 limit 分页且不截断内容', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    events.appendLines(
      Array.from({ length: 5 }, (_, index) =>
        line({ entry: { type: 'assistant', uuid: `line-${index}`, index } }),
      ),
    );
    const page = events.readAfter('1', 0, 2);
    expect(page).toHaveLength(2);
    expect(page[1]?.payload).toMatchObject({ index: 1 });
    closeDatabase(db);
  });

  it('[events/page-byte-budget] 前向分页按字节预算截断并保持连续', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const appended = [
      { text: 'a'.repeat(60) },
      { text: 'b'.repeat(60) },
      { text: 'x'.repeat(400) },
      { text: 'c'.repeat(60) },
      { text: 'd'.repeat(60) },
    ].map((payload, index) =>
      events.appendDaemonEvent({
        sessionId: '1',
        type: 'test',
        payload,
        createdAt: index,
      }),
    );
    const expected = appended.map((event) => event.seq);
    const first = events.readAfter('1', 0, 10, 200);
    expect(first.map((event) => event.seq)).toEqual(expected.slice(0, 2));
    const second = events.readAfter('1', first.at(-1)!.seq, 10, 200);
    expect(second.map((event) => event.seq)).toEqual([expected[2]]);
    const third = events.readAfter('1', second.at(-1)!.seq, 10, 200);
    expect(third.map((event) => event.seq)).toEqual(expected.slice(3));

    const collected: number[] = [];
    let cursor = 0;
    for (;;) {
      const page = events.readAfter('1', cursor, 10, 200);
      if (page.length === 0) break;
      collected.push(...page.map((event) => event.seq));
      cursor = page.at(-1)!.seq;
    }
    expect(collected).toEqual(expected);
    closeDatabase(db);
  });

  it('[events/page-byte-budget-before] 反向分页保留最新连续片段且超大单条单独返回', async () => {
    const { db } = await tempDb();
    const events = new EventRepository(db);
    const appended = [
      { text: 'a'.repeat(60) },
      { text: 'b'.repeat(60) },
      { text: 'x'.repeat(400) },
      { text: 'c'.repeat(60) },
      { text: 'd'.repeat(60) },
    ].map((payload, index) =>
      events.appendDaemonEvent({
        sessionId: '1',
        type: 'test',
        payload,
        createdAt: index,
      }),
    );
    const expected = appended.map((event) => event.seq);
    const newest = events.readBefore('1', Number.MAX_SAFE_INTEGER, 10, 200);
    expect(newest.map((event) => event.seq)).toEqual(expected.slice(3));
    const huge = events.readBefore('1', newest[0]!.seq, 10, 200);
    expect(huge.map((event) => event.seq)).toEqual([expected[2]]);
    const oldest = events.readBefore('1', huge[0]!.seq, 10, 200);
    expect(oldest.map((event) => event.seq)).toEqual(expected.slice(0, 2));

    const collected: number[] = [];
    let before = Number.MAX_SAFE_INTEGER;
    for (;;) {
      const page = events.readBefore('1', before, 10, 200);
      if (page.length === 0) break;
      collected.unshift(...page.map((event) => event.seq));
      before = page[0]!.seq;
    }
    expect(collected).toEqual(expected);
    closeDatabase(db);
  });
});
