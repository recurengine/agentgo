import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import {
  assistantText,
  collectEventsUntil,
  payloadOf,
  readSessionEvents,
  startDaemon,
  userTexts,
  type DaemonProcess,
} from '../../harness/index.js';

const daemons: DaemonProcess[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function setup(): Promise<DaemonProcess> {
  const daemon = await startDaemon({ scenario: 'happy' });
  daemons.push(daemon);
  onTestFailed(async () => {
    await daemon.capture();
  });
  return daemon;
}

describe('[session-chat] CLI → Daemon → fake Agent 流式闭环', () => {
  it('创建会话、启动 turn、流式输出并完成', async () => {
    const daemon = await setup();
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const session = created.session;
    expect(session).toBeDefined();
    if (session === undefined) return;
    expect(session.status).toBe(SessionStatus.COMPLETED);
    expect(session.title).toBe('');

    const eventsPromise = collectEventsUntil(
      daemon.client,
      session.id,
      0,
      (event) => event.type === 'turn.completed',
    );
    const started = await daemon.client.startTurn({
      sessionId: session.id,
      clientTurnId: 'client-turn-1',
      input: 'hello',
    });
    const turn = started.turn;
    expect(turn).toBeDefined();
    if (turn === undefined) return;
    const events = await eventsPromise;

    const types = events.map((event) => event.type);
    expect(types).toContain('turn.started');
    expect(types).not.toContain('turn.delta');
    expect(types).not.toContain('turn.usage');
    expect(types.at(-1)).toBe('turn.completed');
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(daemon.endpoint.token);
    expect(serialized.toLowerCase()).not.toContain('authorization');
    expect(payloadOf(events.at(-1) ?? events[0]!)).toMatchObject({
      turnId: turn.id,
    });

    const loaded = await daemon.client.getSession({ sessionId: session.id });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
    expect(loaded.session?.title).toBe('hello');
    const durable = await readSessionEvents(daemon.client, session.id);
    expect(durable.find((event) => event.type === 'turn.started')).toBeDefined();
    expect(durable.some((event) => event.rowKind === 'line')).toBe(true);
    expect(userTexts(durable)).toEqual(['hello']);
    expect(assistantText(durable)).toBe('hello world');
    expect(payloadOf(durable.find((event) => event.type === 'turn.started')!)).toMatchObject({
      clientTurnId: 'client-turn-1',
    });

    const duplicate = await daemon.client.startTurn({
      sessionId: session.id,
      clientTurnId: 'client-turn-1',
      input: 'hello',
    });
    expect(duplicate.turn?.id).toBe(turn.id);
  });
});
