import { afterEach, describe, expect, it } from 'vitest';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { ConnectError } from '@connectrpc/connect';
import {
  AvailabilityState,
  EffortLevel,
  Protocol,
} from '@agentgo/proto/daemon';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon('happy');
  daemons.push(instance);
  return instance;
}

function providerInput() {
  return {
    name: 'Gateway Provider',
    apiKey: 'sk-upstream-secret',
    endpoints: [
      {
        protocol: Protocol.ANTHROPIC_MESSAGES,
        baseUrl: 'https://api.example.com/anthropic',
      },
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
  };
}

describe('[provider-adapters/gateway-unsupported-fails-closed] Agent 不支持网关', () => {
  it('不支持 gateway 路由的 Agent 不能创建 gateway 模型会话', async () => {
    const testDaemon = await daemon();
    const provider = await testDaemon.client.upsertCustomProvider(providerInput());
    const providerId = provider.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;

    const listed = await testDaemon.client.listModels({ agentId: 'fake-agent' });
    const entry = listed.models.find((item) => item.model?.providerId === providerId);
    expect(entry?.state).toBe(AvailabilityState.UNAVAILABLE);
    expect(entry?.reasons).toContain('gateway_unsupported');

    let error: unknown;
    try {
      await testDaemon.client.createSession({
        agentId: 'fake-agent',
        model: { providerId, modelId: 'gateway-model' },
        effort: EffortLevel.MEDIUM,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
  });
});
