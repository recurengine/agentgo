import { afterEach, describe, expect, it } from 'vitest';
import { CommandListState, EffortLevel, Protocol, SessionStatus } from '@agentgo/proto/daemon';
import { fakeGatewayCommandProbes } from '@agentgo/provider/testing';
import { openEventStream, waitFor } from '../../../../tests/harness/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { projectedTranscript } from '../testing/projection.js';

const fixturePath = new URL(
  '../../../../tests/fixtures/fake-upstream-provider/index.mjs',
  import.meta.url,
).href;

interface FakeUpstream {
  url: string;
  requests: Array<{ path: string; headers: Record<string, string | string[] | undefined>; body: unknown }>;
  close(): Promise<void>;
}

const daemons: TestDaemon[] = [];
const upstreams: FakeUpstream[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(upstreams.splice(0).map((upstream) => upstream.close()));
});

async function setup() {
  const module = (await import(fixturePath)) as {
    startFakeUpstream: (options?: { mode?: string }) => Promise<FakeUpstream>;
  };
  const upstream = await module.startFakeUpstream({ mode: 'text' });
  upstreams.push(upstream);
  const daemon = await startTestDaemon('happy');
  daemons.push(daemon);
  return { upstream, daemon };
}

describe('[provider-adapters/gateway-token-only] Daemon 网关 worker', () => {
  it('Daemon 通过网关完成 turn，worker 不接触上游 Key', async () => {
    const { upstream, daemon: testDaemon } = await setup();
    const provider = await testDaemon.client.upsertCustomProvider({
      name: 'Gateway Provider',
      apiKey: 'upstream-secret',
      endpoints: [
        { protocol: Protocol.ANTHROPIC_MESSAGES, baseUrl: upstream.url },
      ],
      models: [
        {
          modelId: 'gateway-model',
          upstreamModelId: 'gateway-upstream',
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
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;
    const session = await testDaemon.client.createSession({
      agentId: 'fake-gateway-agent',
      model: { providerId, modelId: 'gateway-model' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = session.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'gateway-worker-turn',
      input: 'hello prompt',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;
    const durable = testDaemon.handle.manager.listEvents(sessionId, { afterSeq: 0, limit: 1_000 }).events;
    const assistantText = projectedTranscript(durable)
      .filter((item) => item.type === 'agentMessage')
      .map((item) => item.text)
      .join('');
    expect(assistantText).toBe('fake upstream');
    expect(upstream.requests[0]?.path).toBe('/v1/messages');
    expect(upstream.requests[0]?.headers['x-api-key']).toBe('upstream-secret');
    expect(JSON.stringify(stream.events)).not.toContain('upstream-secret');
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
    await testDaemon.client.endSession({ sessionId });
  });

  it('[session-chat/list-session-commands-gateway-token] 命令探测使用短期网关令牌并立即回收', async () => {
    const { upstream, daemon: testDaemon } = await setup();
    const provider = await testDaemon.client.upsertCustomProvider({
      name: 'Gateway Provider',
      apiKey: 'upstream-secret',
      endpoints: [{ protocol: Protocol.ANTHROPIC_MESSAGES, baseUrl: upstream.url }],
      models: [
        {
          modelId: 'gateway-model',
          upstreamModelId: 'gateway-upstream',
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
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;
    const session = await testDaemon.client.createSession({
      agentId: 'fake-gateway-agent',
      model: { providerId, modelId: 'gateway-model' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = session.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    fakeGatewayCommandProbes.length = 0;
    const reply = await testDaemon.client.listSessionCommands({ sessionId });
    expect(reply.state).toBe(CommandListState.READY);
    expect(reply.commands.map((command) => command.name)).toEqual(['fake-gateway-review']);
    expect(fakeGatewayCommandProbes).toHaveLength(1);
    const probe = fakeGatewayCommandProbes[0];
    if (probe === undefined) throw new Error('no command probe was recorded');
    expect(probe.gateway.token.length).toBeGreaterThan(0);
    const afterRevoke = await fetch(`${probe.gateway.url}/v1/models`, {
      headers: { 'x-api-key': probe.gateway.token },
    });
    expect(afterRevoke.status).toBe(401);
    await testDaemon.client.endSession({ sessionId });
  });
});
