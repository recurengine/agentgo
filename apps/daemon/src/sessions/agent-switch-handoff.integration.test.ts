import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { durableEvents, projectedTexts, waitForIdle } from '../testing/projection.js';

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

interface HandoffFixture {
  daemon: TestDaemon;
  inputFile: string;
}

async function setup(scenario: string): Promise<HandoffFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-handoff-'));
  dirs.push(dir);
  const inputFile = join(dir, 'inputs.jsonl');
  const markerFile = join(dir, 'crash-once.marker');
  const daemon = await startTestDaemon({
    scenario,
    env: {
      FAKE_AGENT_INPUT_FILE: inputFile,
      FAKE_AGENT_CRASH_ONCE_MARKER: markerFile,
    },
  });
  daemons.push(daemon);
  return { daemon, inputFile };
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

async function createSession(daemon: TestDaemon, agentId: string): Promise<string> {
  const created = await daemon.client.createSession({ agentId });
  const sessionId = created.session?.id;
  expect(sessionId).toBeDefined();
  if (sessionId === undefined) throw new Error('createSession returned no id');
  return sessionId;
}

async function runHandoffFlow(): Promise<{
  daemon: TestDaemon;
  inputFile: string;
  sessionId: string;
  recorded: RecordedInput[];
}> {
  const { daemon, inputFile } = await setup('happy');
  const sessionId = await createSession(daemon, 'fake-agent');
  await runTurn(daemon, sessionId, 'handoff-1', 'alpha');

  const switched = await daemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' });
  expect(switched.session?.agentId).toBe('fake-agent-b');

  await runTurn(daemon, sessionId, 'handoff-2', 'beta');
  await runTurn(daemon, sessionId, 'handoff-3', 'gamma');

  return { daemon, inputFile, sessionId, recorded: await recordedInputs(inputFile) };
}

describe('[session-chat/agent-switch-context-handoff] 切换后首个 turn 携带完整历史', () => {
  it('新 Agent 收到完整历史，客户端可见历史保持原文', async () => {
    const { daemon, sessionId, recorded } = await runHandoffFlow();

    expect(recorded).toHaveLength(3);
    expect(recorded[0]?.input).toBe('alpha');
    expect(recorded[1]?.input).toContain('[Conversation transcript]');
    expect(recorded[1]?.input).toContain('User: alpha');
    expect(recorded[1]?.input).toContain('Assistant: hello world');
    expect(recorded[1]?.input).toContain('\n\nbeta');
    expect(recorded[2]?.input).toBe('gamma');

    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.title).toBe('alpha');
    expect(projectedTexts(durableEvents(daemon, sessionId))).toEqual([
      'alpha',
      'hello world',
      'beta',
      'hello world',
      'gamma',
      'hello world',
    ]);
  });
});

describe('[session-chat/agent-switch-handoff-once] 移交只发生一次', () => {
  it('成功后同一 Agent 的后续 turn 不再注入历史', async () => {
    const { recorded } = await runHandoffFlow();

    expect(recorded[1]?.input).toContain('[Conversation transcript]');
    expect(recorded[2]?.input).toBe('gamma');
    expect(recorded[2]?.input).not.toContain('[Conversation transcript]');
  });
});

describe('[session-chat/agent-switch-handoff-empty] 空历史不产生移交文本', () => {
  it('无历史时切换 Agent 的首轮不注入任何前缀', async () => {
    const { daemon, inputFile } = await setup('happy');
    const sessionId = await createSession(daemon, 'fake-agent');
    await daemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' });
    await runTurn(daemon, sessionId, 'empty-1', 'only');

    const recorded = await recordedInputs(inputFile);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.input).toBe('only');
  });
});

describe('[session-chat/agent-switch-handoff-retry] 失败后重试仍携带历史', () => {
  it('首个 turn 失败并重建 worker 后，下一轮重新注入历史', async () => {
    const { daemon, inputFile } = await setup('crash-once');
    const sessionId = await createSession(daemon, 'fake-agent');

    await runTurn(daemon, sessionId, 'retry-1', 'first');
    const failed = await daemon.client.getSession({ sessionId });
    expect(failed.session?.title).toBe('first');
    expect(projectedTexts(durableEvents(daemon, sessionId))).toEqual(['first']);

    await daemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' });
    await runTurn(daemon, sessionId, 'retry-2', 'second');

    const recorded = await recordedInputs(inputFile);
    expect(recorded).toHaveLength(2);
    expect(recorded[0]?.input).toBe('first');
    expect(recorded[1]?.input).toMatch(/\[Conversation (transcript|context)\]/);
    expect(recorded[1]?.input).toContain('User: first');
    expect(recorded[1]?.input).toContain('\n\nsecond');

    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.title).toBe('first');
    expect(projectedTexts(durableEvents(daemon, sessionId))).toEqual([
      'first',
      'second',
      'recovered',
    ]);
  });
});
