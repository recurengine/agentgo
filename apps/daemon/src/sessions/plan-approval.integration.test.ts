import { afterEach, describe, expect, it } from 'vitest';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { ConnectError } from '@connectrpc/connect';
import { SessionStatus, SwitchStrategy } from '@agentgo/proto/daemon';
import { openEventStream, payloadOf, waitFor } from '../../../../tests/harness/index.js';
import { expectDaemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(
  scenario: string,
  plan: 'in_turn' | 'post_turn',
  env: Record<string, string> = {},
): Promise<TestDaemon> {
  const instance = await startTestDaemon({
    scenario,
    env: { FAKE_AGENT_PLAN: plan, ...env },
  });
  daemons.push(instance);
  return instance;
}

async function createPlanSession(testDaemon: TestDaemon): Promise<string> {
  const created = await testDaemon.client.createSession({
    agentId: 'fake-agent',
    mode: 'plan',
  });
  const sessionId = created.session?.id;
  expect(sessionId).toBeDefined();
  if (sessionId === undefined) throw new Error('session was not created');
  return sessionId;
}

function eventIndex(events: Array<{ type: string }>, type: string): number {
  return events.findIndex((event) => event.type === type);
}

async function eventsOf(
  testDaemon: TestDaemon,
  sessionId: string,
): Promise<
  Array<{
    type: string;
    seq: number;
    sessionId: string;
    turnId: string;
    payload: Record<string, unknown>;
    rowKind: 'line' | 'daemon';
  }>
> {
  const page = await testDaemon.client.listSessionEvents({ sessionId, afterSeq: 0n });
  return page.events.map((event) => ({
    type: event.type,
    seq: Number(event.seq),
    sessionId: event.sessionId,
    turnId: event.turnId ?? '',
    payload: JSON.parse(event.payloadJson) as Record<string, unknown>,
    rowKind: event.rowKind === 'line' ? 'line' : 'daemon',
  }));
}

describe('[plan-approval/in-turn-requested] 回合内请求审批', () => {
  it('创建 pending 审批并阻塞 turn', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-turn-1',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    const requested = stream.events.find((event) => event.type === 'plan.approval.requested');
    const payload = payloadOf(requested!);
    expect(payload).toMatchObject({
      placement: 'in_turn',
      plan: '1. change code\n2. run tests',
      contextUsage: { usedTokens: 1200, windowTokens: 128000 },
    });
    expect(payload.options).toEqual([
      { id: 'auto', kind: 'approve', targetMode: 'auto' },
      { id: 'manual', kind: 'approve', targetMode: 'default' },
      { id: 'feedback', kind: 'feedback' },
    ]);
    const status = await testDaemon.client.getSession({ sessionId });
    expect(status.session?.status).toBe(SessionStatus.PENDING);
    expect(stream.events.some((event) => event.type === 'turn.completed')).toBe(false);
  });
});

describe('[plan-approval/claude-auto] 使用 auto 批准', () => {
  it('先切模式，再恢复 running 并完成同一 turn', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    const started = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-turn-auto',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    const requested = stream.events.find((event) => event.type === 'plan.approval.requested');
    const approvalId = String(payloadOf(requested!).approvalId);

    const replied = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'auto',
      feedback: '',
    });
    expect(replied.accepted).toBe(true);
    expect(replied.turnId).toBe(started.turn?.id);

    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;

    const requestedIndex = eventIndex(stream.events, 'plan.approval.requested');
    const modeIndex = eventIndex(stream.events, 'session.mode.changed');
    const runningIndex = stream.events.findIndex(
      (event, index) =>
        index > requestedIndex &&
        event.type === 'session.status.changed' &&
        payloadOf(event).status === 'running',
    );
    const resolvedIndex = eventIndex(stream.events, 'plan.approval.resolved');
    expect(modeIndex).toBeGreaterThan(-1);
    expect(modeIndex).toBeLessThan(runningIndex);
    expect(runningIndex).toBeLessThan(resolvedIndex);
    expect(payloadOf(stream.events[modeIndex]!)).toMatchObject({
      mode: 'auto',
      previousMode: 'plan',
      effectiveAt: 'current_turn',
      reason: 'plan_approval',
    });
    expect(payloadOf(stream.events[resolvedIndex]!)).toMatchObject({
      approvalId,
      optionId: 'auto',
      status: 'approved',
      mode: 'auto',
    });

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('auto');
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
  });
});

describe('[plan-approval/claude-feedback] 反馈继续规划', () => {
  it('保持 plan 并返回反馈文本', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-turn-feedback',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    const requested = stream.events.find((event) => event.type === 'plan.approval.requested');
    const approvalId = String(payloadOf(requested!).approvalId);

    const replied = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'feedback',
      feedback: 'add tests',
    });
    expect(replied.accepted).toBe(true);
    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;
    const resolved = stream.events.find((event) => event.type === 'plan.approval.resolved');
    expect(payloadOf(resolved!)).toMatchObject({
      status: 'feedback',
      feedback: 'add tests',
      optionId: 'feedback',
    });
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('plan');
  });
});

describe('[plan-approval/feedback-required] feedback 必须非空', () => {
  it('空反馈被拒绝且审批保持 pending', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-turn-empty-feedback',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    const requested = stream.events.find((event) => event.type === 'plan.approval.requested');
    const approvalId = String(payloadOf(requested!).approvalId);
    await expectDaemonBusinessCode(
      testDaemon.client.respondPlanApproval({
        sessionId,
        approvalId,
        optionId: 'feedback',
        feedback: '   ',
      }),
      DaemonErrorCode.INVALID_ARGUMENT,
    );
    expect(stream.events.some((event) => event.type === 'plan.approval.resolved')).toBe(false);
  });
});

describe('[plan-approval/option-invalid] 非法选项拒绝', () => {
  it('未知 optionId 返回 failed_precondition', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-turn-invalid',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    const requested = stream.events.find((event) => event.type === 'plan.approval.requested');
    const approvalId = String(payloadOf(requested!).approvalId);
    await expectDaemonBusinessCode(
      testDaemon.client.respondPlanApproval({
        sessionId,
        approvalId,
        optionId: 'missing',
        feedback: '',
      }),
      DaemonErrorCode.FAILED_PRECONDITION,
    );
  });
});

describe('[plan-approval/idempotent] 重复响应幂等', () => {
  it('相同选项只发一次 resolved 且只完成一次 turn', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-turn-idempotent',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    const requested = stream.events.find((event) => event.type === 'plan.approval.requested');
    const approvalId = String(payloadOf(requested!).approvalId);
    const first = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'manual',
      feedback: '',
    });
    const second = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'manual',
      feedback: '',
    });
    expect(first.accepted).toBe(true);
    expect(second).toEqual(first);
    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;
    expect(
      stream.events.filter((event) => event.type === 'plan.approval.resolved').length,
    ).toBe(1);
    expect(
      stream.events.filter((event) => event.type === 'turn.completed').length,
    ).toBe(1);
  });
});

describe('[plan-approval/cancel-on-interrupt] 中断取消审批', () => {
  it('pending 审批被取消且不自动放行', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-turn-interrupt',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    await testDaemon.client.interruptTurn({ sessionId });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.resolved'));
    await waitFor(() => stream.events.find((event) => event.type === 'turn.canceled'));
    const resolved = stream.events.find((event) => event.type === 'plan.approval.resolved');
    expect(payloadOf(resolved!)).toMatchObject({ status: 'canceled' });
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('plan');
  });
});

describe('[plan-approval/restart-cancels] restart 取消审批', () => {
  it('取消旧审批并以新设置续跑，不被旧审批阻塞', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn', {
      FAKE_AGENT_KEEP_ALIVE: '1',
    });
    const created = await testDaemon.client.createSession({
      agentId: 'fake-agent-b',
      mode: 'plan',
    });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('session was not created');
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-restart-1',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    const changed = await testDaemon.client.setSessionMode({
      sessionId,
      mode: 'default',
    });
    expect(changed.strategy).toBe(SwitchStrategy.RESTART);

    const events = await waitFor(async () => {
      const all = await eventsOf(testDaemon, sessionId);
      const resolved = all.find((event) => event.type === 'plan.approval.resolved');
      const completed = all.find((event) => event.type === 'turn.completed');
      return resolved !== undefined && completed !== undefined ? all : undefined;
    });
    const resolved = events.find((event) => event.type === 'plan.approval.resolved');
    expect(payloadOf(resolved!)).toMatchObject({ status: 'canceled' });
    expect(events.some((event) => event.type === 'turn.canceled')).toBe(true);
    const continuation = events.find(
      (event) => event.type === 'turn.started' && payloadOf(event).continuation === true,
    );
    expect(continuation).toBeDefined();
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('default');
  });
});

describe('[plan-approval/post-turn-requested] 回合后请求审批', () => {
  it('turn 完成后创建审批并保持 completed', async () => {
    const testDaemon = await daemon('plan-post-turn', 'post_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-post-1',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;
    const all = await eventsOf(testDaemon, sessionId);
    const completedIndex = eventIndex(all, 'turn.completed');
    const requestedIndex = eventIndex(all, 'plan.approval.requested');
    expect(completedIndex).toBeGreaterThan(-1);
    expect(requestedIndex).toBeGreaterThan(completedIndex);
    const requested = all[requestedIndex]!;
    expect(payloadOf(requested)).toMatchObject({
      placement: 'post_turn',
      plan: '1. change code\n2. run tests',
      contextUsage: { usedTokens: 900, windowTokens: 128000 },
    });
    expect(payloadOf(requested).options).toEqual([
      { id: 'implement', kind: 'approve', targetMode: 'default' },
      {
        id: 'implement_fresh',
        kind: 'approve',
        targetMode: 'default',
        freshContext: true,
        showContextUsage: true,
      },
      { id: 'stay', kind: 'reject' },
    ]);
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
  });
});

describe('[plan-approval/implementation-order] 批准后自动实现', () => {
  it('先切模式，再启动实现轮，最后 resolved；不写用户行', async () => {
    const testDaemon = await daemon('plan-post-turn', 'post_turn');
    const sessionId = await createPlanSession(testDaemon);
    const first = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-post-implement',
      input: 'make a plan',
    });
    await waitFor(() => first.events.find((event) => event.type === 'turn.completed'));
    await first.done;
    await first.run;
    const all = await eventsOf(testDaemon, sessionId);
    const requested = all.find((event) => event.type === 'plan.approval.requested');
    const approvalId = String(payloadOf(requested!).approvalId);

    const lastSeq = all.at(-1)?.seq ?? 0;
    const second = openEventStream(testDaemon.client, sessionId, lastSeq);
    const replied = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'implement',
      feedback: '',
    });
    expect(replied.accepted).toBe(true);
    expect(replied.turnId.length).toBeGreaterThan(0);
    await waitFor(() => second.events.find((event) => event.type === 'turn.completed'));
    await second.done;
    await second.run;

    const modeIndex = eventIndex(second.events, 'session.mode.changed');
    const startedIndex = eventIndex(second.events, 'turn.started');
    const resolvedIndex = eventIndex(second.events, 'plan.approval.resolved');
    expect(modeIndex).toBeGreaterThan(-1);
    expect(modeIndex).toBeLessThan(startedIndex);
    expect(startedIndex).toBeLessThan(resolvedIndex);
    expect(payloadOf(second.events[modeIndex]!)).toMatchObject({
      mode: 'default',
      reason: 'plan_approval',
    });
    expect(payloadOf(second.events[startedIndex]!)).toMatchObject({
      continuation: true,
      snapshot: { mode: 'default' },
    });
    expect(payloadOf(second.events[resolvedIndex]!)).toMatchObject({
      status: 'approved',
      optionId: 'implement',
    });

    const events = await testDaemon.client.listSessionEvents({ sessionId, afterSeq: 0n });
    const userLines = events.events.filter(
      (event) => event.rowKind === 'line' && event.type === 'user',
    );
    expect(userLines).toHaveLength(1);
    // Continuation turns carry no synthetic user line, but provider output
    // must still be synthesized into the durable transcript.
    const implementationLines = events.events.filter(
      (event) => event.rowKind === 'line' && event.turnId === replied.turnId,
    );
    const assistantLines = implementationLines.filter((event) => event.type === 'assistant');
    expect(assistantLines).toHaveLength(1);
    expect(assistantLines[0]?.payloadJson).toContain('implemented');
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('default');
  });
});

describe('[plan-approval/codex-fresh-context] 清空上下文实现', () => {
  it('实现轮带 freshContext 且不写用户行', async () => {
    const testDaemon = await daemon('plan-post-turn', 'post_turn');
    const sessionId = await createPlanSession(testDaemon);
    const first = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-post-fresh',
      input: 'make a plan',
    });
    await waitFor(() => first.events.find((event) => event.type === 'turn.completed'));
    await first.done;
    await first.run;
    const allFresh = await eventsOf(testDaemon, sessionId);
    const approvalId = String(
      payloadOf(allFresh.find((event) => event.type === 'plan.approval.requested')!)
        .approvalId,
    );
    const lastSeq = allFresh.at(-1)?.seq ?? 0;
    const second = openEventStream(testDaemon.client, sessionId, lastSeq);
    const replied = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'implement_fresh',
      feedback: '',
    });
    expect(replied.accepted).toBe(true);
    await waitFor(() => second.events.find((event) => event.type === 'turn.started'));
    const started = second.events.find((event) => event.type === 'turn.started');
    expect(payloadOf(started!)).toMatchObject({ freshContext: true, continuation: true });
    await waitFor(() => second.events.find((event) => event.type === 'turn.completed'));
    await second.done;
    await second.run;
  });
});

describe('[plan-approval/codex-stay] 留在 plan', () => {
  it('不启动实现轮且模式保持 plan', async () => {
    const testDaemon = await daemon('plan-post-turn', 'post_turn');
    const sessionId = await createPlanSession(testDaemon);
    const first = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-post-stay',
      input: 'make a plan',
    });
    await waitFor(() => first.events.find((event) => event.type === 'turn.completed'));
    await first.done;
    await first.run;
    const allFresh = await eventsOf(testDaemon, sessionId);
    const approvalId = String(
      payloadOf(allFresh.find((event) => event.type === 'plan.approval.requested')!)
        .approvalId,
    );
    const lastSeq = allFresh.at(-1)?.seq ?? 0;
    const second = openEventStream(testDaemon.client, sessionId, lastSeq);
    const replied = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'stay',
      feedback: '',
    });
    expect(replied.accepted).toBe(true);
    expect(replied.turnId).toBeUndefined();
    await waitFor(() => second.events.find((event) => event.type === 'plan.approval.resolved'));
    expect(second.events.some((event) => event.type === 'turn.started')).toBe(false);
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.desiredMode).toBe('plan');
  });
});

describe('[plan-approval/superseded-by-new-turn] 新 turn 取代审批', () => {
  it('旧审批 superseded，旧响应失败，新 turn 正常', async () => {
    const testDaemon = await daemon('plan-post-turn', 'post_turn');
    const sessionId = await createPlanSession(testDaemon);
    const first = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-post-superseded',
      input: 'make a plan',
    });
    await waitFor(() => first.events.find((event) => event.type === 'turn.completed'));
    await first.done;
    await first.run;
    const allSuperseded = await eventsOf(testDaemon, sessionId);
    const requested = allSuperseded.find((event) => event.type === 'plan.approval.requested');
    const approvalId = String(payloadOf(requested!).approvalId);
    const lastSeq = allSuperseded.at(-1)?.seq ?? 0;
    const second = openEventStream(testDaemon.client, sessionId, lastSeq);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-post-new-turn',
      input: 'never mind, do something else',
    });
    await waitFor(() => second.events.find((event) => event.type === 'turn.completed'));
    await second.done;
    await second.run;
    const resolved = second.events.find((event) => event.type === 'plan.approval.resolved');
    expect(payloadOf(resolved!)).toMatchObject({ status: 'superseded' });
    await expect(
      testDaemon.client.respondPlanApproval({
        sessionId,
        approvalId,
        optionId: 'implement',
        feedback: '',
      }),
    ).rejects.toBeInstanceOf(ConnectError);
  });
});

describe('[plan-approval/no-plan-agent] 非 plan Agent 不产生审批', () => {
  it('场景无 planApproval 时没有审批事件', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-none',
      input: 'plain',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;
    expect(stream.events.some((event) => event.type === 'plan.approval.requested')).toBe(false);
  });
});

describe('[plan-approval/steer-during-approval] 审批等待中可 steering', () => {
  it('steering 被接受且不自动响应审批', async () => {
    const testDaemon = await daemon('plan-in-turn', 'in_turn');
    const sessionId = await createPlanSession(testDaemon);
    const stream = openEventStream(testDaemon.client, sessionId);
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'plan-turn-steer',
      input: 'make a plan',
    });
    await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
    const steered = await testDaemon.client.steerTurn({
      sessionId,
      clientMessageId: 'steer-1',
      input: 'also check docs',
    });
    expect(steered.messageId.length).toBeGreaterThan(0);
    expect(stream.events.some((event) => event.type === 'plan.approval.resolved')).toBe(false);
    const requested = stream.events.filter((event) => event.type === 'plan.approval.requested');
    expect(requested).toHaveLength(1);
  });
});
