import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { durableEvents, waitForIdle } from '../testing/projection.js';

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

async function setup(scenario = 'happy'): Promise<{ daemon: TestDaemon; inputFile: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-slash-'));
  dirs.push(dir);
  const inputFile = join(dir, 'inputs.jsonl');
  const daemon = await startTestDaemon({
    scenario,
    env: { FAKE_AGENT_INPUT_FILE: inputFile },
  });
  daemons.push(daemon);
  return { daemon, inputFile };
}

async function createSession(daemon: TestDaemon, agentId = 'fake-agent'): Promise<string> {
  const created = await daemon.client.createSession({ agentId });
  const sessionId = created.session?.id;
  if (sessionId === undefined) throw new Error('createSession returned no id');
  return sessionId;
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

describe('[session-chat/slash-passthrough] 斜杠输入原样传递', () => {
  it('passes /compact through and does not derive a title from it', async () => {
    const { daemon, inputFile } = await setup();
    const sessionId = await createSession(daemon);
    await runTurn(daemon, sessionId, 'slash-1', '/compact');
    expect((await recordedInputs(inputFile))[0]?.input).toBe('/compact');

    const afterCommand = await daemon.client.getSession({ sessionId });
    expect(afterCommand.session?.title).toBe('');

    await runTurn(daemon, sessionId, 'slash-2', 'hello');
    const afterMessage = await daemon.client.getSession({ sessionId });
    expect(afterMessage.session?.title).toBe('hello');
  });
});

describe('[session-chat/slash-command-text-deferred] 文本移交命令延后', () => {
  it('runs a command without text handoff and delivers history on the next normal message', async () => {
    const { daemon, inputFile } = await setup();
    const sessionId = await createSession(daemon);
    await runTurn(daemon, sessionId, 'defer-1', 'alpha');
    await daemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' });

    await runTurn(daemon, sessionId, 'defer-2', '/compact');

    const afterCommand = await recordedInputs(inputFile);
    expect(afterCommand).toHaveLength(2);
    expect(afterCommand[1]?.input).toBe('/compact');

    const deferredStart = durableEvents(daemon, sessionId).find(
      (event) =>
        event.type === 'turn.started' &&
        (event.payload as { clientTurnId?: string }).clientTurnId === 'defer-2',
    );
    expect(deferredStart?.payload).toMatchObject({
      context: {
        mode: 'deferred',
        delivery: 'text',
        fromSeq: 0,
      },
    });
    expect((deferredStart?.payload as { handoff?: boolean }).handoff).toBeUndefined();

    await runTurn(daemon, sessionId, 'defer-3', 'beta');
    const recorded = await recordedInputs(inputFile);
    expect(recorded).toHaveLength(3);
    expect(recorded[2]?.input).toContain('[Conversation transcript]');
    expect(recorded[2]?.input).toContain('User: alpha');
    expect(recorded[2]?.input).toContain('User: /compact');
    expect(recorded[2]?.input).toContain('\n\nbeta');
  });

  it('does not reject ordinary messages that begin with an absolute path', async () => {
    const { daemon, inputFile } = await setup();
    const sessionId = await createSession(daemon);
    await runTurn(daemon, sessionId, 'path-1', 'alpha');
    await daemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' });
    await runTurn(daemon, sessionId, 'path-2', '/usr/bin is missing');

    const recorded = await recordedInputs(inputFile);
    expect(recorded).toHaveLength(2);
    expect(recorded[1]?.input).toContain('/usr/bin is missing');
  });
});

describe('[session-chat/slash-title-absolute-path] 绝对路径标题', () => {
  it('still derives a title from a first message that starts with a path', async () => {
    const { daemon } = await setup();
    const sessionId = await createSession(daemon);
    await runTurn(daemon, sessionId, 'path-title-1', '/usr/bin is missing');
    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.title).toContain('/usr/bin');
  });
});
