import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LiveEventEnvelope } from '@agentgo/core/events';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { projectedTexts, projectedTranscript, waitForIdle } from '../testing/projection.js';

interface RecordedInput {
  turnId: string | null;
  input: string;
}

const daemons: TestDaemon[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(scenario: string): Promise<{ daemon: TestDaemon; inputFile: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-dual-'));
  dirs.push(dir);
  const inputFile = join(dir, 'inputs.jsonl');
  const daemon = await startTestDaemon({
    scenario,
    env: { FAKE_AGENT_INPUT_FILE: inputFile },
  });
  daemons.push(daemon);
  return { daemon, inputFile };
}

async function waitFor<T>(
  condition: () => Promise<T | null>,
  timeout = 5_000,
  interval = 20,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await condition();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error('waitFor timeout');
}

async function runTurn(
  daemon: TestDaemon,
  sessionId: string,
  clientTurnId: string,
  input: string,
): Promise<void> {
  await daemon.client.startTurn({ sessionId, clientTurnId, input });
  await waitForIdle(daemon, sessionId);
}

async function createSession(daemon: TestDaemon, agentId: string): Promise<string> {
  const created = await daemon.client.createSession({ agentId });
  const sessionId = created.session?.id;
  if (sessionId === undefined) throw new Error('createSession returned no id');
  return sessionId;
}

async function recordedInputs(file: string): Promise<RecordedInput[]> {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as RecordedInput);
  } catch {
    return [];
  }
}

function payloadOf(event: { payload: unknown }): Record<string, unknown> {
  return typeof event.payload === 'object' && event.payload !== null
    ? (event.payload as Record<string, unknown>)
    : {};
}

describe('[events/durable-message-rows] durable 一消息一行', () => {
  it('只写 transcript 行与 turn 边界 Daemon 行，终端行不内嵌正文', async () => {
    const { daemon } = await setup('rich');
    const sessionId = await createSession(daemon, 'fake-agent');
    await runTurn(daemon, sessionId, 'rich-1', 'do the thing');

    const { events } = daemon.handle.manager.listEvents(sessionId, { afterSeq: 0, limit: 100 });
    const lineRows = events.filter((event) => event.rowKind === 'line');
    expect(lineRows.map((event) => event.type)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'assistant',
    ]);
    expect(events.some((event) => event.type === 'turn.delta')).toBe(false);
    expect(events.some((event) => event.type === 'turn.usage')).toBe(false);
    expect(events.some((event) => event.type === 'turn.tool_use')).toBe(false);

    const completed = events.find((event) => event.type === 'turn.completed');
    const completedPayload = payloadOf(completed ?? events[0]!);
    expect(completedPayload.transcript).toBeUndefined();
    expect(completedPayload.text).toBeUndefined();
    expect(completedPayload.usage).toEqual({
      inputTokens: 3,
      outputTokens: 2,
      requestCount: 1,
    });

    const transcript = projectedTranscript(events);
    expect(transcript.map((item) => item.type)).toEqual([
      'user',
      'toolCall',
      'reasoning',
      'agentMessage',
    ]);
    const tool = transcript.find((item) => item.type === 'toolCall');
    expect(tool).toMatchObject({
      name: 'Read',
      status: 'completed',
    });
    expect(tool?.type === 'toolCall' ? tool.result : undefined).toEqual({
      content: 'file body',
    });
    const reasoning = transcript.find((item) => item.type === 'reasoning');
    expect(reasoning).toMatchObject({
      text: 'thinking body',
      signature: 'sig-1',
      encrypted: 'enc-1',
    });

    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.title).toBe('do the thing');
    expect(projectedTexts(events)).toEqual(['do the thing', 'hello world']);
  });
});

describe('[events/live-not-persisted] live 事件不入库', () => {
  it('live 收到 delta/item，events 里没有对应行', async () => {
    const { daemon } = await setup('rich');
    const sessionId = await createSession(daemon, 'fake-agent');
    const live: LiveEventEnvelope[] = [];
    const iterator = daemon.handle.manager.subscribeLive(sessionId)[Symbol.asyncIterator]();
    const pump = (async () => {
      while (true) {
        const next = await iterator.next();
        if (next.done) return;
        live.push(next.value);
        if (live.filter((event) => event.type === 'turn.delta').length >= 2) {
          await iterator.return?.();
          return;
        }
      }
    })().catch(() => undefined);

    await runTurn(daemon, sessionId, 'live-1', 'stream it');
    await pump;

    expect(live.some((event) => event.type === 'turn.delta')).toBe(true);
    expect(live.some((event) => event.type === 'turn.item.started')).toBe(true);
    expect(live.some((event) => event.type === 'turn.item.completed')).toBe(true);
    expect(live.some((event) => event.type === 'turn.snapshot')).toBe(false);

    const { events } = daemon.handle.manager.listEvents(sessionId, { afterSeq: 0, limit: 100 });
    expect(events.some((event) => event.type === 'turn.delta')).toBe(false);
    expect(events.some((event) => event.type === 'turn.item.started')).toBe(false);
  });
});

describe('[events/live-snapshot] 进行中订阅补发快照', () => {
  it('进行中订阅先收到 turn.snapshot', async () => {
    const { daemon } = await setup('slow');
    const sessionId = await createSession(daemon, 'fake-agent');
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'snapshot-1',
      input: 'slow input',
    });

    const snapshot = await waitFor(async () => {
      const iterator = daemon.handle.manager.subscribeLive(sessionId)[Symbol.asyncIterator]();
      const first = await iterator.next();
      await iterator.return?.();
      if (first.done) return null;
      return first.value.type === 'turn.snapshot' ? first.value : null;
    }, 3_000);
    expect(snapshot.payload).toMatchObject({ status: 'running' });

    await daemon.client.interruptTurn({ sessionId });
    await waitForIdle(daemon, sessionId);
  });

  it('快照只包含尚未进入 durable 的进行中项', async () => {
    const daemon = await startTestDaemon({
      scenario: 'snapshot-large',
      env: {
        FAKE_AGENT_SNAPSHOT_ITEMS: '60',
        FAKE_AGENT_SNAPSHOT_RESULT_BYTES: '4096',
        FAKE_AGENT_SNAPSHOT_HOLD_MS: '10000',
      },
    });
    daemons.push(daemon);
    const sessionId = await createSession(daemon, 'fake-agent');
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'snapshot-large-1',
      input: 'bulk input',
    });

    const snapshot = await waitFor(async () => {
      const current = daemon.handle.manager.liveSnapshot(sessionId);
      if (current === undefined) return null;
      const items = ((current.payload as { items?: Array<Record<string, unknown>> }).items ?? []);
      return items.some((item) => item.id === 'snapshot-msg') ? current : null;
    }, 3_000);
    const items = ((snapshot.payload as { items?: Array<Record<string, unknown>> }).items ?? []);
    expect(items.map((item) => item.id)).toEqual(['snapshot-msg']);
    expect(items[0]).toMatchObject({
      type: 'agentMessage',
      text: 'streaming tail',
      status: 'inProgress',
    });
    const { events } = daemon.handle.manager.listEvents(sessionId, {
      afterSeq: 0,
      limit: 500,
    });
    expect(
      events.filter((event) => event.rowKind === 'line' && event.type === 'assistant').length,
    ).toBe(60);

    await daemon.client.interruptTurn({ sessionId });
    await waitForIdle(daemon, sessionId);
  });
});

describe('[session-chat] handoff 从 durable transcript 重建', () => {
  it('同 provider 保留签名/密文，跨 provider 剥离', async () => {
    const { daemon, inputFile } = await setup('rich');
    const sessionId = await createSession(daemon, 'fake-agent');
    await runTurn(daemon, sessionId, 'handoff-1', 'first');

    await daemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' });
    await runTurn(daemon, sessionId, 'handoff-2', 'second');
    let recorded = await recordedInputs(inputFile);
    expect(recorded[1]?.input).toContain('[Conversation transcript]');
    expect(recorded[1]?.input).toContain('Tool call: Read');
    expect(recorded[1]?.input).toContain('file body');
    expect(recorded[1]?.input).toContain('thinking body');
    expect(recorded[1]?.input).toContain('sig-1');
    expect(recorded[1]?.input).toContain('enc-1');

    await daemon.client.setSessionAgent({
      sessionId,
      agentId: 'codex',
      model: { providerId: 'openai', modelId: 'gpt-6.2-sol' },
    });
    await runTurn(daemon, sessionId, 'handoff-3', 'third');
    recorded = await recordedInputs(inputFile);
    expect(recorded[2]?.input).toContain('[Conversation transcript]');
    expect(recorded[2]?.input).toContain('thinking body');
    expect(recorded[2]?.input).not.toContain('sig-1');
    expect(recorded[2]?.input).not.toContain('enc-1');
  });
});

describe('[events/live-tool-identity] live 合并保留工具身份', () => {
  it('tool_result 更新不覆盖 name/kind/input', async () => {
    const { daemon } = await setup('tool-identity');
    const sessionId = await createSession(daemon, 'fake-agent');
    const live: LiveEventEnvelope[] = [];
    const iterator = daemon.handle.manager.subscribeLive(sessionId)[Symbol.asyncIterator]();
    const pump = (async () => {
      while (true) {
        const next = await iterator.next();
        if (next.done) return;
        live.push(next.value);
        if (next.value.type === 'turn.item.completed') {
          await iterator.return?.();
          return;
        }
      }
    })().catch(() => undefined);

    await runTurn(daemon, sessionId, 'identity-1', 'read it');
    await pump;

    const completed = live.find((event) => event.type === 'turn.item.completed');
    const payload = payloadOf(completed ?? live[0]!);
    expect(payload.item).toMatchObject({
      type: 'toolCall',
      id: 'tool-1',
      name: 'Read',
      kind: 'other',
      input: { path: 'README.md' },
      status: 'completed',
      result: 'file body',
    });
  });
});
