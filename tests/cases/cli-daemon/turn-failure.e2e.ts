import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import {
  collectEventsUntil,
  openEventStream,
  payloadOf,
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

async function setup(): Promise<DaemonProcess> {
  const daemon = await startDaemon({ scenario: 'crash' });
  daemons.push(daemon);
  onTestFailed(async () => {
    await daemon.capture();
  });
  return daemon;
}

describe('[session-chat/turn-failure] worker 崩溃后 turn 失败且会话可继续', () => {
  it('崩溃产生 turn.failed，会话回到 completed，之后可以启动新 turn', async () => {
    const daemon = await setup();
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const stream = openEventStream(daemon.client, sessionId);
    const started = await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'crash-turn',
      input: 'crash',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.failed'));
    await stream.done;
    await stream.run;

    const failed = stream.events.find((event) => event.type === 'turn.failed');
    expect(payloadOf(failed ?? stream.events[0]!)).toMatchObject({ turnId: started.turn?.id });
    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
    expect(loaded.session?.title).toBe('crash');
    const durable = await readSessionEvents(daemon.client, sessionId);
    expect(userTexts(durable)).toEqual(['crash']);
    expect(durable.some((event) => event.type === 'turn.failed')).toBe(true);
    expect(durable.some((event) => event.type === 'turn.completed')).toBe(false);

    const lastSeq = stream.events.at(-1)?.seq ?? 0;
    const retry = await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'crash-turn-retry',
      input: 'crash again',
    });
    expect(retry.turn?.id).toBeDefined();
    const retryEvents = await collectEventsUntil(
      daemon.client,
      sessionId,
      lastSeq,
      (event) => event.type === 'turn.failed',
    );
    expect(retryEvents.at(-1)?.type).toBe('turn.failed');
    expect(payloadOf(retryEvents.at(-1)!).turnId).toBe(retry.turn?.id);
    const loadedAgain = await daemon.client.getSession({ sessionId });
    expect(loadedAgain.session?.status).toBe(SessionStatus.COMPLETED);
  });
});
