import { afterEach, describe, expect, it } from 'vitest';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { openEventStream, payloadOf, waitFor } from '../../../../tests/harness/index.js';
import { expectDaemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function planSession(testDaemon: TestDaemon): Promise<string> {
  const created = await testDaemon.client.createSession({
    agentId: 'fake-agent',
    mode: 'plan',
  });
  const sessionId = created.session?.id;
  if (sessionId === undefined) throw new Error('session was not created');
  return sessionId;
}

async function pendingApproval(
  testDaemon: TestDaemon,
  sessionId: string,
): Promise<{ approvalId: string; stream: ReturnType<typeof openEventStream> }> {
  const stream = openEventStream(testDaemon.client, sessionId);
  await testDaemon.client.startTurn({
    sessionId,
    clientTurnId: `plan-rpc-${Date.now()}`,
    input: 'make a plan',
  });
  await waitFor(() => stream.events.find((event) => event.type === 'plan.approval.requested'));
  const requested = stream.events.find((event) => event.type === 'plan.approval.requested');
  return { approvalId: String(payloadOf(requested!).approvalId), stream };
}

describe('[session-chat/plan-approval-rpc] RespondPlanApproval', () => {
  it('未知审批返回 not_found', async () => {
    const testDaemon = await startTestDaemon({
      scenario: 'plan-in-turn',
      env: { FAKE_AGENT_PLAN: 'in_turn' },
    });
    daemons.push(testDaemon);
    const sessionId = await planSession(testDaemon);
    await expectDaemonBusinessCode(
      testDaemon.client.respondPlanApproval({
        sessionId,
        approvalId: 'missing',
        optionId: 'auto',
        feedback: '',
      }),
      DaemonErrorCode.NOT_FOUND,
    );
  });

  it('[session-chat/plan-approval-unknown] 其他会话的审批返回 not_found', async () => {
    const testDaemon = await startTestDaemon({
      scenario: 'plan-in-turn',
      env: { FAKE_AGENT_PLAN: 'in_turn' },
    });
    daemons.push(testDaemon);
    const sessionId = await planSession(testDaemon);
    const { approvalId } = await pendingApproval(testDaemon, sessionId);
    const other = await planSession(testDaemon);
    await expectDaemonBusinessCode(
      testDaemon.client.respondPlanApproval({
        sessionId: other,
        approvalId,
        optionId: 'auto',
        feedback: '',
      }),
      DaemonErrorCode.NOT_FOUND,
    );
  });

  it('[session-chat/plan-approval-response-idempotent] 相同选项重复响应幂等，不同选项拒绝', async () => {
    const testDaemon = await startTestDaemon({
      scenario: 'plan-in-turn',
      env: { FAKE_AGENT_PLAN: 'in_turn' },
    });
    daemons.push(testDaemon);
    const sessionId = await planSession(testDaemon);
    const { approvalId, stream } = await pendingApproval(testDaemon, sessionId);
    const first = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'manual',
      feedback: '',
    });
    const duplicate = await testDaemon.client.respondPlanApproval({
      sessionId,
      approvalId,
      optionId: 'manual',
      feedback: '',
    });
    expect(first.accepted).toBe(true);
    expect(duplicate).toEqual(first);
    await expectDaemonBusinessCode(
      testDaemon.client.respondPlanApproval({
        sessionId,
        approvalId,
        optionId: 'auto',
        feedback: '',
      }),
      DaemonErrorCode.FAILED_PRECONDITION,
    );
    await waitFor(() => stream.events.find((event) => event.type === 'turn.completed'));
    await stream.done;
    await stream.run;
  });
});
