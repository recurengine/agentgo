import { afterEach, describe, expect, it } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import { DaemonErrorCode, CommandListState, EffortLevel, Protocol, SessionStatus } from '@agentgo/proto/daemon';
import type { NativeAuthStatus } from '@agentgo/llm/model';
import { fakeGatewayCommandProbes } from '@agentgo/provider/testing';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForStatus } from '../testing/projection.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(scenario = 'commands'): Promise<TestDaemon> {
  const instance = await startTestDaemon(scenario);
  daemons.push(instance);
  return instance;
}

async function createSession(instance: TestDaemon): Promise<string> {
  const created = await instance.client.createSession({ agentId: 'fake-agent' });
  const sessionId = created.session?.id;
  expect(sessionId).toBeDefined();
  if (sessionId === undefined) throw new Error('createSession returned no id');
  return sessionId;
}

describe('[session-chat/list-session-commands] 命令目录 RPC', () => {
  it('[session-chat/list-session-commands-unavailable-model] 模型不可用仍返回缓存目录', async () => {
    let status: NativeAuthStatus = 'authenticated';
    const instance = await startTestDaemon({
      scenario: 'commands',
      loginProbe: {
        async statusFor() {
          return status;
        },
        invalidate() {
          // static test status
        },
      },
    });
    daemons.push(instance);
    const sessionId = await createSession(instance);
    status = 'unauthenticated';
    const reply = await instance.client.listSessionCommands({ sessionId });
    expect(reply.state).toBe(CommandListState.READY);
    expect(reply.commands.map((command) => command.name)).toEqual([
      'fake-agent-review',
      'fake-agent-test',
    ]);
  });

  it('[session-chat/list-session-commands-retired-model] 未知模型只读缓存', async () => {
    const instance = await daemon('happy');
    const provider = await instance.client.upsertCustomProvider({
      name: 'Retired Provider',
      apiKey: 'retired-key',
      endpoints: [
        { protocol: Protocol.ANTHROPIC_MESSAGES, baseUrl: 'https://example.invalid/anthropic' },
      ],
      models: [
        {
          modelId: 'retired-model',
          upstreamModelId: 'retired-upstream',
          capabilities: {
            toolCalling: true,
            vision: false,
            reasoning: false,
            contextWindow: 128_000n,
            effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
          },
          bindings: [{ protocol: Protocol.ANTHROPIC_MESSAGES }],
        },
      ],
    });
    const providerId = provider.provider?.providerId;
    if (providerId === undefined) throw new Error('provider was not created');
    const created = await instance.client.createSession({
      agentId: 'fake-gateway-agent',
      model: { providerId, modelId: 'retired-model' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('session was not created');
    await instance.client.deleteCustomProvider({ providerId });

    fakeGatewayCommandProbes.length = 0;
    const reply = await instance.client.listSessionCommands({ sessionId });
    expect(reply.state).toBe(CommandListState.UNAVAILABLE);
    expect(reply.code).toBe('model_retired');
    expect(fakeGatewayCommandProbes).toHaveLength(0);
  });

  it('returns the agent command catalog without changing session metadata', async () => {
    const instance = await daemon('commands');
    const sessionId = await createSession(instance);
    const before = await instance.client.getSession({ sessionId });
    const reply = await instance.client.listSessionCommands({ sessionId });
    expect(reply.state).toBe(CommandListState.READY);
    expect(reply.commands.map((command) => command.name)).toEqual([
      'fake-agent-review',
      'fake-agent-test',
    ]);
    expect(reply.commands[0]).toMatchObject({
      description: 'Review the current changes',
      argumentHint: '<path>',
      source: 'fake',
    });
    const after = await instance.client.getSession({ sessionId });
    expect(after.session?.updatedAt).toBe(before.session?.updatedAt);
    expect(after.session?.title).toBe(before.session?.title);
  });

  it('reports unsupported agents without fabricating commands', async () => {
    const instance = await daemon('happy');
    const sessionId = await createSession(instance);
    const reply = await instance.client.listSessionCommands({ sessionId });
    expect(reply.state).toBe(CommandListState.UNSUPPORTED);
    expect(reply.commands).toEqual([]);
    expect(reply.code).toBe('commands_unsupported');
  });

  it('reports an explicit empty list and probe errors', async () => {
    const empty = await daemon('commands-empty');
    const emptySession = await createSession(empty);
    const emptyReply = await empty.client.listSessionCommands({ sessionId: emptySession });
    expect(emptyReply.state).toBe(CommandListState.READY);
    expect(emptyReply.commands).toEqual([]);

    const failing = await daemon('commands-error');
    const failingSession = await createSession(failing);
    const failed = await failing.client.listSessionCommands({ sessionId: failingSession });
    expect(failed.state).toBe(CommandListState.ERROR);
    expect(failed.code).toBe('probe_failed');
  });

  it('rejects unknown sessions with NotFound', async () => {
    const instance = await daemon('commands');
    let error: unknown;
    try {
      await instance.client.listSessionCommands({ sessionId: '999999' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.NOT_FOUND);
  });

  it('returns unavailable for ended sessions', async () => {
    const instance = await daemon('commands');
    const sessionId = await createSession(instance);
    await instance.client.endSession({ sessionId });
    const reply = await instance.client.listSessionCommands({ sessionId });
    expect(reply.state).toBe(CommandListState.UNAVAILABLE);
    expect(reply.code).toBe('session_ended');
  });

  it('reads only the cache while a turn is running', async () => {
    const instance = await daemon('commands-slow-turn');
    const sessionId = await createSession(instance);
    void instance.client.startTurn({
      sessionId,
      clientTurnId: 'commands-running',
      input: 'hello',
    });
    await waitForStatus(instance, sessionId, SessionStatus.RUNNING);
    const running = await instance.client.listSessionCommands({ sessionId });
    expect(running.state).toBe(CommandListState.UNAVAILABLE);
    expect(running.code).toBe('turn_running');

    await waitForStatus(instance, sessionId, SessionStatus.COMPLETED);
    const idle = await instance.client.listSessionCommands({ sessionId });
    expect(idle.state).toBe(CommandListState.READY);
    expect(idle.commands.map((command) => command.name)).toEqual([
      'fake-agent-review',
      'fake-agent-test',
    ]);
  });

  it('serves the cached catalog while running after an idle fetch', async () => {
    const instance = await daemon('commands-slow-turn');
    const sessionId = await createSession(instance);
    const cached = await instance.client.listSessionCommands({ sessionId });
    expect(cached.state).toBe(CommandListState.READY);

    void instance.client.startTurn({
      sessionId,
      clientTurnId: 'commands-running-cached',
      input: 'hello',
    });
    await waitForStatus(instance, sessionId, SessionStatus.RUNNING);
    const running = await instance.client.listSessionCommands({ sessionId });
    expect(running.state).toBe(CommandListState.READY);
    expect(running.commands.map((command) => command.name)).toEqual([
      'fake-agent-review',
      'fake-agent-test',
    ]);
    await waitForStatus(instance, sessionId, SessionStatus.COMPLETED);
  });
});
