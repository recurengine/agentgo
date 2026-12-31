import { afterEach, describe, expect, it } from 'vitest';
import { TurnRepository, UsageRepository } from '../store/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle } from '../testing/projection.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

function payloadOf(event: { payload: unknown }): Record<string, unknown> {
  return typeof event.payload === 'object' && event.payload !== null
    ? (event.payload as Record<string, unknown>)
    : {};
}

describe('[usage-statistics/context-window] 上下文窗口用量', () => {
  it('live turn.usage 与 durable turn.completed 携带 contextUsage', async () => {
    const daemon = await startTestDaemon('usage-context');
    daemons.push(daemon);
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('createSession returned no id');

    const live: Array<{ type: string; payload: unknown }> = [];
    const iterator = daemon.handle.manager.subscribeLive(sessionId)[Symbol.asyncIterator]();
    const contextPromise = (async () => {
      while (true) {
        const next = await iterator.next();
        if (next.done === true) return undefined;
        live.push(next.value);
        if (
          next.value.type === 'turn.usage' &&
          payloadOf(next.value).contextUsage !== undefined
        ) {
          return next.value;
        }
      }
    })();

    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'usage-context-1',
      input: 'go',
    });
    await waitForIdle(daemon, sessionId);
    const contextEvent = await Promise.race([
      contextPromise,
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2_000)),
    ]);
    await iterator.return?.();
    expect(contextEvent).toBeDefined();
    expect(payloadOf(contextEvent ?? live[0]!).contextUsage).toEqual({
      usedTokens: 9,
      windowTokens: 128_000,
    });

    const { events } = daemon.handle.manager.listEvents(sessionId, { afterSeq: 0, limit: 100 });
    const completed = events.find((event) => event.type === 'turn.completed');
    expect(payloadOf(completed ?? events[0]!).contextUsage).toEqual({
      usedTokens: 9,
      windowTokens: 128_000,
    });
  });
});

describe('[usage-statistics/long-turn] 逐响应用量落库', () => {
  it('失败 turn 已收到的 usage 仍写入 usages 与 turn 总量', async () => {
    const daemon = await startTestDaemon('usage-error');
    daemons.push(daemon);
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('createSession returned no id');
    const started = await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'usage-error-1',
      input: 'go',
    });
    await waitForIdle(daemon, sessionId);
    const turnId = started.turn?.id;
    if (turnId === undefined) throw new Error('startTurn returned no id');

    const usages = new UsageRepository(daemon.handle.db);
    const records = usages.listByTurn(turnId);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      turnId,
      agentId: 'fake-agent',
      inputTokens: 7,
      cachedInputTokens: 2,
      outputTokens: 3,
      requestCount: 1,
    });

    const turns = new TurnRepository(daemon.handle.db);
    const turn = turns.get(turnId);
    expect(turn?.agentId).toBe('fake-agent');
    expect(turn?.status).toBe('failed');
    expect(turn?.usage).toEqual({
      inputTokens: 7,
      cachedInputTokens: 2,
      outputTokens: 3,
      requestCount: 1,
    });
  });
});


describe('[usage-statistics/live-progress] 运行中逐响应用量', () => {
  it('usage_progress 只发布 live turn.usage，不落库也不叠加到最终用量', async () => {
    const daemon = await startTestDaemon('usage-progress');
    daemons.push(daemon);
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('createSession returned no id');

    const live: Array<{ type: string; payload: unknown }> = [];
    const iterator = daemon.handle.manager.subscribeLive(sessionId)[Symbol.asyncIterator]();
    const finishedLive = (async () => {
      while (true) {
        const next = await iterator.next();
        if (next.done === true) return;
        live.push(next.value);
        if (
          next.value.type === 'turn.usage' &&
          payloadOf(next.value).contextUsage !== undefined
        ) {
          return;
        }
      }
    })();

    const started = await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'usage-progress-1',
      input: 'go',
    });
    const turnId = started.turn?.id;
    if (turnId === undefined) throw new Error('startTurn returned no id');
    await waitForIdle(daemon, sessionId);
    const completedLive = await Promise.race([
      finishedLive.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000)),
    ]);
    await iterator.return?.();
    expect(completedLive).toBe(true);

    const liveUsages = live
      .filter((event) => event.type === 'turn.usage')
      .map((event) => payloadOf(event).usage as Record<string, unknown> | undefined)
      .filter((usage): usage is Record<string, unknown> => usage !== undefined);
    expect(liveUsages).toContainEqual({ inputTokens: 5, outputTokens: 4 });
    expect(liveUsages).toContainEqual({
      inputTokens: 7,
      cachedInputTokens: 2,
      outputTokens: 10,
      requestCount: 1,
    });
    const progress = live
      .filter((event) => event.type === 'turn.usage' && payloadOf(event).contextUsage === undefined)
      .map((event) => payloadOf(event).usage as Record<string, unknown>);
    expect(progress).toEqual([
      { inputTokens: 5, outputTokens: 4 },
      { inputTokens: 7, outputTokens: 10 },
      { inputTokens: 7, cachedInputTokens: 2, outputTokens: 10, requestCount: 1 },
    ]);

    const usages = new UsageRepository(daemon.handle.db);
    const records = usages.listByTurn(turnId);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      turnId,
      inputTokens: 7,
      cachedInputTokens: 2,
      outputTokens: 10,
      requestCount: 1,
    });

    const turns = new TurnRepository(daemon.handle.db);
    expect(turns.get(turnId)?.usage).toEqual({
      inputTokens: 7,
      cachedInputTokens: 2,
      outputTokens: 10,
      requestCount: 1,
    });
  });
});
