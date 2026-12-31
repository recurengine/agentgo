import { afterEach, describe, expect, it } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle } from '../testing/projection.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon();
  daemons.push(instance);
  return instance;
}

async function sessionWithEvents(
  testDaemon: TestDaemon,
): Promise<{ sessionId: string; seqs: bigint[] }> {
  const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
  const sessionId = created.session?.id;
  expect(sessionId).toBeDefined();
  if (sessionId === undefined) throw new Error('session missing');
  await testDaemon.client.startTurn({
    sessionId,
    clientTurnId: 'pagination-1',
    input: 'hello',
  });
  await waitForIdle(testDaemon, sessionId);
  const page = await testDaemon.client.listSessionEvents({
    sessionId,
    afterSeq: 0n,
    limit: 1_000,
  });
  return { sessionId, seqs: page.events.map((event) => event.seq) };
}

describe('[events/transcript-pagination-before] RPC 反向分页', () => {
  it('返回游标之前的最新一页并保持升序', async () => {
    const testDaemon = await daemon();
    const { sessionId, seqs } = await sessionWithEvents(testDaemon);
    expect(seqs.length).toBeGreaterThan(2);
    const cursor = seqs[Math.floor(seqs.length / 2)]!;
    const page = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      beforeSeq: cursor,
      limit: 2,
    });
    expect(page.events.length).toBeGreaterThan(0);
    expect(page.events.length).toBeLessThanOrEqual(2);
    expect(page.events.every((event) => event.seq < cursor)).toBe(true);
    expect(page.events.map((event) => event.seq)).toEqual(
      [...page.events.map((event) => event.seq)].sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0,
      ),
    );
    expect(page.firstSeq).toBe(seqs[0]);
    expect(page.lastSeq).toBe(seqs[seqs.length - 1]);
  });

  it('before_seq 优先于 after_seq', async () => {
    const testDaemon = await daemon();
    const { sessionId, seqs } = await sessionWithEvents(testDaemon);
    const cursor = seqs[seqs.length - 1]! + 1n;
    const page = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: seqs[seqs.length - 1]!,
      beforeSeq: cursor,
      limit: 10,
    });
    expect(page.events.every((event) => event.seq < cursor)).toBe(true);
    expect(page.events.map((event) => event.seq)).toEqual(seqs);
  });
});

describe('[events/transcript-pagination-first-seq] RPC 最早游标与空页', () => {
  it('游标不晚于最早事件时返回空页，firstSeq 为最早事件', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('session missing');
    const all = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 100,
    });
    expect(all.events.length).toBeGreaterThan(0);
    expect(all.firstSeq).toBe(all.events[0]?.seq);
    const page = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      beforeSeq: all.firstSeq,
      limit: 10,
    });
    expect(page.events).toEqual([]);
    expect(page.firstSeq).toBe(all.firstSeq);
    expect(page.lastSeq).toBe(all.lastSeq);
  });

  it('未知会话返回 not_found', async () => {
    const testDaemon = await daemon();
    let error: unknown;
    try {
      await testDaemon.client.listSessionEvents({
        sessionId: '999999',
        afterSeq: 0n,
        beforeSeq: 10n,
        limit: 10,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.NOT_FOUND);
  });
});
