import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { EffortLevel, Protocol } from '@agentgo/proto/daemon';
import {
  openEventStream,
  payloadOf,
  readSessionEvents,
  startDaemon,
  userTexts,
  waitFor,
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

describe('[model-gateway/ssrf-rejected] 网关安全边界', () => {
  it('元数据地址被拒绝，turn 失败且不泄漏上游 Key', async () => {
    const daemon = await setup();
    const created = await daemon.client.upsertCustomProvider({
      name: 'Metadata Provider',
      apiKey: 'metadata-secret',
      endpoints: [
        {
          protocol: Protocol.ANTHROPIC_MESSAGES,
          baseUrl: 'http://169.254.169.254',
        },
      ],
      models: [
        {
          modelId: 'metadata-model',
          upstreamModelId: 'metadata-upstream',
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
    const providerId = created.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;

    const session = await daemon.client.createSession({
      agentId: 'fake-gateway-agent',
      model: { providerId, modelId: 'metadata-model' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = session.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const stream = openEventStream(daemon.client, sessionId);
    await daemon.client.startTurn({
      sessionId,
      clientTurnId: 'ssrf-turn',
      input: 'hello prompt',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.failed'));
    await stream.done;
    await stream.run;
    const failed = stream.events.find((event) => event.type === 'turn.failed');
    expect(payloadOf(failed ?? stream.events[0]!)).toMatchObject({
      code: 'permission_denied',
    });
    const serialized = JSON.stringify(stream.events);
    expect(serialized).not.toContain('metadata-secret');
    expect(serialized).not.toContain('Authorization');
    const loaded = await daemon.client.getSession({ sessionId });
    expect(loaded.session?.title).toBe('hello prompt');
    const durable = await readSessionEvents(daemon.client, sessionId);
    expect(userTexts(durable)).toEqual(['hello prompt']);
  });
});
