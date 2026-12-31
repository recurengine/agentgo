import { afterEach, describe, expect, it } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import type { Event as ProtoEvent } from '@agentgo/client/daemon';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(scenario = 'happy'): Promise<TestDaemon> {
  const instance = await startTestDaemon(scenario);
  daemons.push(instance);
  return instance;
}

interface CollectedEvent {
  seq: number;
  sessionId: string;
  type: string;
  payload: unknown;
  createdAt: number;
}

function parseEvent(event: ProtoEvent): CollectedEvent {
  return {
    seq: Number(event.seq),
    sessionId: event.sessionId,
    type: event.type,
    payload: JSON.parse(event.payloadJson) as unknown,
    createdAt: Number(event.createdAt),
  };
}

async function collectUntil(
  testDaemon: TestDaemon,
  sessionId: string,
  predicate: (event: CollectedEvent) => boolean,
  afterSeq = 0,
): Promise<CollectedEvent[]> {
  const events: CollectedEvent[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  timer.unref?.();
  try {
    for await (const response of testDaemon.client.subscribeEvents(
      { sessionId, afterSeq: BigInt(afterSeq) },
      { signal: controller.signal },
    )) {
      if (response.event === undefined) continue;
      const event = parseEvent(response.event);
      events.push(event);
      if (predicate(event)) break;
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return events;
}

describe('[events/*] SubscribeEvents 信封、游标与会话隔离', () => {
  it('事件信封完整，游标严格递增，可从游标续传', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const collected = collectUntil(testDaemon, sessionId, (event) => event.type === 'turn.completed');
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'subscribe-1',
      input: 'hello',
    });
    const events = await collected;
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        'session.created',
        'session.updated',
        'session.status.changed',
        'turn.started',
        'turn.completed',
      ]),
    );
    expect(events.every((event) => event.sessionId === sessionId)).toBe(true);
    expect(events.every((event) => event.createdAt > 0)).toBe(true);
    expect(events.map((event) => event.seq)).toEqual(
      [...events.map((event) => event.seq)].sort((a, b) => a - b),
    );
    expect(new Set(events.map((event) => event.seq)).size).toBe(events.length);

    const last = events.at(-1)?.seq ?? 0;
    const after: CollectedEvent[] = [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 100);
    timer.unref?.();
    try {
      for await (const response of testDaemon.client.subscribeEvents(
        { sessionId, afterSeq: BigInt(last) },
        { signal: controller.signal },
      )) {
        if (response.event !== undefined) after.push(parseEvent(response.event));
      }
    } catch {
      // aborted after the observation window
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    expect(after).toEqual([]);
  });

  it('会话元数据变化发出 session.updated 且不携带消息正文', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const collected = collectUntil(
      testDaemon,
      sessionId,
      (event) => event.type === 'turn.completed',
    );
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'session-updated-1',
      input: 'hello metadata',
    });
    const events = await collected;
    const updates = events.filter((event) => event.type === 'session.updated');
    expect(updates.length).toBeGreaterThanOrEqual(2);

    const snapshots = updates.map(
      (event) =>
        (event.payload as { session: Record<string, unknown> }).session,
    );
    for (const snapshot of snapshots) {
      expect(snapshot.id).toBe(sessionId);
      expect(snapshot.agentId).toBe('fake-agent');
      expect(snapshot.title).toBe('hello metadata');
      expect(typeof snapshot.createdAt).toBe('number');
      expect(typeof snapshot.updatedAt).toBe('number');
      expect(typeof snapshot.lastUserMessageAt).toBe('number');
      expect(snapshot).not.toHaveProperty('transcript');
      expect(snapshot).not.toHaveProperty('messages');
      expect(snapshot).not.toHaveProperty('text');
    }
    const lastUserMessageTimes = snapshots.map((snapshot) =>
      Number(snapshot.lastUserMessageAt),
    );
    expect(lastUserMessageTimes.every((value) => value === lastUserMessageTimes[0])).toBe(true);
    expect(lastUserMessageTimes[0]).toBeGreaterThanOrEqual(Number(snapshots[0]?.createdAt));
    expect(snapshots[0]?.status).toBe(SessionStatus.RUNNING);
    expect(snapshots.at(-1)?.status).toBe(SessionStatus.COMPLETED);
    expect(Number(snapshots.at(-1)?.updatedAt)).toBeGreaterThanOrEqual(
      Number(snapshots[0]?.updatedAt),
    );
  });

  it('订阅只返回目标会话的事件', async () => {
    const testDaemon = await daemon();
    const first = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const second = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    expect(first.session?.id).toBeDefined();
    expect(second.session?.id).toBeDefined();
    if (second.session?.id === undefined) return;

    const events = await collectUntil(
      testDaemon,
      second.session.id,
      (event) => event.type === 'session.created',
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.sessionId).toBe(second.session.id);
    expect(events.some((event) => event.sessionId === first.session?.id)).toBe(false);
  });
});
