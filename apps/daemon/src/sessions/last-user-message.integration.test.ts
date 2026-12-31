import { afterEach, describe, expect, it } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle } from '../testing/projection.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

async function daemon(scenario: string): Promise<TestDaemon> {
  const instance = await startTestDaemon(scenario);
  daemons.push(instance);
  return instance;
}

describe('[session-chat/last-user-message-init] 创建时初始化', () => {
  it('新会话的最后用户消息时间等于创建时间并出现在列表快照中', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const fetched = await testDaemon.client.getSession({ sessionId });
    expect(fetched.session?.lastUserMessageAt).toBe(fetched.session?.createdAt);

    const listed = await testDaemon.client.listSessions({});
    expect(listed.sessions).toHaveLength(1);
    expect(listed.sessions[0]?.lastUserMessageAt).toBe(listed.sessions[0]?.createdAt);
  });
});

describe('[session-chat/last-user-message-advance] 接受提交时推进', () => {
  it('使用该次 turn 的接受时间，重复/忙碌拒绝与完成后均不改变', async () => {
    const testDaemon = await daemon('slow');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const started = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'client-turn-1',
      input: 'slow',
    });
    const acceptedAt = started.turn?.createdAt;
    expect(acceptedAt).toBeDefined();

    const afterStart = await testDaemon.client.getSession({ sessionId });
    expect(afterStart.session?.lastUserMessageAt).toBe(acceptedAt);

    const duplicate = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'client-turn-1',
      input: 'slow',
    });
    expect(duplicate.turn?.id).toBe(started.turn?.id);
    expect((await testDaemon.client.getSession({ sessionId })).session?.lastUserMessageAt).toBe(
      acceptedAt,
    );

    let error: unknown;
    try {
      await testDaemon.client.startTurn({
        sessionId,
        clientTurnId: 'client-turn-2',
        input: 'slow',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    expect((await testDaemon.client.getSession({ sessionId })).session?.lastUserMessageAt).toBe(
      acceptedAt,
    );

    await testDaemon.client.interruptTurn({ sessionId });
    await waitForIdle(testDaemon, sessionId);
    const afterFinalize = await testDaemon.client.getSession({ sessionId });
    expect(afterFinalize.session?.lastUserMessageAt).toBe(acceptedAt);
    expect(afterFinalize.session?.updatedAt).toBeGreaterThanOrEqual(
      afterStart.session?.updatedAt ?? 0n,
    );

    await testDaemon.client.endSession({ sessionId });
    const ended = await testDaemon.client.getSession({ sessionId });
    expect(ended.session?.lastUserMessageAt).toBe(acceptedAt);
  });
});

describe('[session-chat/session-list-order] 发送后置顶', () => {
  it('列表按最后用户消息时间倒序，最近发送的会话排最前', async () => {
    const testDaemon = await daemon('happy');
    const first = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    await testDaemon.client.createSession({ agentId: 'fake-agent' });
    await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const firstId = first.session?.id;
    expect(firstId).toBeDefined();
    if (firstId === undefined) return;

    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await testDaemon.client.startTurn({
      sessionId: firstId,
      clientTurnId: 'client-turn-list',
      input: 'hello',
    });
    await waitForIdle(testDaemon, firstId);

    const listed = await testDaemon.client.listSessions({});
    expect(listed.sessions[0]?.id).toBe(firstId);
    expect(listed.sessions[0]?.lastUserMessageAt).toBe(started.turn?.createdAt);
    for (const session of listed.sessions) {
      expect(typeof session.lastUserMessageAt).toBe('bigint');
      expect(session.lastUserMessageAt).toBeGreaterThanOrEqual(session.createdAt);
    }
  });
});
