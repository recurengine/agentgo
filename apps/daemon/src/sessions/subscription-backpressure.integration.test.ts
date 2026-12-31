import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle } from '../testing/projection.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function start(scenario: string, env?: Record<string, string>): Promise<TestDaemon> {
  const daemon = await startTestDaemon({ scenario, ...(env === undefined ? {} : { env }) });
  daemons.push(daemon);
  return daemon;
}

async function createSession(daemon: TestDaemon): Promise<string> {
  const created = await daemon.client.createSession({ agentId: 'fake-agent' });
  const sessionId = created.session?.id;
  if (sessionId === undefined) throw new Error('createSession returned no id');
  return sessionId;
}

async function runTurn(daemon: TestDaemon, sessionId: string, id: string): Promise<void> {
  await daemon.client.startTurn({ sessionId, clientTurnId: id, input: id });
  await waitForIdle(daemon, sessionId);
}

describe('[events/durable-subscription-cursor] durable 订阅按游标读取', () => {
  it('暂停消费后仍能从存储补齐期间的新事件', async () => {
    const daemon = await start('happy');
    const sessionId = await createSession(daemon);
    await runTurn(daemon, sessionId, 'turn-1');

    const stream = daemon.handle.manager.subscribe(sessionId, 0);
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);

    await runTurn(daemon, sessionId, 'turn-2');
    await runTurn(daemon, sessionId, 'turn-3');

    const expected = daemon.handle.manager
      .listEvents(sessionId, { afterSeq: 0, limit: 10_000 })
      .events.map((event) => event.seq);
    const received = [first.value.seq];
    while (received.length < expected.length) {
      const next = await iterator.next();
      if (next.done === true) break;
      received.push(next.value.seq);
    }
    await iterator.return?.();

    expect(received).toEqual(expected);
  });
});

describe('[events/live-subscription-bounded] live 订阅有界', () => {
  it('慢消费者积压超过字节上限后断开订阅', async () => {
    const daemon = await start('stress', {
      FAKE_AGENT_STRESS_ITEMS: '40',
      FAKE_AGENT_STRESS_TEXT_BYTES: '0',
      FAKE_AGENT_STRESS_TOOL_BYTES: String(256 * 1024),
    });
    const sessionId = await createSession(daemon);

    const stream = daemon.handle.manager.subscribeLive(sessionId);
    const iterator = stream[Symbol.asyncIterator]();
    const first = iterator.next();
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'stress-1',
      input: 'stress',
    });
    const received = await first;
    expect(received.done).toBe(false);

    await waitForIdle(daemon, sessionId);
    await expect(iterator.next()).rejects.toThrow('live subscription fell behind');
  });
});
