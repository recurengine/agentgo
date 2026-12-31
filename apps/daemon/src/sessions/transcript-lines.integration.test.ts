import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle } from '../testing/projection.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

describe('[events/daemon-rows-mixed] 非 Claude 行合成', () => {
  it('从 AgentEvent 合成带 uuid/parentUuid 链的 CC 形态行', async () => {
    const daemon = await startTestDaemon('rich');
    daemons.push(daemon);
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    await daemon.client.startTurn({ sessionId, clientTurnId: 'synthetic-1', input: 'do it' });
    await waitForIdle(daemon, sessionId);

    const { events } = daemon.handle.manager.listEvents(sessionId, { afterSeq: 0, limit: 100 });
    const lines = events.filter((event) => event.rowKind === 'line');
    expect(lines.map((event) => event.type)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'assistant',
    ]);
    for (const [index, line] of lines.entries()) {
      expect(line.provider).toBe('fake');
      expect(line.turnId).toBeDefined();
      expect(line.uuid).toBeDefined();
      expect(line.payload).toMatchObject({
        agentgoSynthetic: true,
        agentgoProvider: 'fake',
      });
      if (index > 0) expect(line.parentUuid).toBe(lines[index - 1]?.uuid);
      else expect(line.parentUuid).toBeUndefined();
    }
    expect(lines[0]?.payload).toMatchObject({ message: { content: 'do it' } });
    const textLine = lines.at(-1);
    expect(textLine?.payload).toMatchObject({
      message: { content: [{ type: 'text', text: 'hello world' }] },
    });
    expect(textLine?.payload).toMatchObject({ agentgoItemId: 'msg-1' });

    const completed = events.find((event) => event.type === 'turn.completed');
    const payload = (completed?.payload ?? {}) as Record<string, unknown>;
    expect(payload.transcript).toBeUndefined();
    expect(payload.text).toBeUndefined();
  });

  it('[provider-adapters/acp-thought-history] 同一 reasoning id 的连续快照只落一条 thinking 行', async () => {
    const daemon = await startTestDaemon('thinking-stream');
    daemons.push(daemon);
    const created = await daemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    await daemon.client.startTurn({ sessionId, clientTurnId: 'synthetic-2', input: 'think' });
    await waitForIdle(daemon, sessionId);

    const { events } = daemon.handle.manager.listEvents(sessionId, { afterSeq: 0, limit: 100 });
    const lines = events.filter((event) => event.rowKind === 'line');
    const thinkingLines = lines.filter((line) => {
      const payload = line.payload as {
        message?: { content?: unknown };
      };
      const content = payload.message?.content;
      return (
        Array.isArray(content) &&
        content.some((block: { type?: string }) => block.type === 'thinking')
      );
    });
    expect(thinkingLines).toHaveLength(1);
    expect(thinkingLines[0]?.payload).toMatchObject({
      agentgoItemId: 'think-1',
      message: { content: [{ type: 'thinking', thinking: 'first second' }] },
    });
  });
});
