import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import { daemonError } from '@agentgo/client/errors';
import { DaemonErrorCode, SessionStatus } from '@agentgo/proto/daemon';
import {
  collectEventsUntil,
  openEventStream,
  payloadOf,
  projectedTranscript,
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

async function expectSwitchRejected(daemon: DaemonProcess, sessionId: string): Promise<void> {
  let error: unknown;
  try {
    await daemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' });
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ConnectError);
  expect(daemonError(error)?.code).toBe(DaemonErrorCode.FAILED_PRECONDITION);
}

describe('[session-chat/running-turn-blocks-agent-switch] 运行中禁止切换 Agent', () => {
  it('running 中拒绝，completed 后允许并保留历史', async () => {
    const daemon = await setup('slow');
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const stream = openEventStream(daemon.client, sessionId);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'switch-running',
      input: 'slow turn',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.started'));
    await expectSwitchRejected(daemon, sessionId);
    await daemon.client.interruptTurn({ sessionId });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.canceled'));
    await stream.done;
    await stream.run;

    const switched = await daemon.client.setSessionAgent({
      sessionId,
      agentId: 'fake-agent-b',
    });
    expect(switched.session?.agentId).toBe('fake-agent-b');
    expect(switched.session?.title).toBe('slow turn');

    const switchEvents = await collectEventsUntil(
      daemon.client,
      sessionId,
      0,
      (event) => event.type === 'session.agent.changed',
    );
    const changed = switchEvents.find((event) => event.type === 'session.agent.changed');
    expect(payloadOf(changed ?? switchEvents[0]!)).toMatchObject({ agentId: 'fake-agent-b' });

    const second = openEventStream(daemon.client, sessionId, switchEvents.at(-1)?.seq ?? 0);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'switch-completed',
      input: 'second',
    });
    await waitFor(() => second.events.find((event) => event.type === 'turn.completed'));
    await second.done;
    await second.run;
    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
    expect(loaded.session?.title).toBe('slow turn');
    const durable = await readSessionEvents(daemon.client, sessionId);
    expect(userTexts(durable)).toEqual(['slow turn', 'second']);
    const assistantMessages = projectedTranscript(durable).filter(
      (item) => item.type === 'agentMessage',
    );
    expect(assistantMessages.at(-1)).toMatchObject({ text: 'slow 1slow 2' });
  });

  it('pending 等待权限时拒绝切换', async () => {
    const daemon = await setup('permission');
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const stream = openEventStream(daemon.client, sessionId);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'switch-pending',
      input: 'need permission',
    });
    const requested = await waitFor(() =>
      stream.events.find((event) => event.type === 'permission.requested'),
    );
    await expectSwitchRejected(daemon, sessionId);
    const permission = payloadOf(requested);
    await daemon.client.respondPermission({
      sessionId,
      permissionId: String(permission.permissionId),
      allow: true,
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;
    const switched = await daemon.client.setSessionAgent({
      sessionId,
      agentId: 'fake-agent-b',
    });
    expect(switched.session?.agentId).toBe('fake-agent-b');
  });
});
