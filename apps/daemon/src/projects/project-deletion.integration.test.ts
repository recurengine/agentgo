import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStatus } from '@agentgo/proto/daemon';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { waitForIdle, waitForStatus } from '../testing/projection.js';

const execFileAsync = promisify(execFile);
const daemons: TestDaemon[] = [];
const paths: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function tempDir(prefix = 'agentgo-delete-'): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  paths.push(path);
  return path;
}

async function gitRepo(): Promise<string> {
  const path = await tempDir('agentgo-delete-repo-');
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

interface Fixture {
  testDaemon: TestDaemon;
  projectId: string;
  repo: string;
  rootSessionId: string;
  worktreeSessionId: string;
  worktreePath: string;
  outsideWorktree: string;
}

async function setup(scenario = 'happy'): Promise<Fixture> {
  const repo = await gitRepo();
  const testDaemon = await daemon(scenario);
  const added = await testDaemon.client.addProject({ path: repo });
  const projectId = added.project?.id;
  if (projectId === undefined) throw new Error('project not added');

  const worktreeSession = await testDaemon.client.createProjectSession({
    projectId,
    baseBranch: 'main',
    newBranch: 'feature/delete',
    worktreeName: 'delete-tree',
    agentId: 'fake-agent',
  });
  const worktreeSessionId = worktreeSession.session?.id;
  const worktreePath = worktreeSession.session?.projectPath;
  if (worktreeSessionId === undefined || worktreePath === undefined) {
    throw new Error('worktree session not created');
  }

  const rootSession = await testDaemon.client.createProjectSession({
    projectId,
    baseBranch: '',
    newBranch: '',
    worktreeName: '',
    agentId: 'fake-agent',
  });
  const rootSessionId = rootSession.session?.id;
  if (rootSessionId === undefined) throw new Error('root session not created');
  await testDaemon.client.startTurn({
    sessionId: rootSessionId,
    clientTurnId: 'delete-project-setup',
    input: 'hello',
  });
  await waitForIdle(testDaemon, rootSessionId);

  const now = Date.now();
  const db = testDaemon.handle.db;
  db.prepare(
    `INSERT INTO permission (session_id, turn_id, status, request_json, created_at, resolved_at)
     VALUES (?, ?, 'resolved', '{}', ?, ?)`,
  ).run(rootSessionId, '1', now, now);
  db.prepare(
    `INSERT INTO model_request (session_id, client_request_id, response_json, created_at)
     VALUES (?, 'request-delete-test', '{}', ?)`,
  ).run(rootSessionId, now);
  db.prepare(
    `INSERT INTO native_context
       (session_id, agent_id, route, kind, native_session_id, agent_version,
        storage_root, workspace_path, state, covered_through_seq,
        last_error, created_at, updated_at)
     VALUES (?, 'fake-agent', 'native', '', NULL, '', '', '', 'empty', 0,
        NULL, ?, ?)`,
  ).run(rootSessionId, now, now);
  db.prepare(
    `INSERT INTO native_transcript_cursor
       (session_id, agent_id, route, path, offset, size, updated_at)
     VALUES (?, 'fake-agent', 'native', 'native.jsonl', 0, 0, ?)`,
  ).run(rootSessionId, now);
  db.prepare(
    `INSERT INTO native_transfer
       (session_id, agent_id, route, source_agent_id, mode, strategy,
        from_seq, to_seq, status, marker, seed_uuids_json, error_json, created_at, completed_at)
     VALUES (?, 'fake-agent', 'native', '', 'full', '', 0, 0,
        'committed', '', '[]', NULL, ?, ?)`,
  ).run(rootSessionId, now, now);

  const outsideParent = await tempDir('agentgo-delete-user-worktree-');
  const outsideWorktree = join(outsideParent, 'user-worktree');
  await execFileAsync('git', ['worktree', 'add', outsideWorktree, '-b', 'user-branch'], {
    cwd: repo,
  });

  return {
    testDaemon,
    projectId,
    repo,
    rootSessionId,
    worktreeSessionId,
    worktreePath,
    outsideWorktree,
  };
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

function projectsFor(testDaemon: TestDaemon): Promise<{ projects: Array<{ id: string }> }> {
  return testDaemon.client.listProjects({});
}

describe('[projects-workspaces/delete-project-keep] 仅移除项目登记', () => {
  it('保留目录、worktree、会话与历史', async () => {
    const fixture = await setup();
    const result = await fixture.testDaemon.client.deleteProject({
      projectId: fixture.projectId,
      deleteDirectory: false,
      deleteResources: false,
    });
    expect(result.unlinkedSessionCount).toBe(2);
    expect(result.deletedSessionCount).toBe(0);
    expect(result.localDirectoryRemoved).toBe(false);
    expect(result.worktreesRemoved).toBe(false);

    expect((await projectsFor(fixture.testDaemon)).projects.map((item) => item.id)).not.toContain(
      fixture.projectId,
    );
    await expectExists(fixture.repo);
    await expectExists(fixture.worktreePath);
    const loaded = await fixture.testDaemon.client.getSession({ sessionId: fixture.rootSessionId });
    expect(loaded.session?.projectId).toBeUndefined();
    expect(loaded.session?.projectPath).toBe(await realpath(fixture.repo));
    expect(
      (await fixture.testDaemon.client.listSessionEvents({ sessionId: fixture.rootSessionId })).events
        .length,
    ).toBeGreaterThan(0);
    expect(
      (await fixture.testDaemon.client.listProjectSessions({ projectId: fixture.projectId })).sessions,
    ).toEqual([]);
  });
});

describe('[projects-workspaces/delete-project-directory-only] 只删除本地目录', () => {
  it('删除目录，保留 worktree 与历史，并解除会话项目关联', async () => {
    const fixture = await setup();
    const result = await fixture.testDaemon.client.deleteProject({
      projectId: fixture.projectId,
      deleteDirectory: true,
      deleteResources: false,
    });
    expect(result.localDirectoryRemoved).toBe(true);
    expect(result.worktreesRemoved).toBe(false);
    expect(result.unlinkedSessionCount).toBe(2);

    await expectMissing(fixture.repo);
    await expectExists(fixture.worktreePath);
    const loaded = await fixture.testDaemon.client.getSession({ sessionId: fixture.rootSessionId });
    expect(loaded.session?.projectId).toBeUndefined();
    expect(
      (await fixture.testDaemon.client.listSessionEvents({ sessionId: fixture.rootSessionId })).events
        .length,
    ).toBeGreaterThan(0);
  });
});

describe('[projects-workspaces/delete-project-resources-only] 只删除 AgentGo 关联资源', () => {
  it('删除 worktree 与会话历史，保留本地目录和用户自建 worktree', async () => {
    const fixture = await setup();
    const result = await fixture.testDaemon.client.deleteProject({
      projectId: fixture.projectId,
      deleteDirectory: false,
      deleteResources: true,
    });
    expect(result.localDirectoryRemoved).toBe(false);
    expect(result.worktreesRemoved).toBe(true);
    expect(result.deletedSessionCount).toBe(2);

    await expectExists(fixture.repo);
    await expectMissing(fixture.worktreePath);
    await expectExists(fixture.outsideWorktree);
    await expect(
      fixture.testDaemon.client.getSession({ sessionId: fixture.rootSessionId }),
    ).rejects.toBeDefined();
    await expect(
      fixture.testDaemon.client.listSessionEvents({ sessionId: fixture.rootSessionId }),
    ).rejects.toBeDefined();
    expect(countRows(fixture.testDaemon, [fixture.rootSessionId, fixture.worktreeSessionId])).toEqual({
      sessions: 0,
      turns: 0,
      events: 0,
      permissions: 0,
      modelRequests: 0,
      nativeContexts: 0,
      nativeTransfers: 0,
      nativeCursors: 0,
    });
  });
});

describe('[projects-workspaces/delete-project-purge] 同时删除目录与关联资源', () => {
  it('删除目录、worktree 与全部会话历史', async () => {
    const fixture = await setup();
    const result = await fixture.testDaemon.client.deleteProject({
      projectId: fixture.projectId,
      deleteDirectory: true,
      deleteResources: true,
    });
    expect(result.localDirectoryRemoved).toBe(true);
    expect(result.worktreesRemoved).toBe(true);
    expect(result.deletedSessionCount).toBe(2);
    await expectMissing(fixture.repo);
    await expectMissing(fixture.worktreePath);
    expect(countRows(fixture.testDaemon, [fixture.rootSessionId, fixture.worktreeSessionId])).toEqual({
      sessions: 0,
      turns: 0,
      events: 0,
      permissions: 0,
      modelRequests: 0,
      nativeContexts: 0,
      nativeTransfers: 0,
      nativeCursors: 0,
    });
  });
});

describe('[projects-workspaces/delete-project-active-session] 运行中会话拒绝删除', () => {
  it('等待权限的会话阻止删除，所有内容保持不变', async () => {
    const testDaemon = await daemon('permission');
    const repo = await gitRepo();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    if (projectId === undefined) throw new Error('project not added');
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('session not created');
    await testDaemon.client.startTurn({
      sessionId,
      clientTurnId: 'busy-delete',
      input: 'go',
    });
    await waitForStatus(testDaemon, sessionId, SessionStatus.PENDING);

    await expect(
      testDaemon.client.deleteProject({
        projectId,
        deleteDirectory: true,
        deleteResources: true,
      }),
    ).rejects.toThrow(/cannot delete session/);
    expect((await testDaemon.client.getProject({ projectId })).project?.id).toBe(projectId);
    await expectExists(repo);
    const loaded = await testDaemon.client.getSession({ sessionId });
    expect(loaded.session?.status).toBe(SessionStatus.PENDING);
  });
});

describe('[projects-workspaces/delete-project-stale-status] 过期状态不阻塞', () => {
  it('数据库 running 但无 live turn 时允许删除资源', async () => {
    const fixture = await setup();
    fixture.testDaemon.handle.db
      .prepare('UPDATE session SET status = ? WHERE id = ?')
      .run('running', fixture.rootSessionId);
    const result = await fixture.testDaemon.client.deleteProject({
      projectId: fixture.projectId,
      deleteDirectory: false,
      deleteResources: true,
    });
    expect(result.deletedSessionCount).toBe(2);
  });
});

describe('[projects-workspaces/delete-project-unsafe-path] 不安全路径拒绝', () => {
  it('拒绝 AGENTGO_HOME 内的项目、symlink 与嵌套项目', async () => {
    const testDaemon = await daemon();
    const homeProject = await testDaemon.client.addProject({ path: testDaemon.home });
    const homeProjectId = homeProject.project?.id;
    if (homeProjectId === undefined) throw new Error('home project not added');
    await expect(
      testDaemon.client.deleteProject({
        projectId: homeProjectId,
        deleteDirectory: true,
        deleteResources: false,
      }),
    ).rejects.toThrow(/overlapping AgentGo home/);
    await expectExists(testDaemon.home);

    const repo = await gitRepo();
    const realRepo = await realpath(repo);
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    if (projectId === undefined) throw new Error('project not added');
    const target = await tempDir('agentgo-delete-symlink-target-');
    await rm(realRepo, { recursive: true, force: true });
    await symlink(target, realRepo);
    await expect(
      testDaemon.client.deleteProject({
        projectId,
        deleteDirectory: true,
        deleteResources: false,
      }),
    ).rejects.toThrow(/symlinked project path/);

    const parent = await gitRepo();
    const child = join(parent, 'child');
    await mkdir(child, { recursive: true });
    const parentAdded = await testDaemon.client.addProject({ path: parent });
    await testDaemon.client.addProject({ path: child });
    const parentId = parentAdded.project?.id;
    if (parentId === undefined) throw new Error('parent not added');
    await expect(
      testDaemon.client.deleteProject({
        projectId: parentId,
        deleteDirectory: true,
        deleteResources: false,
      }),
    ).rejects.toThrow(/nested/);
    await expectExists(parent);
  });
});

describe('[projects-workspaces/delete-project-missing-path] 缺失路径', () => {
  it('删除目录时缺失路径成功并返回 warning', async () => {
    const fixture = await setup();
    await rm(fixture.repo, { recursive: true, force: true });
    const result = await fixture.testDaemon.client.deleteProject({
      projectId: fixture.projectId,
      deleteDirectory: true,
      deleteResources: false,
    });
    expect(result.localDirectoryRemoved).toBe(false);
    expect(result.warnings.join('\n')).toContain('already missing');
    expect((await projectsFor(fixture.testDaemon)).projects.map((item) => item.id)).not.toContain(
      fixture.projectId,
    );
  });
});
