import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

interface Summary {
  running: number;
  pending: number;
}

function streamSummary(
  daemon: TestDaemon,
  signal: AbortSignal,
): AsyncIterator<{ running: number; pending: number }> {
  return daemon.client.watchSessionSummary({}, { signal })[Symbol.asyncIterator]();
}

async function nextSummary(
  iterator: AsyncIterator<{ running: number; pending: number }>,
): Promise<Summary> {
  const result = await Promise.race([
    iterator.next(),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('timed out waiting for session summary')), 2_000);
    }),
  ]);
  if (result.done === true) throw new Error('summary stream ended');
  return { running: result.value.running, pending: result.value.pending };
}

async function createSession(daemon: TestDaemon): Promise<string> {
  const created = await daemon.client.createSession({ agentId: 'fake-agent' });
  const id = created.session?.id;
  if (id === undefined) throw new Error('session was not created');
  return id;
}

function setStatus(daemon: TestDaemon, sessionId: string, status: string): void {
  daemon.handle.db.prepare('UPDATE session SET status = ? WHERE id = ?').run(status, BigInt(sessionId));
}

describe('[desktop-shell/tray-status] WatchSessionSummary', () => {
  it('立即发送快照，状态变化时推送并忽略与数量无关的更新', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const controller = new AbortController();
    const iterator = streamSummary(daemon, controller.signal);

    expect(await nextSummary(iterator)).toEqual({ running: 0, pending: 0 });

    const running = await createSession(daemon);
    const pending = await createSession(daemon);
    setStatus(daemon, running, 'running');
    setStatus(daemon, pending, 'pending');
    await daemon.client.setSessionTitle({ sessionId: running, title: 'renamed' });
    expect(await nextSummary(iterator)).toEqual({ running: 1, pending: 1 });

    // 改标题不改变数量；下一个收到的必须是之后真正变化的汇总，而不是一次重复推送。
    await daemon.client.setSessionTitle({ sessionId: pending, title: 'another title' });
    setStatus(daemon, running, 'ended');
    await daemon.client.setSessionTitle({ sessionId: running, title: 'ended' });
    expect(await nextSummary(iterator)).toEqual({ running: 0, pending: 1 });

    controller.abort();
    await expect(iterator.next()).rejects.toThrow();
  });

  it('支持多个订阅者，断流后释放监听', async () => {
    const daemon = await startTestDaemon('happy');
    daemons.push(daemon);
    const first = new AbortController();
    const second = new AbortController();
    const a = streamSummary(daemon, first.signal);
    const b = streamSummary(daemon, second.signal);
    expect(await nextSummary(a)).toEqual({ running: 0, pending: 0 });
    expect(await nextSummary(b)).toEqual({ running: 0, pending: 0 });

    const session = await createSession(daemon);
    setStatus(daemon, session, 'pending');
    await daemon.client.setSessionTitle({ sessionId: session, title: 'waiting' });
    expect(await nextSummary(a)).toEqual({ running: 0, pending: 1 });
    expect(await nextSummary(b)).toEqual({ running: 0, pending: 1 });

    first.abort();
    await expect(a.next()).rejects.toThrow();
    setStatus(daemon, session, 'running');
    await daemon.client.setSessionTitle({ sessionId: session, title: 'running' });
    expect(await nextSummary(b)).toEqual({ running: 1, pending: 0 });
    second.abort();
    await expect(b.next()).rejects.toThrow();
  });
});
