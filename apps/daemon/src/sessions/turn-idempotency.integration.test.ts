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

async function daemon(scenario: string): Promise<TestDaemon> {
  const instance = await startTestDaemon(scenario);
  daemons.push(instance);
  return instance;
}

describe('[session-chat/duplicate-client-turn-id] clientTurnId 幂等', () => {
  it('相同 clientTurnId 返回同一 turn，不同 clientTurnId 在运行中被拒绝', async () => {
    const testDaemon = await daemon('slow');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const first = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'same-client-turn',
      input: 'slow',
    });
    const acceptedAt = (await testDaemon.client.getSession({ sessionId })).session
      ?.lastUserMessageAt;
    expect(acceptedAt).toBe(first.turn?.createdAt);

    const duplicate = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'same-client-turn',
      input: 'slow',
    });
    expect(duplicate.turn?.id).toBe(first.turn?.id);
    expect((await testDaemon.client.getSession({ sessionId })).session?.lastUserMessageAt).toBe(
      acceptedAt,
    );

    let error: unknown;
    try {
      await testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'different-client-turn',
        input: 'slow',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    expect((await testDaemon.client.getSession({ sessionId })).session?.lastUserMessageAt).toBe(
      acceptedAt,
    );

    await testDaemon.client.interruptTurn({ sessionId });
    await waitForIdle(testDaemon, sessionId);
  });
});

describe('[session-chat/concurrent-start-rejected] 并发启动原子性', () => {
  it('并发不同 clientTurnId 恰好一个成功', async () => {
    const testDaemon = await daemon('slow');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const results = await Promise.allSettled([
      testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'concurrent-a',
        input: 'slow',
      }),
      testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'concurrent-b',
        input: 'slow',
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0]?.status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(ConnectError);
      expect(daemonBusinessCode(rejected[0].reason)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    }
    const events = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 500,
    });
    expect(events.events.filter((event) => event.type === 'turn.started')).toHaveLength(1);

    await testDaemon.client.interruptTurn({ sessionId });
    await waitForIdle(testDaemon, sessionId);
  });

  it('并发相同 clientTurnId 返回同一 turn 且只执行一次', async () => {
    const testDaemon = await daemon('slow');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const [first, second] = await Promise.all([
      testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'concurrent-same',
        input: 'slow',
      }),
      testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'concurrent-same',
        input: 'slow',
      }),
    ]);
    expect(first.turn?.id).toBeDefined();
    expect(second.turn?.id).toBe(first.turn?.id);
    const events = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 500,
    });
    expect(events.events.filter((event) => event.type === 'turn.started')).toHaveLength(1);

    await testDaemon.client.interruptTurn({ sessionId });
    await waitForIdle(testDaemon, sessionId);
  });
});
