import { ConnectError } from '@connectrpc/connect';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { daemonBusinessCode } from '../testing/errors.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle, waitForStatus } from '../testing/projection.js';

const execFileAsync = promisify(execFile);
const daemons: TestDaemon[] = [];
const paths: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function tempDir(prefix = 'agentgo-delete-session-'): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  paths.push(path);
  return path;
}

async function gitRepo(): Promise<string> {
  const path = await tempDir('agentgo-delete-session-repo-');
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

function countRows(testDaemon: TestDaemon, sessionIds: readonly string[]): Record<string, number> {
  const placeholders = sessionIds.map(() => '?').join(', ');
  const count = (table: string, column = 'session_id'): number => {
    const row = testDaemon.handle.db
      .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} IN (${placeholders})`)
      .get(...sessionIds) as { count: number };
    return Number(row.count);
  };
  return {
    sessions: count('session', 'id'),
    turns: count('turn'),
    events: count('event'),
    permissions: count('permission'),
    modelRequests: count('model_request'),
    nativeContexts: count('native_context'),
    nativeTransfers: count('native_transfer'),
    nativeCursors: count('native_transcript_cursor'),
  };
}

async function expectExists(path: string): Promise<void> {
  await expect(access(path)).resolves.toBeUndefined();
}

async function expectMissing(path: string): Promise<void> {
  await expect(access(path)).rejects.toBeDefined();
}

async function expectConnectError(
  promise: Promise<unknown>,
  code: DaemonErrorCode,
): Promise<ConnectError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ConnectError);
    const connectError = error as ConnectError;
    expect(daemonBusinessCode(connectError)).toBe(code);
    return connectError;
  }
  throw new Error('expected connect error, but call resolved');
}

function seedSessionData(testDaemon: TestDaemon, sessionId: string): void {
  const now = Date.now();
  const db = testDaemon.handle.db;
  db.prepare(
    `INSERT INTO permission (session_id, turn_id, status, request_json, created_at, resolved_at)
     VALUES (?, ?, 'resolved', '{}', ?, ?)`,
  ).run(sessionId, '1', now, now);
  db.prepare(
    `INSERT INTO model_request (session_id, client_request_id, response_json, created_at)
     VALUES (?, ?, '{}', ?)`,
  ).run(sessionId, `${sessionId}-request`, now);
  db.prepare(
    `INSERT INTO native_context
       (session_id, agent_id, route, kind, native_session_id, agent_version,
        storage_root, workspace_path, state, covered_through_seq,
        last_error, created_at, updated_at)
     VALUES (?, 'fake-agent', 'native', '', NULL, '', '', '', 'empty', 0,
        NULL, ?, ?)`,
  ).run(sessionId, now, now);
  db.prepare(
    `INSERT INTO native_transcript_cursor
       (session_id, agent_id, route, path, offset, size, updated_at)
     VALUES (?, 'fake-agent', 'native', 'native.jsonl', 0, 0, ?)`,
  ).run(sessionId, now);
  db.prepare(
    `INSERT INTO native_transfer
       (session_id, agent_id, route, source_agent_id, mode, strategy,
        from_seq, to_seq, status, marker, seed_uuids_json, error_json, created_at, completed_at)
     VALUES (?, 'fake-agent', 'native', '', 'full', '', 0, 0,
        'committed', '', '[]', NULL, ?, ?)`,
  ).run(sessionId, now, now);
}

async function createSessionDirs(
  testDaemon: TestDaemon,
  sessionId: string,
  projectPath?: string,
): Promise<string[]> {
  const home = testDaemon.home;
  const dirs = [
    join(home, 'workspaces', sessionId),
    join(home, 'attachments', sessionId),
    join(home, 'agents', 'fake-agent', sessionId),
  ];
  if (projectPath !== undefined) {
    dirs.push(join(projectPath, '.agentgo', 'uploads', sessionId));
  }
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'marker.txt'), 'session data');
  }
  return dirs;
}

describe('[session-chat/delete-session-purges] 永久删除会话数据', () => {
  it('删除会话历史与 AgentGoHome 目录，保留项目目录、worktree 与外部文件', async () => {
    const repo = await gitRepo();
    const testDaemon = await daemon('happy');
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    if (projectId === undefined) throw new Error('project not added');

    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/delete-session',
      worktreeName: 'delete-session-tree',
      agentId: 'fake-agent',
    });
    const sessionId = created.session?.id;
    const worktreePath = created.session?.projectPath;
    if (sessionId === undefined || worktreePath === undefined) {
      throw new Error('session not created');
    }

    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'delete-session-setup',
      input: 'hello',
    });
    await waitForIdle(testDaemon, sessionId);
    seedSessionData(testDaemon, sessionId);
    const dirs = await createSessionDirs(testDaemon, sessionId, worktreePath);
    const outsideMarker = join(repo, 'outside-marker.txt');
    await writeFile(outsideMarker, 'keep');

    expect(countRows(testDaemon, [sessionId]).sessions).toBe(1);

    const result = await testDaemon.client.deleteSession({ sessionId });
    expect(result.sessionId).toBe(sessionId);
    expect(Array.isArray(result.warnings)).toBe(true);

    expect(countRows(testDaemon, [sessionId])).toEqual({
      sessions: 0,
      turns: 0,
      events: 0,
      permissions: 0,
      modelRequests: 0,
      nativeContexts: 0,
      nativeTransfers: 0,
      nativeCursors: 0,
    });
    for (const dir of dirs) await expectMissing(dir);
    await expectMissing(join(worktreePath, '.agentgo', 'uploads', sessionId));
    await expectExists(worktreePath);
    await expectExists(repo);
    await expectExists(outsideMarker);

    await expectConnectError(
      testDaemon.client.getSession({ sessionId }),
      DaemonErrorCode.NOT_FOUND,
    );
    await expectConnectError(
      testDaemon.client.listSessionEvents({ sessionId }),
      DaemonErrorCode.NOT_FOUND,
    );
    expect(
      (await testDaemon.client.listSessions({})).sessions.map((session) => session.id),
    ).not.toContain(sessionId);
  });
});

describe('[session-chat/delete-session-not-found] 会话不存在', () => {
  it('返回 NotFound 且不产生删除副作用', async () => {
    const testDaemon = await daemon('happy');
    const error = await expectConnectError(
      testDaemon.client.deleteSession({ sessionId: '999999' }),
      DaemonErrorCode.NOT_FOUND,
    );
    expect(error.message).toContain('session not found');
    expect((await testDaemon.client.listSessions({})).sessions).toEqual([]);
  });
});

describe('[session-chat/delete-session-busy] 会话忙碌时拒绝删除', () => {
  it('等待权限的会话拒绝删除，会话、事件与目录保持不变', async () => {
    const testDaemon = await daemon('permission');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('session not created');
    const dirs = await createSessionDirs(testDaemon, sessionId);

    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'delete-session-busy',
      input: 'go',
    });
    await waitForStatus(testDaemon, sessionId, SessionStatus.PENDING);
    const eventsBefore = (
      await testDaemon.client.listSessionEvents({ sessionId })
    ).events.length;

    const error = await expectConnectError(
      testDaemon.client.deleteSession({ sessionId }),
      DaemonErrorCode.FAILED_PRECONDITION,
    );
    expect(error.message).toContain('cannot delete session');

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.PENDING);
    expect(
      (await testDaemon.client.listSessionEvents({ sessionId })).events.length,
    ).toBe(eventsBefore);
    for (const dir of dirs) await expectExists(dir);
  });
});

describe('[session-chat/delete-session-in-progress] 删除进行中拒绝重复删除', () => {
  it('同一会话删除进行中再次删除返回 FailedPrecondition', async () => {
    const testDaemon = await daemon('happy');
    const created = await testDaemon.client.createSession({ agentId: 'fake-agent' });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('session not created');

    const handle = testDaemon.handle.manager.beginSessionDeletion([sessionId]);
    try {
      const error = await expectConnectError(
        testDaemon.client.deleteSession({ sessionId }),
        DaemonErrorCode.FAILED_PRECONDITION,
      );
      expect(error.message).toContain('deletion in progress');
    } finally {
      handle.cancel();
    }

    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.id).toBe(sessionId);
  });
});
