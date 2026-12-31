import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import {
  AvailabilityState,
  EffortLevel,
  Protocol,
  Route,
} from '@agentgo/proto/daemon';
import {
  assistantText,
  openEventStream,
  readSessionEvents,
  startDaemon,
  waitFor,
  type DaemonProcess,
} from '../../harness/index.js';

const fixturePath = new URL(
  '../../fixtures/fake-upstream-provider/index.mjs',
  import.meta.url,
).href;

interface FakeUpstream {
  url: string;
  requests: Array<{
    path: string;
    headers: Record<string, string | string[] | undefined>;
    body: unknown;
  }>;
  close(): Promise<void>;
}

const daemons: DaemonProcess[] = [];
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
  const daemon = await startDaemon({ scenario: 'happy' });
  daemons.push(daemon);
  onTestFailed(async () => {
    await daemon.capture();
  });
  return { upstream, daemon };
}

function model(upstreamModelId: string, protocol: Protocol) {
  return {
    modelId: 'route-model',
    upstreamModelId,
    capabilities: {
      toolCalling: true,
      vision: false,
      reasoning: false,
      contextWindow: 128_000n,
      effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
    },
    bindings: [{ protocol, upstreamModelId }],
  };
}

describe('[custom-providers/effective-route] 自定义提供商路由', () => {
  it('同协议直通，删除端点后下一轮走 Chat 转换', async () => {
    const { upstream, daemon } = await setup();
    const created = await daemon.client.upsertCustomProvider({
      name: 'Route Provider',
      apiKey: 'upstream-secret',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: upstream.url,
        },
      ],
      models: [model('route-upstream', Protocol.ANTHROPIC_MESSAGES)],
    });
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;

    const models = await daemon.client.listModels({ agentId: 'fake-gateway-agent' });
    const available = models.models.find(
      (item) => item.model?.providerId === providerId && item.model.modelId === 'route-model',
    );
    expect(available).toMatchObject({
      state: AvailabilityState.AVAILABLE,
      route: Route.GATEWAY,
      endpointProtocol: Protocol.ANTHROPIC_MESSAGES,
      warnings: [],
    });

    const session = await daemon.client.createSession({
      agentId: 'fake-gateway-agent',
      model: { providerId, modelId: 'route-model' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = session.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const first = openEventStream(daemon.client, sessionId);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'route-turn-1',
      input: 'hello prompt',
    });
    await waitFor(() => first.events.find((event) => event.type === 'turn.completed'));
    await first.done;
    await first.run;
    const firstText = assistantText(await readSessionEvents(daemon.client, sessionId));
    expect(firstText).toBe('fake upstream');
    expect(upstream.requests[0]?.path).toBe('/v1/messages');
    expect(upstream.requests[0]?.headers['x-api-key']).toBe('upstream-secret');
    expect(upstream.requests[0]?.body).toMatchObject({ model: 'route-upstream' });
    expect(JSON.stringify(first.events)).not.toContain('upstream-secret');

    await daemon.client.upsertCustomProvider({
      providerId,
      name: 'Route Provider',
      endpoints: [
        {
          protocol: Protocol.OPENAI_CHAT,
          baseUrl: `${upstream.url}/v1`,
        },
      ],
      models: [model('route-upstream-chat', Protocol.OPENAI_CHAT)],
    });
    const translatedModels = await daemon.client.listModels({
      agentId: 'fake-gateway-agent',
    });
    const translated = translatedModels.models.find(
      (item) => item.model?.providerId === providerId && item.model.modelId === 'route-model',
    );
    expect(translated).toMatchObject({
      state: AvailabilityState.AVAILABLE,
      endpointProtocol: Protocol.OPENAI_CHAT,
      warnings: ['protocol_translated'],
    });

    const lastSeq = first.events.at(-1)?.seq ?? 0;
    const second = openEventStream(daemon.client, sessionId, lastSeq);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'route-turn-2',
      input: 'hello prompt',
    });
    await waitFor(() => second.events.find((event) => event.type === 'turn.completed'));
    await second.done;
    await second.run;
    const secondText = assistantText(second.events);
    expect(secondText).toBe('fake upstream');
    expect(upstream.requests[1]?.path).toBe('/v1/chat/completions');
    expect(upstream.requests[1]?.headers.authorization).toBe('Bearer upstream-secret');
    expect(upstream.requests[1]?.body).toMatchObject({ model: 'route-upstream-chat' });
  });
});
