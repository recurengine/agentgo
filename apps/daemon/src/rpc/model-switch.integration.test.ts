import { afterEach, describe, expect, it } from 'vitest';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { ConnectError } from '@connectrpc/connect';
import {
  EffortLevel,
  Protocol,
  SessionStatus,
  SwitchEffectiveAt,
  SwitchStrategy,
} from '@agentgo/proto/daemon';
import {
  openEventStream,
  payloadOf,
  waitFor,
} from '../../../../tests/harness/index.js';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { ProviderService } from '../providers/service.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(scenario = 'happy'): Promise<TestDaemon> {
  const instance = await startTestDaemon(scenario);
  daemons.push(instance);
  return instance;
}

function providerInput(name = 'Custom') {
  return {
    name,
    apiKey: 'sk-provider-secret',
    endpoints: [
      { protocol: Protocol.ANTHROPIC_MESSAGES, baseUrl: 'https://api.example.com/anthropic' },
    ],
    models: [
      {
        modelId: 'custom-model',
        upstreamModelId: 'upstream-custom',
        capabilities: {
          toolCalling: true,
          vision: false,
          reasoning: false,
          contextWindow: 128_000n,
          effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM],
        },
        bindings: [{ protocol: Protocol.ANTHROPIC_MESSAGES }],
      },
    ],
  };
}

describe('[model-switching/set-live-current-turn] 运行中 live 切模型', () => {
  it('不中断当前轮，快照不变但完成事件归属新模型', async () => {
    const testDaemon = await daemon('slow');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    expect(created.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(created.session?.desiredEffort).toBe(EffortLevel.MEDIUM);

    const first = openEventStream(testDaemon.client, sessionId);
    const started = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'model-turn-1',
      input: 'slow',
    });
    expect(started.snapshot?.model?.modelId).toBe('fake-model-a');
    await waitFor(() => first.events.find((event) => event.type === 'turn.started'));

    const changed = await testDaemon.client.setSessionModel({
      sessionId,
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
      clientRequestId: 'model-request-1',
    });
    expect(changed.effectiveAt).toBe(SwitchEffectiveAt.CURRENT_TURN);
    expect(changed.strategy).toBe(SwitchStrategy.LIVE);
    expect(changed.turnId).toBe(started.turn?.id);
    expect(changed.effortAdjusted).toBe(false);
    const duplicate = await testDaemon.client.setSessionModel({
      sessionId,
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
      clientRequestId: 'model-request-1',
    });
    expect(duplicate).toMatchObject({
      effectiveAt: SwitchEffectiveAt.CURRENT_TURN,
      strategy: SwitchStrategy.LIVE,
      turnId: started.turn?.id,
    });

    const midTurn = await testDaemon.client.getSession({ sessionId });
    expect(midTurn.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(midTurn.session?.desiredEffort).toBe(EffortLevel.HIGH);
    expect(started.snapshot?.model?.modelId).toBe('fake-model-a');

    await waitFor(() => first.events.find((event) => event.type === 'turn.completed'));
    await first.done;
    await first.run;
    const completed = first.events.find((event) => event.type === 'turn.completed');
    expect(payloadOf(completed ?? first.events[0]!)).toMatchObject({
      modelRef: { providerId: 'fake', modelId: 'fake-model-b' },
      route: 'native',
      fallback: false,
    });

    const lastSeq = first.events.at(-1)?.seq ?? 0;
    const second = openEventStream(testDaemon.client, sessionId, lastSeq);
    const secondStarted = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'model-turn-2',
      input: 'slow',
    });
    expect(secondStarted.snapshot?.model?.modelId).toBe('fake-model-b');
    expect(secondStarted.snapshot?.effort).toBe(EffortLevel.HIGH);
    await waitFor(() => second.events.find((event) => event.type === 'turn.completed'));
    await second.done;
    await second.run;
    const secondCompleted = second.events.find((event) => event.type === 'turn.completed');
    expect(payloadOf(secondCompleted ?? second.events[0]!)).toMatchObject({
      modelRef: { providerId: 'fake', modelId: 'fake-model-b' },
    });
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
  });
});

describe('[model-switching/set-restart-current-turn] 运行中 restart 切模型', () => {
  it('取消旧轮并以新模型续跑，不写重复用户行', async () => {
    const testDaemon = await daemon('restartable');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent-b' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    expect(created.session?.desiredModel?.modelId).toBe('fake-model-a');

    const first = openEventStream(testDaemon.client, sessionId);
    const started = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'restart-turn-1',
      input: 'restartable',
    });
    await waitFor(() => first.events.find((event) => event.type === 'turn.started'));

    const changed = await testDaemon.client.setSessionModel({
      sessionId,
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
      clientRequestId: 'restart-model-request-1',
    });
    expect(changed.effectiveAt).toBe(SwitchEffectiveAt.CURRENT_TURN);
    expect(changed.strategy).toBe(SwitchStrategy.RESTART);
    expect(changed.turnId).not.toBe(started.turn?.id);
    expect(changed.turnId).not.toBe('');

    await waitFor(() =>
      first.events.find(
        (event) =>
          event.type === 'turn.canceled' &&
          payloadOf(event).turnId === started.turn?.id,
      ),
    );
    await waitFor(async () => {
      const page = await testDaemon.client.listSessionEvents({
        sessionId,
        afterSeq: 0n,
        limit: 500,
      });
      return page.events.find(
        (event) => event.type === 'turn.started' && event.turnId === changed.turnId,
      );
    });
    await waitFor(async () => {
      const page = await testDaemon.client.listSessionEvents({
        sessionId,
        afterSeq: 0n,
        limit: 500,
      });
      return page.events.find(
        (event) => event.type === 'turn.completed' && event.turnId === changed.turnId,
      );
    });
    await waitFor(async () => {
      const current = await testDaemon.client.getSession({ sessionId });
      return current.session?.status === SessionStatus.COMPLETED;
    });

    const page = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 500,
    });
    const userRows = page.events.filter((event) => event.type === 'user');
    expect(userRows).toHaveLength(1);
    const startedEvent = page.events.find(
      (event) => event.type === 'turn.started' && event.turnId === changed.turnId,
    );
    expect(JSON.parse(startedEvent?.payloadJson ?? '{}')).toMatchObject({
      snapshot: { modelRef: { providerId: 'fake', modelId: 'fake-model-b' } },
    });
  });
});

describe('[model-switching/per-turn-override] 单轮覆盖', () => {
  it('本轮 override 优先于 desired，desired 不变', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({
      agentId: 'fake-agent',
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
    });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const started = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'override-turn',
      input: 'hello',
      modelOverride: { providerId: 'fake', modelId: 'fake-model-a' },
      effortOverride: EffortLevel.LOW,
    });
    expect(started.snapshot?.model?.modelId).toBe('fake-model-a');
    expect(started.snapshot?.effort).toBe(EffortLevel.LOW);
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.HIGH);
  });
});

describe('[model-switching/effort-nearest-lower] effort 调整', () => {
  it('切到不支持 high 的模型时选择 medium 并标记调整', async () => {
    const testDaemon = await daemon('happy');
    const provider = await testDaemon.client.upsertCustomProvider(providerInput());
    const providerId = provider.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;
    const created = await testDaemon.client.createSession({ agentId: 'fake-gateway-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const changed = await testDaemon.client.setSessionModel({
      sessionId,
      model: { providerId, modelId: 'custom-model' },
      effort: EffortLevel.HIGH,
      clientRequestId: 'effort-request',
    });
    expect(changed.effortAdjusted).toBe(true);
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.MEDIUM);
  });
});

describe('[model-switching/default-model-new-session] 默认模型', () => {
  it('修改默认模型只影响新会话', async () => {
    const testDaemon = await daemon('happy');
    const existing = await testDaemon.client.createSession({
      agentId: 'fake-agent',
      model: { providerId: 'fake', modelId: 'fake-model-a' },
      effort: EffortLevel.LOW,
    });
    const existingId = existing.session?.id;
    expect(existingId).toBeDefined();
    if (existingId === undefined) return;
    await testDaemon.client.setDefaultModel({
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
    });
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    expect(created.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(created.session?.desiredEffort).toBe(EffortLevel.HIGH);
    const loaded = await testDaemon.client.getSession({ sessionId: existingId });
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.LOW);
  });
});

describe('[model-switching/default-model-read] 读取默认模型', () => {
  it('未配置时 configured=false，配置后返回准确值', async () => {
    const testDaemon = await daemon('happy');
    const before = await testDaemon.client.getDefaultModel({});
    expect(before.configured).toBe(false);
    expect(before.model).toBeUndefined();

    await testDaemon.client.setDefaultModel({
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
    });
    const after = await testDaemon.client.getDefaultModel({});
    expect(after.configured).toBe(true);
    expect(after.model).toMatchObject({ providerId: 'fake', modelId: 'fake-model-b' });
    expect(after.effort).toBe(EffortLevel.HIGH);
  });
});

describe('[model-switching/default-model-clear] 清除默认模型', () => {
  it('清除后新会话走隐式解析，既有会话不变', async () => {
    const testDaemon = await daemon('happy');
    const existing = await testDaemon.client.createSession({
      agentId: 'fake-agent',
      model: { providerId: 'fake', modelId: 'fake-model-a' },
      effort: EffortLevel.LOW,
    });
    await testDaemon.client.setDefaultModel({
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
    });

    await testDaemon.client.clearDefaultModel({});
    const after = await testDaemon.client.getDefaultModel({});
    expect(after.configured).toBe(false);

    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    expect(created.session?.desiredModel?.modelId).toBe('fake-model-a');
    const loaded = await testDaemon.client.getSession({
      sessionId: existing.session?.id ?? '',
    });
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.LOW);
  });
});

describe('[model-switching/default-model-persist-restart] 默认模型跨重启', () => {
  it('新实例从同一数据库读取已配置默认', async () => {
    const testDaemon = await daemon('happy');
    await testDaemon.client.setDefaultModel({
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
    });

    const restarted = new ProviderService(testDaemon.handle.db, testDaemon.vault);
    expect(restarted.configuredDefaultModel()).toMatchObject({
      modelRef: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: 'high',
    });
  });
});

describe('[model-switching/default-model-cross-agent] 跨 Agent 默认模型', () => {
  it('其他 Agent 的内置默认不应用到目标 Agent', async () => {
    const testDaemon = await daemon();
    await testDaemon.client.setDefaultModel({
      model: { providerId: 'anthropic', modelId: 'default' },
      effort: EffortLevel.MEDIUM,
    });
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    expect(created.session?.desiredModel).toMatchObject({
      providerId: 'fake',
      modelId: 'fake-model-a',
    });
  });
});

describe('[session-chat/agent-switch-model-preflight] 切换 Agent 预检', () => {
  it('目标 Agent 不支持当前模型时拒绝切换', async () => {
    const testDaemon = await daemon('happy');
    const provider = await testDaemon.client.upsertCustomProvider({
      name: 'Responses Only',
      apiKey: 'sk-provider-secret',
      endpoints: [
        {
          protocol: Protocol.OPENAI_RESPONSES,
          baseUrl: 'https://api.example.com/v1',
        },
      ],
      models: [
        {
          modelId: 'responses-model',
          upstreamModelId: 'upstream-responses',
          capabilities: {
            toolCalling: true,
            vision: false,
            reasoning: false,
            contextWindow: 128_000n,
            effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
          },
          bindings: [{ protocol: Protocol.OPENAI_RESPONSES }],
        },
      ],
    });
    const providerId = provider.provider?.providerId;
    expect(providerId).toBeDefined();
    if (providerId === undefined) return;
    const created = await testDaemon.client.createSession({
      agentId: 'codex',
      model: { providerId, modelId: 'responses-model' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    let error: unknown;
    try {
      await testDaemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.agentId).toBe('codex');
    expect(loaded.session?.desiredModel?.modelId).toBe('responses-model');
  });

  it('未携带模型时跨 Agent 内置模型被拒绝', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({
      agentId: 'codex',
      model: { providerId: 'openai', modelId: 'gpt-6.2-sol' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = created.session?.id ?? '';
    expect(sessionId).not.toBe('');

    let error: unknown;
    try {
      await testDaemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.agentId).toBe('codex');
    expect(loaded.session?.desiredModel?.modelId).toBe('gpt-6.2-sol');
  });
});

describe('[model-switching/session-write-serialized] 会话写入串行化', () => {
  it('并发切模型与切 Agent 不互相覆盖', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    expect(sessionId).not.toBe('');

    await Promise.all([
      testDaemon.client.setSessionModel({
        sessionId,
        model: { providerId: 'fake', modelId: 'fake-model-b' },
        effort: EffortLevel.HIGH,
        clientRequestId: 'concurrent-model-change',
      }),
      testDaemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' }),
    ]);

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.agentId).toBe('fake-agent-b');
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.HIGH);
  });

  it('失败请求不阻塞后续写入', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    expect(sessionId).not.toBe('');

    let error: unknown;
    try {
      await testDaemon.client.setSessionModel({
        sessionId,
        model: { providerId: 'anthropic', modelId: 'claude-opus-5-5' },
        effort: EffortLevel.HIGH,
        clientRequestId: 'failing-model-change',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);

    await testDaemon.client.setSessionMode({ sessionId, mode: 'plan' });
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('plan');
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-a');
  });
});

describe('[session-chat/agent-switch-model-atomic] 原子切换', () => {
  it('携带目标模型时 Agent、模型与 effort 一起生效', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    expect(sessionId).not.toBe('');

    const switched = await testDaemon.client.setSessionAgent({
      sessionId,
      agentId: 'fake-agent-b',
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
    });
    expect(switched.session?.agentId).toBe('fake-agent-b');
    expect(switched.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(switched.session?.desiredEffort).toBe(EffortLevel.HIGH);

    const page = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 500,
    });
    const types = page.events.map((event) => event.type);
    expect(types).toContain('session.agent.changed');
    expect(types).toContain('session.model.changed');
    expect(types).toContain('session.effort.changed');

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.agentId).toBe('fake-agent-b');
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-b');
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.HIGH);
  });
});

describe('[session-chat/agent-switch-model-atomic-rejected] 原子切换拒绝', () => {
  it('目标模型对目标 Agent 不可用时拒绝且状态不变', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    expect(sessionId).not.toBe('');

    let error: unknown;
    try {
      await testDaemon.client.setSessionAgent({
        sessionId,
        agentId: 'codex',
        model: { providerId: 'fake', modelId: 'fake-model-b' },
        effort: EffortLevel.HIGH,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.agentId).toBe('fake-agent');
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.MEDIUM);
  });
});

describe('[model-switching/cross-agent-builtin-turn-blocked] 跨 Agent 模型发送门禁', () => {
  it('跨 Agent 内置模型在 StartTurn 被拒绝且不产生 turn', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({
      agentId: 'codex',
      model: { providerId: 'openai', modelId: 'gpt-6.2-sol' },
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = created.session?.id ?? '';
    expect(sessionId).not.toBe('');

    // Simulate a session persisted before the cross-agent availability gate.
    testDaemon.handle.db
      .prepare('UPDATE session SET agent_id = ? WHERE id = ?')
      .run('fake-agent', sessionId);

    let error: unknown;
    try {
      await testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'cross-agent-turn',
        input: 'hello',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
    expect(loaded.session?.desiredModel?.modelId).toBe('gpt-6.2-sol');
  });
});

describe('[model-switching/set-live-failure-rollback] live 失败回滚', () => {
  it('返回错误且 desired 保持原值', async () => {
    const testDaemon = await startTestDaemon({
      scenario: 'slow',
      env: { FAKE_AGENT_SWITCH_MODEL_ERROR: 'model control failed' },
    });
    daemons.push(testDaemon);
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'model-fail-1',
      input: 'slow',
    });

    let error: unknown;
    try {
      await testDaemon.client.setSessionModel({
        sessionId,
        model: { providerId: 'fake', modelId: 'fake-model-b' },
        effort: EffortLevel.HIGH,
        clientRequestId: 'model-fail-request-1',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    expect((error as ConnectError).message).toContain('model control failed');
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredModel?.modelId).toBe('fake-model-a');
    expect(loaded.session?.desiredEffort).toBe(EffortLevel.MEDIUM);
    await testDaemon.client.interruptTurn({ sessionId });
  });
});

describe('[events/model-changed-auto-fallback] 自动回退事件标记', () => {
  it('auto_fallback 请求标记事件 reason，手动切换仍为 user', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    expect(sessionId).not.toBe('');

    await testDaemon.client.setSessionModel({
      sessionId,
      model: { providerId: 'fake', modelId: 'fake-model-b' },
      effort: EffortLevel.HIGH,
      clientRequestId: 'auto-fallback-request-1',
      autoFallback: true,
    });
    await testDaemon.client.setSessionModel({
      sessionId,
      model: { providerId: 'fake', modelId: 'fake-model-a' },
      effort: EffortLevel.MEDIUM,
      clientRequestId: 'manual-request-1',
    });

    const page = await testDaemon.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 500,
    });
    const changes = page.events
      .filter((event) => event.type === 'session.model.changed')
      .map(
        (event) =>
          JSON.parse(event.payloadJson) as {
            reason?: string;
            model?: { modelId?: string };
          },
      );
    expect(changes.map((change) => [change.model?.modelId, change.reason])).toEqual([
      ['fake-model-b', 'auto_fallback'],
      ['fake-model-a', 'user'],
    ]);
  });
});
