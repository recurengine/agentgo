import { afterEach, describe, expect, it } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import { DaemonErrorCode, SwitchEffectiveAt, SwitchStrategy } from '@agentgo/proto/daemon';
import type { Event } from '@agentgo/client/daemon';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle } from '../testing/projection.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(scenario = 'happy'): Promise<TestDaemon> {
  const instance = await startTestDaemon(scenario);
  daemons.push(instance);
  return instance;
}

async function events(instance: TestDaemon, sessionId: string): Promise<Event[]> {
  const page = await instance.client.listSessionEvents({ sessionId, afterSeq: 0n, limit: 500 });
  return page.events;
}

function payload(event: Event): Record<string, unknown> {
  return JSON.parse(event.payloadJson) as Record<string, unknown>;
}

describe('[agent-modes/session] 会话模式创建与读取', () => {
  it('未指定时使用 Agent 首个模式；显式模式被持久化', async () => {
    const instance = await daemon();
    const byDefault = await instance.client.createSession({ agentId: 'fake-agent' });
    expect(byDefault.session?.desiredMode).toBe('default');

    const explicit = await instance.client.createSession({
      agentId: 'fake-agent',
      mode: 'plan',
    });
    expect(explicit.session?.desiredMode).toBe('plan');
    const fetched = await instance.client.getSession({ sessionId: explicit.session?.id ?? '' });
    expect(fetched.session?.desiredMode).toBe('plan');
  });

  it('未声明模式的 Agent 不保存模式', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent-no-modes' });
    expect(created.session?.desiredMode).toBe('');
  });

  it('拒绝创建时传入未声明模式', async () => {
    const instance = await daemon();
    let error: unknown;
    try {
      await instance.client.createSession({ agentId: 'fake-agent', mode: 'readOnly' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.INVALID_ARGUMENT);
  });
});

describe('[agent-modes/set] SetSessionMode 下一轮生效', () => {
  it('更新 desired 模式并发出下一轮生效事件', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    const reply = await instance.client.setSessionMode({ sessionId, mode: 'plan' });
    expect(reply.effectiveAt).toBe(SwitchEffectiveAt.NEXT_TURN);
    expect(reply.strategy).toBe(SwitchStrategy.NONE);

    const fetched = await instance.client.getSession({ sessionId });
    expect(fetched.session?.desiredMode).toBe('plan');
    const changed = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(changed).toHaveLength(1);
    expect(payload(changed[0] as Event)).toMatchObject({
      mode: 'plan',
      previousMode: 'default',
      effectiveAt: 'next_turn',
    });
  });

  it('相同模式重复提交不产生重复事件', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    await instance.client.setSessionMode({ sessionId, mode: 'plan' });
    await instance.client.setSessionMode({ sessionId, mode: 'plan' });
    const changed = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(changed).toHaveLength(1);
  });

  it('拒绝未声明模式且保持 desired 不变', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    let error: unknown;
    try {
      await instance.client.setSessionMode({ sessionId, mode: 'readOnly' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.INVALID_ARGUMENT);
    const fetched = await instance.client.getSession({ sessionId });
    expect(fetched.session?.desiredMode).toBe('default');
  });

  it('无模式 Agent 拒绝设置模式', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent-no-modes' });
    let error: unknown;
    try {
      await instance.client.setSessionMode({
        sessionId: created.session?.id ?? '',
        mode: 'plan',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
  });
});

describe('[agent-modes/snapshot] TurnSnapshot 冻结模式', () => {
  it('StartTurn 响应与 turn.started 使用同一模式', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    await instance.client.setSessionMode({ sessionId, mode: 'plan' });
    const started = await instance.client.startTurn({
      sessionId,
      clientTurnId: 'mode-turn-1',
      input: 'hello',
    });
    expect(started.snapshot?.mode).toBe('plan');
    await waitForIdle(instance, sessionId);

    const startedEvent = (await events(instance, sessionId)).find(
      (event) => event.type === 'turn.started',
    );
    expect(startedEvent).toBeDefined();
    const snapshot = payload(startedEvent as Event).snapshot as Record<string, unknown>;
    expect(snapshot.mode).toBe('plan');
  });

  it('运行中切换模式不改变当前 turn 快照', async () => {
    const instance = await daemon('slow');
    const created = await instance.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    const started = await instance.client.startTurn({
      sessionId,
      clientTurnId: 'mode-slow-1',
      input: 'slow',
    });
    expect(started.snapshot?.mode).toBe('default');
    await instance.client.setSessionMode({ sessionId, mode: 'plan' });
    await instance.client.interruptTurn({ sessionId });
    await waitForIdle(instance, sessionId);

    const next = await instance.client.startTurn({
      sessionId,
      clientTurnId: 'mode-slow-2',
      input: 'hello',
    });
    expect(next.snapshot?.mode).toBe('plan');
    await waitForIdle(instance, sessionId);
  });
});

describe('[agent-modes/agent-switch] Agent 切换保留或重置', () => {
  it('目标 Agent 支持时保留模式', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent', mode: 'plan' });
    const sessionId = created.session?.id ?? '';
    const switched = await instance.client.setSessionAgent({
      sessionId,
      agentId: 'fake-agent-b',
    });
    expect(switched.session?.desiredMode).toBe('plan');
    const modeEvents = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(modeEvents).toHaveLength(0);
  });

  it('目标不支持时重置为首个模式并发出原因', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent', mode: 'auto' });
    const sessionId = created.session?.id ?? '';
    const switched = await instance.client.setSessionAgent({
      sessionId,
      agentId: 'fake-agent-b',
    });
    expect(switched.session?.desiredMode).toBe('default');
    const changed = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(changed).toHaveLength(1);
    expect(payload(changed[0] as Event)).toMatchObject({
      mode: 'default',
      previousMode: 'auto',
      reason: 'agent_switch',
      effectiveAt: 'next_turn',
    });
  });

  it('目标无模式时清空模式', async () => {
    const instance = await daemon();
    const created = await instance.client.createSession({ agentId: 'fake-agent', mode: 'plan' });
    const sessionId = created.session?.id ?? '';
    const switched = await instance.client.setSessionAgent({
      sessionId,
      agentId: 'fake-agent-no-modes',
    });
    expect(switched.session?.desiredMode).toBe('');
    const changed = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(payload(changed[0] as Event)).toMatchObject({
      mode: '',
      previousMode: 'plan',
      reason: 'agent_switch',
    });
  });
});

describe('[session-chat/set-mode-live] 运行中 live 切模式', () => {
  it('不中断当前轮并标记 current_turn', async () => {
    const instance = await daemon('slow');
    const created = await instance.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    const started = await instance.client.startTurn({
      sessionId,
      clientTurnId: 'mode-live-1',
      input: 'slow',
    });
    const reply = await instance.client.setSessionMode({ sessionId, mode: 'plan' });
    expect(reply.effectiveAt).toBe(SwitchEffectiveAt.CURRENT_TURN);
    expect(reply.strategy).toBe(SwitchStrategy.LIVE);
    expect(reply.turnId).toBe(started.turn?.id);

    const changed = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(payload(changed.at(-1) as Event)).toMatchObject({
      mode: 'plan',
      effectiveAt: 'current_turn',
      reason: 'user',
      restart: false,
      turnId: started.turn?.id,
    });
    const active = await instance.client.getSession({ sessionId });
    expect(active.session?.status).toBe(2);
    await instance.client.interruptTurn({ sessionId });
    await waitForIdle(instance, sessionId);
  });
});

describe('[session-chat/set-mode-restart] 运行中 restart 切模式', () => {
  it('取消旧轮并以新模式续跑，不写重复用户行', async () => {
    const instance = await daemon('restartable');
    const created = await instance.client.createSession({ agentId: 'fake-agent-b' });
    const sessionId = created.session?.id ?? '';
    const started = await instance.client.startTurn({
      sessionId,
      clientTurnId: 'mode-restart-1',
      input: 'restartable',
    });
    const reply = await instance.client.setSessionMode({ sessionId, mode: 'plan' });
    expect(reply.effectiveAt).toBe(SwitchEffectiveAt.CURRENT_TURN);
    expect(reply.strategy).toBe(SwitchStrategy.RESTART);
    expect(reply.turnId).not.toBe(started.turn?.id);
    expect(reply.turnId).not.toBe('');

    const page = await instance.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 500,
    });
    const canceled = page.events.find(
      (event) => event.type === 'turn.canceled' && event.turnId === started.turn?.id,
    );
    expect(canceled).toBeDefined();
    const startedAgain = page.events.find(
      (event) => event.type === 'turn.started' && event.turnId === reply.turnId,
    );
    expect(startedAgain).toBeDefined();
    expect(JSON.parse(startedAgain?.payloadJson ?? '{}')).toMatchObject({
      snapshot: { mode: 'plan' },
    });
    const userRows = page.events.filter((event) => event.type === 'user');
    expect(userRows).toHaveLength(1);
    await waitForIdle(instance, sessionId);
    // The restarted continuation reuses the user row but must still mirror
    // its provider output into the durable transcript.
    const done = await instance.client.listSessionEvents({
      sessionId,
      afterSeq: 0n,
      limit: 500,
    });
    const continuationLines = done.events.filter(
      (event) =>
        event.rowKind === 'line' &&
        event.type === 'assistant' &&
        event.turnId === reply.turnId,
    );
    expect(continuationLines.length).toBeGreaterThan(0);
    expect(continuationLines.map((event) => event.payloadJson).join('')).toContain(
      'working',
    );
  });
});

describe('[events/mode-changed-agent-observed] Agent 观测校正模式', () => {
  it('按观测更新 desired 并去重', async () => {
    const instance = await daemon('mode-observed');
    const created = await instance.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    expect(created.session?.desiredMode).toBe('default');

    await instance.client.startTurn({
      sessionId,
      clientTurnId: 'observe-turn-1',
      input: 'observe',
    });
    await waitForIdle(instance, sessionId);
    const observed = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(observed).toHaveLength(1);
    expect(payload(observed[0] as Event)).toMatchObject({
      mode: 'plan',
      previousMode: 'default',
      effectiveAt: 'current_turn',
      reason: 'agent_observed',
      restart: false,
    });

    await instance.client.startTurn({
      sessionId,
      clientTurnId: 'observe-turn-2',
      input: 'observe again',
    });
    await waitForIdle(instance, sessionId);
    const after = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(after).toHaveLength(1);
    const loaded = await instance.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('plan');
  });
});

describe('[session-chat/set-mode-live-failure] live 失败回滚', () => {
  it('返回错误且不写 desired、不产生变更事件', async () => {
    const instance = await startTestDaemon({
      scenario: 'slow',
      env: { FAKE_AGENT_SWITCH_MODE_ERROR: 'mode control failed' },
    });
    daemons.push(instance);
    const created = await instance.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id ?? '';
    await instance.client.startTurn({
      sessionId,
      clientTurnId: 'mode-fail-1',
      input: 'slow',
    });

    let error: unknown;
    try {
      await instance.client.setSessionMode({ sessionId, mode: 'plan' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    expect((error as ConnectError).message).toContain('mode control failed');
    const loaded = await instance.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('default');
    const changed = (await events(instance, sessionId)).filter(
      (event) => event.type === 'session.mode.changed',
    );
    expect(changed).toHaveLength(0);
    await instance.client.interruptTurn({ sessionId });
    await waitForIdle(instance, sessionId);
  });
});
