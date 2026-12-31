import { afterEach, describe, expect, it } from 'vitest';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { ConnectError } from '@connectrpc/connect';
import {
  AvailabilityState,
  EffortLevel,
  Protocol,
  Route,
} from '@agentgo/proto/daemon';
import type { NativeAuthStatus } from '@agentgo/llm/model';
import type { NativeAuthProbe } from '../agents/login.js';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

function mutableProbe(initial: NativeAuthStatus): {
  probe: NativeAuthProbe;
  set(status: NativeAuthStatus): void;
} {
  let status = initial;
  return {
    probe: {
      async statusFor() {
        return status;
      },
      invalidate() {
        // static status
      },
    },
    set(next) {
      status = next;
    },
  };
}

async function daemon(probe: NativeAuthProbe): Promise<TestDaemon> {
  const instance = await startTestDaemon({ scenario: 'happy', loginProbe: probe });
  daemons.push(instance);
  return instance;
}

function officialModel() {
  return { providerId: 'fake', modelId: 'fake-model-a' };
}

function relayProviderInput(
  modelId = 'relay-model',
  effortLevels: EffortLevel[] = [EffortLevel.LOW, EffortLevel.MEDIUM],
) {
  return {
    name: 'Relay',
    apiKey: 'sk-relay-secret',
    endpoints: [
      {
        protocol: Protocol.ANTHROPIC_MESSAGES,
        baseUrl: 'https://api.example.com/anthropic',
      },
    ],
    models: [
      {
        modelId,
        upstreamModelId: `${modelId}-upstream`,
        capabilities: {
          toolCalling: true,
          vision: false,
          reasoning: false,
          contextWindow: 128_000n,
          effortLevels,
        },
        bindings: [{ protocol: Protocol.ANTHROPIC_MESSAGES }],
      },
    ],
  };
}

async function seedRelay(
  testDaemon: TestDaemon,
  options: { modelId?: string; effortLevels?: EffortLevel[] } = {},
): Promise<string> {
  const created = await testDaemon.client.upsertCustomProvider(
    relayProviderInput(options.modelId, options.effortLevels),
  );
  const providerId = created.provider?.providerId;
  if (providerId === undefined || providerId.length === 0) {
    throw new Error('relay provider was not created');
  }
  return providerId;
}

describe('[model-switching/native-auth-preflight] 官方登录态门禁', () => {
  it('未登录时 ListModels 标记官方模型不可用', async () => {
    const state = mutableProbe('unauthenticated');
    const testDaemon = await daemon(state.probe);
    const models = await testDaemon.client.listModels({ agentId: 'fake-gateway-agent' });
    const official = models.models.find(
      (item) => item.model?.providerId === 'fake',
    );
    expect(official?.state).toBe(AvailabilityState.UNAVAILABLE);
    expect(official?.reasons).toContain('agent_not_authenticated');
    expect(official?.route).toBe(Route.NATIVE);
  });

  it('unknown 不阻塞官方模型', async () => {
    const state = mutableProbe('unknown');
    const testDaemon = await daemon(state.probe);
    const models = await testDaemon.client.listModels({ agentId: 'fake-gateway-agent' });
    const official = models.models.find(
      (item) => item.model?.providerId === 'fake',
    );
    expect(official?.state).toBe(AvailabilityState.AVAILABLE);
    expect(official?.route).toBe(Route.NATIVE);
  });

  it('未登录时显式官方模型的创建、切换模型与启动 turn 被拒绝', async () => {
    const state = mutableProbe('authenticated');
    const testDaemon = await daemon(state.probe);
    const created = await testDaemon.client.createSession({
      agentId: 'fake-gateway-agent',
      model: officialModel(),
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    state.set('unauthenticated');

    let createError: unknown;
    try {
      await testDaemon.client.createSession({
        agentId: 'fake-gateway-agent',
        model: officialModel(),
        effort: EffortLevel.MEDIUM,
      });
    } catch (error) {
      createError = error;
    }
    expect(createError).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(createError)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    expect((createError as ConnectError).message).toContain('agent_not_authenticated');

    let modelError: unknown;
    try {
      await testDaemon.client.setSessionModel({
        sessionId,
        model: { providerId: 'fake', modelId: 'fake-model-b' },
        effort: EffortLevel.MEDIUM,
        clientRequestId: 'native-auth-set-model',
      });
    } catch (error) {
      modelError = error;
    }
    expect(modelError).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(modelError)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    expect((modelError as ConnectError).message).toContain('agent_not_authenticated');

    let turnError: unknown;
    try {
      await testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'native-auth-turn',
        input: 'hello',
      });
    } catch (error) {
      turnError = error;
    }
    expect(turnError).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(turnError)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    expect((turnError as ConnectError).message).toContain('agent_not_authenticated');
  });
});

describe('[model-switching/implicit-default-available] 未指定模型时选择可用供应商', () => {
  it('官方未登录时回退到已添加供应商的可用模型', async () => {
    const state = mutableProbe('unauthenticated');
    const testDaemon = await daemon(state.probe);
    const relayId = await seedRelay(testDaemon);

    const listed = await testDaemon.client.listModels({ agentId: 'fake-gateway-agent' });
    const official = listed.models.find((item) => item.model?.providerId === 'fake');
    expect(official?.state).toBe(AvailabilityState.UNAVAILABLE);
    expect(official?.reasons).toContain('agent_not_authenticated');
    const relay = listed.models.find((item) => item.model?.providerId === relayId);
    expect(relay?.state).toBe(AvailabilityState.AVAILABLE);
    expect(relay?.route).toBe(Route.GATEWAY);

    const created = await testDaemon.client.createSession({ agentId: 'fake-gateway-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    expect(created.session?.desiredModel?.providerId).toBe(relayId);
    expect(created.session?.desiredModel?.modelId).toBe('relay-model');
    expect(created.session?.desiredEffort).toBe(EffortLevel.MEDIUM);
    expect(testDaemon.handle.manager.getSession(sessionId).desiredSource).toBe('default');
  });

  it('gateway 不可用的模型不会被选为默认', async () => {
    const state = mutableProbe('unauthenticated');
    const testDaemon = await daemon(state.probe);
    const relayId = await seedRelay(testDaemon);

    const listed = await testDaemon.client.listModels({ agentId: 'fake-agent' });
    const relay = listed.models.find((item) => item.model?.providerId === relayId);
    expect(relay?.state).toBe(AvailabilityState.UNAVAILABLE);
    expect(relay?.reasons).toContain('gateway_unsupported');

    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    expect(created.session?.desiredModel?.providerId).toBe('fake');
    expect(created.session?.desiredModel?.modelId).toBe('fake-model-a');
  });
});

describe('[model-switching/implicit-default-configured-unavailable] 已配置默认不可用时继续回退', () => {
  it('跳过不可用的已配置默认并就近向下钳制 effort', async () => {
    const state = mutableProbe('unauthenticated');
    const testDaemon = await daemon(state.probe);
    const relayId = await seedRelay(testDaemon);

    await testDaemon.client.setDefaultModel({
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
    });

    const created = await testDaemon.client.createSession({ agentId: 'fake-gateway-agent' });
    expect(created.session?.desiredModel?.providerId).toBe(relayId);
    expect(created.session?.desiredModel?.modelId).toBe('relay-model');
    expect(created.session?.desiredEffort).toBe(EffortLevel.MEDIUM);
  });
});

describe('[model-switching/default-model-cross-agent] 跨 Agent 默认模型', () => {
  it('其他 Agent 的内置默认不生效并回退到可用模型', async () => {
    const state = mutableProbe('unauthenticated');
    const testDaemon = await daemon(state.probe);
    const relayId = await seedRelay(testDaemon);

    await testDaemon.client.setDefaultModel({
      model: { providerId: 'anthropic', modelId: 'default' },
      effort: EffortLevel.MEDIUM,
    });

    const created = await testDaemon.client.createSession({ agentId: 'fake-gateway-agent' });
    expect(created.session?.desiredModel?.providerId).toBe(relayId);
    expect(created.session?.desiredModel?.modelId).toBe('relay-model');
  });
});

describe('[model-switching/implicit-default-none] 无可用模型仍创建', () => {
  it('保留静态默认 desired，并在 StartTurn 时拒绝', async () => {
    const state = mutableProbe('unauthenticated');
    const testDaemon = await daemon(state.probe);

    const created = await testDaemon.client.createSession({ agentId: 'fake-gateway-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    expect(created.session?.desiredModel?.providerId).toBe('fake');
    expect(created.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(testDaemon.handle.manager.getSession(sessionId).desiredSource).toBe('default');

    const listed = await testDaemon.client.listModels({ agentId: 'fake-gateway-agent' });
    const official = listed.models.find((item) => item.model?.providerId === 'fake');
    expect(official?.state).toBe(AvailabilityState.UNAVAILABLE);
    expect(official?.reasons).toContain('agent_not_authenticated');

    let turnError: unknown;
    try {
      await testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'implicit-default-none-turn',
        input: 'hello',
      });
    } catch (error) {
      turnError = error;
    }
    expect(turnError).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(turnError)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    expect((turnError as ConnectError).message).toContain('agent_not_authenticated');
  });
});
