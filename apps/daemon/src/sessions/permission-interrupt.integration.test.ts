import { afterEach, describe, expect, it } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import { openEventStream, payloadOf, waitFor } from '../../../../tests/harness/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon({ scenario: 'permission' });
  daemons.push(instance);
  return instance;
}

describe('[session-chat/interrupt-turn] 中断等待权限的 turn', () => {
  it('中断时发出 permission.resolved(canceled) 并取消 turn', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) throw new Error('session not created');

    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'interrupt-pending-permission',
      input: 'need permission',
    });
    const requested = await waitFor(() =>
      stream.events.find((event) => event.type === 'permission.requested'),
    );
    const requestPayload = payloadOf(requested);

    await testDaemon.client.interruptTurn({ sessionId });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.canceled'));
    await stream.done;
    await stream.run;

    const resolvedEvents = stream.events.filter((event) => event.type === 'permission.resolved');
    expect(resolvedEvents).toHaveLength(1);
    expect(payloadOf(resolvedEvents[0]!)).toEqual({
      permissionId: requestPayload.permissionId,
      allow: false,
      canceled: true,
    });
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
  });
});
