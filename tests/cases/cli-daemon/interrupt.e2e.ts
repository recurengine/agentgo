import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import {
  openEventStream,
  readSessionEvents,
  startDaemon,
  userTexts,
  waitFor,
  type DaemonProcess,
} from '../../harness/index.js';

const daemons: DaemonProcess[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function setup(scenario: string): Promise<DaemonProcess> {
  const daemon = await startDaemon({ scenario });
  daemons.push(daemon);
  onTestFailed(async () => {
    await daemon.capture();
  });
  return daemon;
}

async function sessionIdFor(daemon: DaemonProcess): Promise<string> {
  const created = await daemon.client.createSession({ agentId: 'fake-agent' });
  const sessionId = created.session?.id;
  expect(sessionId).toBeDefined();
  if (sessionId === undefined) throw new Error('session not created');
  return sessionId;
}

describe('[session-chat/interrupt-turn] 中断进行中的 turn', () => {
  it('running 中中断后 turn 取消、会话回到 completed', async () => {
    const daemon = await setup('slow');
    const sessionId = await sessionIdFor(daemon);
    const stream = openEventStream(daemon.client, sessionId);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'interrupt-running',
      input: 'slow turn',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.started'));
    await daemon.client.interruptTurn({ sessionId });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.canceled'));
    await stream.done;
    await stream.run;

    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
    expect(loaded.session?.title).toBe('slow turn');
    const durable = await readSessionEvents(daemon.client, sessionId);
    expect(userTexts(durable)).toEqual(['slow turn']);
    expect(durable.some((event) => event.type === 'turn.canceled')).toBe(true);
    expect(durable.some((event) => event.type === 'turn.completed')).toBe(false);
  });

  it('pending 等待权限时中断后 turn 取消', async () => {
    const daemon = await setup('permission');
    const sessionId = await sessionIdFor(daemon);
    const stream = openEventStream(daemon.client, sessionId);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'interrupt-pending',
      input: 'need permission',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'permission.requested'));
    await daemon.client.interruptTurn({ sessionId });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.canceled'));
    await stream.done;
    await stream.run;

    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
  });
});
