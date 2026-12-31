import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectError } from '@connectrpc/connect';
import { DaemonErrorCode, SessionGitState, SessionStatus } from '@agentgo/proto/daemon';
import { SessionGitInfoService } from '../sessions/git-info.js';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { durableEvents, projectedTexts, waitForIdle } from '../testing/projection.js';

const daemons: TestDaemon[] = [];
const paths: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function gitRepo(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'agentgo-rpc-git-'));
  paths.push(path);
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: path });
  await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: path });
  await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: path });
  await writeFile(join(path, 'README.md'), '# project\n');
  await execFileAsync('git', ['add', '.'], { cwd: path });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: path });
  return path;
}

async function daemon(scenario = 'happy'): Promise<TestDaemon> {
  const instance = await startTestDaemon(scenario);
  daemons.push(instance);
  return instance;
}

async function gitDaemon(): Promise<TestDaemon> {
  // Git 状态探测在真实 Daemon 中带 15s TTL 缓存；集成测试在创建会话后立即改文件，
  // 因此注入不缓存的探测服务，避免创建响应缓存的 null 掩盖后续变更。
  const instance = await startTestDaemon({
    gitInfo: new SessionGitInfoService({ ttl: 0 }),
  });
  daemons.push(instance);
  return instance;
}

describe('[session-chat/create-session] 创建会话', () => {
  it('新会话为 idle，结束后拒绝新操作', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    expect(created.session?.status).toBe(SessionStatus.COMPLETED);
    expect(created.session?.title).toBe('');
    expect(created.session?.lastUserMessageAt).toBe(created.session?.createdAt);

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.agentId).toBe('fake-agent');
    expect(loaded.session?.lastUserMessageAt).toBe(loaded.session?.createdAt);

    const listed = await testDaemon.client.listSessions({});
    expect(listed.sessions.find((session) => session.id === sessionId)?.lastUserMessageAt).toBe(
      created.session?.createdAt,
    );

    await testDaemon.client.endSession({ sessionId });
    const ended = await testDaemon.client.getSession({ sessionId });
    expect(ended.session?.status).toBe(SessionStatus.ENDED);

    for (const call of [
      () =>
        testDaemon.client.startTurn({
          sessionId,
          clientTurnId: 'after-end',
          input: 'hello',
        }),
      () => testDaemon.client.setSessionAgent({ sessionId, agentId: 'fake-agent-b' }),
    ]) {
      let error: unknown;
      try {
        await call();
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConnectError);
      expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.FAILED_PRECONDITION);
    }
  });

  it('[session-chat/session-title] 首个用户输入生成标题，消息写入 durable events', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const started = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'sessions-1',
      input: 'hello',
    });
    await waitForIdle(testDaemon, sessionId);

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.COMPLETED);
    expect(loaded.session?.title).toBe('hello');
    expect(loaded.session?.lastUserMessageAt).toBe(started.turn?.createdAt);

    const events = durableEvents(testDaemon, sessionId);
    const lineRows = events.filter((event) => event.rowKind === 'line');
    expect(lineRows.map((event) => event.type)).toEqual(['user', 'assistant']);
    expect(lineRows[0]?.payload).toMatchObject({ message: { content: 'hello' } });
    expect(lineRows[0]?.uuid).toBeDefined();
    const completed = events.find((event) => event.type === 'turn.completed');
    const completedPayload = (completed?.payload ?? {}) as Record<string, unknown>;
    expect(completedPayload.transcript).toBeUndefined();
    expect(completedPayload.text).toBeUndefined();
    expect(projectedTexts(events)).toEqual(['hello', 'hello world']);
  });
});

describe('[session-chat/rename-session] 显式修改会话名称', () => {
  it('持久化手动名称，后续 turn 不覆盖，并发出 session.updated', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const lastUserMessageAt = created.session?.lastUserMessageAt;

    const renamed = await testDaemon.client.setSessionTitle({
      sessionId,
      title: 'Manual Title',
    });
    expect(renamed.session?.title).toBe('Manual Title');
    expect(renamed.session?.lastUserMessageAt).toBe(lastUserMessageAt);

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.title).toBe('Manual Title');

    const updated = durableEvents(testDaemon, sessionId).filter(
      (event) => event.type === 'session.updated',
    );
    expect(updated.at(-1)?.payload).toMatchObject({
      session: { title: 'Manual Title' },
    });

    const started = await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'rename-1',
      input: 'hello',
    });
    await waitForIdle(testDaemon, sessionId);

    const afterTurn = await testDaemon.client.getSession({ sessionId });
    expect(afterTurn.session?.title).toBe('Manual Title');
    expect(afterTurn.session?.lastUserMessageAt).toBe(started.turn?.createdAt);
  });

  it('[session-chat/rename-session-normalize] 按规则规范化名称', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const collapsed = await testDaemon.client.setSessionTitle({
      sessionId,
      title: '  hello   world  ',
    });
    expect(collapsed.session?.title).toBe('hello world');

    const truncated = await testDaemon.client.setSessionTitle({
      sessionId,
      title: '😀'.repeat(85),
    });
    expect([...(truncated.session?.title ?? '')]).toHaveLength(80);
    expect(truncated.session?.title.endsWith('😀')).toBe(true);
  });

  it('[session-chat/rename-session-empty] 空名称被拒绝且不修改会话', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;
    const before = await testDaemon.client.getSession({ sessionId });

    for (const title of ['', '   ', '\n\t']) {
      let error: unknown;
      try {
        await testDaemon.client.setSessionTitle({ sessionId, title });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConnectError);
      expect(daemonBusinessCode(error)).toBe(DaemonErrorCode.INVALID_ARGUMENT);
    }

    const after = await testDaemon.client.getSession({ sessionId });
    expect(after.session?.title).toBe(before.session?.title);
    expect(after.session?.updatedAt).toBe(before.session?.updatedAt);
  });

  it('[session-chat/rename-session-idempotent] 相同名称幂等', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    const first = await testDaemon.client.setSessionTitle({
      sessionId,
      title: 'Stable Name',
    });
    const eventCount = durableEvents(testDaemon, sessionId).filter(
      (event) => event.type === 'session.updated',
    ).length;

    const second = await testDaemon.client.setSessionTitle({
      sessionId,
      title: '  Stable   Name  ',
    });
    expect(second.session?.title).toBe('Stable Name');
    expect(second.session?.updatedAt).toBe(first.session?.updatedAt);
    expect(
      durableEvents(testDaemon, sessionId).filter(
        (event) => event.type === 'session.updated',
      ),
    ).toHaveLength(eventCount);
  });

  it('[session-chat/rename-session-running] 运行中可修改且不中断 turn', async () => {
    const testDaemon = await daemon('very-slow');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'rename-running-1',
      input: 'hello',
    });
    const running = await testDaemon.client.getSession({ sessionId });
    expect(running.session?.status).toBe(SessionStatus.RUNNING);

    const renamed = await testDaemon.client.setSessionTitle({
      sessionId,
      title: 'While Running',
    });
    expect(renamed.session?.title).toBe('While Running');
    expect(renamed.session?.status).toBe(SessionStatus.RUNNING);

    await waitForIdle(testDaemon, sessionId);
    const completed = await testDaemon.client.getSession({ sessionId });
    expect(completed.session?.status).toBe(SessionStatus.COMPLETED);
    expect(completed.session?.title).toBe('While Running');
  });

  it('[session-chat/rename-session-ended] ended 会话可修改且保持 ended', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    if (sessionId === undefined) return;

    await testDaemon.client.endSession({ sessionId });
    const renamed = await testDaemon.client.setSessionTitle({
      sessionId,
      title: 'After End',
    });
    expect(renamed.session?.title).toBe('After End');
    expect(renamed.session?.status).toBe(SessionStatus.ENDED);

    let notFound: unknown;
    try {
      await testDaemon.client.setSessionTitle({ sessionId: '999999', title: 'x' });
    } catch (caught) {
      notFound = caught;
    }
    expect(notFound).toBeInstanceOf(ConnectError);
    expect(daemonBusinessCode(notFound)).toBe(DaemonErrorCode.NOT_FOUND);
  });
});

describe('[session-git-status/list-sessions] RPC 附带 Git 状态', () => {
  it('脏工作区在列表、详情与改名响应中返回 uncommitted', async () => {
    const repo = await gitRepo();
    const testDaemon = await gitDaemon();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/rpc',
      worktreeName: 'rpc-tree',
      agentId: 'fake-agent',
    });
    const sessionId = created.session?.id;
    const workspace = created.session?.projectPath;
    expect(sessionId).toBeDefined();
    expect(workspace).toBeDefined();
    if (sessionId === undefined || workspace === undefined) return;
    expect(created.session?.gitBranch).toBe('feature/rpc');
    expect(created.session?.gitStatus).toBeUndefined();

    await writeFile(join(workspace, 'dirty.txt'), 'x\n');

    const listed = await testDaemon.client.listSessions({});
    const listedSession = listed.sessions.find((session) => session.id === sessionId);
    expect(listedSession?.gitStatus?.state).toBe(SessionGitState.UNCOMMITTED);
    expect(listedSession?.gitStatus?.branch).toBe('feature/rpc');
    expect(listedSession?.gitStatus?.changeCount).toBeGreaterThan(0);
    expect(listedSession?.gitBranch).toBe('feature/rpc');

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.gitStatus?.state).toBe(SessionGitState.UNCOMMITTED);
    expect(loaded.session?.gitBranch).toBe('feature/rpc');

    const renamed = await testDaemon.client.setSessionTitle({
      sessionId,
      title: 'renamed',
    });
    expect(renamed.session?.gitStatus?.state).toBe(SessionGitState.UNCOMMITTED);
    expect(renamed.session?.gitBranch).toBe('feature/rpc');
  });

  it('未提交变更在 worktree 提交并合入其他分支后消失', async () => {
    const repo = await gitRepo();
    const testDaemon = await gitDaemon();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/rpc-merged',
      worktreeName: 'rpc-merged-tree',
      agentId: 'fake-agent',
    });
    const sessionId = created.session?.id;
    const workspace = created.session?.projectPath;
    expect(sessionId).toBeDefined();
    expect(workspace).toBeDefined();
    if (sessionId === undefined || workspace === undefined) return;

    await writeFile(join(workspace, 'work.txt'), 'x\n');
    await execFileAsync('git', ['add', '.'], { cwd: workspace });
    await execFileAsync('git', ['commit', '-m', 'work'], { cwd: workspace });

    const unmerged = await testDaemon.client.getSession({ sessionId });
    expect(unmerged.session?.gitStatus?.state).toBe(SessionGitState.UNMERGED);

    await execFileAsync('git', ['merge', '--ff-only', 'feature/rpc-merged'], { cwd: repo });
    const merged = await testDaemon.client.getSession({ sessionId });
    expect(merged.session?.gitStatus).toBeUndefined();
    expect(merged.session?.gitBranch).toBe('feature/rpc-merged');
  });
});

describe('[session-git-status/workspace-branch-updates] 分支切换后刷新', () => {
  it('详情读取返回工作区当前分支', async () => {
    const repo = await gitRepo();
    const testDaemon = await gitDaemon();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/switch',
      worktreeName: 'switch-tree',
      agentId: 'fake-agent',
    });
    const sessionId = created.session?.id;
    const workspace = created.session?.projectPath;
    expect(sessionId).toBeDefined();
    expect(workspace).toBeDefined();
    if (sessionId === undefined || workspace === undefined) return;
    expect(created.session?.gitBranch).toBe('feature/switch');

    await execFileAsync('git', ['checkout', '-b', 'feature/switch-2'], { cwd: workspace });
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.gitBranch).toBe('feature/switch-2');
    expect(loaded.session?.gitStatus).toBeUndefined();
  });
});

describe('[session-git-status/workspace-branch-omitted] 非项目会话省略分支', () => {
  it('普通会话不携带 gitBranch', async () => {
    const testDaemon = await daemon();
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    expect(created.session?.gitBranch).toBeUndefined();
    const listed = await testDaemon.client.listSessions({});
    expect(listed.sessions.find((session) => session.id === created.session?.id)?.gitBranch).toBeUndefined();
  });
});
