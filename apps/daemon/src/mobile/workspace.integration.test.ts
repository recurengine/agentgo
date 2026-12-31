import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type { MobileRequest } from '@agentgo/core/mobile';
import { DaemonErrorCode } from '@agentgo/proto/daemon';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { expectDaemonBusinessCode } from '../testing/errors.js';

const execFileAsync = promisify(execFile);
const daemons: TestDaemon[] = [];
const paths: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function dir(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  paths.push(path);
  return path;
}

async function gitRepo(): Promise<string> {
  const path = await dir('agentgo-mobile-project-');
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: path });
  await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: path });
  await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: path });
  await writeFile(join(path, 'README.md'), '# mobile\n');
  await execFileAsync('git', ['add', '.'], { cwd: path });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: path });
  return path;
}

function request(method: MobileRequest['method'], params: Record<string, unknown>): MobileRequest {
  return { kind: 'request', id: `req-${method}`, method, params };
}

describe('[file-inbox/create] 独立文件任务', () => {
  async function setupInbox() {
    const osHome = await realpath(await dir('agentgo-inbox-'));
    const daemon = await startTestDaemon({ osHome });
    daemons.push(daemon);
    const mobile = daemon.handle.mobile;
    const create = async (clientRequestId: string, connId = 'phone-1', agentId = 'fake-agent') => {
      const result = await mobile.dispatch(
        connId,
        request('create_file_session', { agentId, clientRequestId, projectPath: osHome }),
      ) as { session: { id: string; projectPath: string; projectId: string; agentId: string } };
      return result.session;
    };
    return { mobile, client: daemon.client, create, inbox: join(osHome, 'AgentGo', 'Inbox') };
  }

  it('首次并发分享只建一个文件处理项目，每项独立且重试复用原会话', async () => {
    const { mobile, client, create, inbox } = await setupInbox();
    const listProjects = () => mobile.dispatch('phone-1', request('list_projects', {}));
    expect(await listProjects()).toMatchObject({ projects: [] });
    const [first, retry, second] = await Promise.all([
      create('../task-A'),
      create('../task-A'),
      create('task-B'),
    ]);
    expect(first.agentId).toBe('fake-agent');
    const projectId = first.projectId;
    expect(projectId).toMatch(/^[1-9]\d*$/);
    expect(retry).toMatchObject({ id: first.id, projectId, projectPath: first.projectPath });
    expect(second.projectId).toBe(projectId);
    expect(second.id).not.toBe(first.id);
    expect(second.projectPath).not.toBe(first.projectPath);
    const tasks = await readdir(inbox);
    expect(tasks).toHaveLength(2);
    expect(tasks.map((task) => join(inbox, task))).toEqual(
      expect.arrayContaining([first.projectPath, second.projectPath]),
    );

    const path = 'output/summary.txt';
    await writeFile(join(first.projectPath, path), 'first result');
    await writeFile(join(second.projectPath, path), 'second result');
    const read = (sessionId: string) =>
      mobile.dispatch('phone-2', request('read_workspace_file', { sessionId, path }));
    expect(await create('../task-A', 'phone-2')).toMatchObject({
      id: first.id, projectId, projectPath: first.projectPath,
    });
    expect(await read(first.id)).toMatchObject({ content: 'first result', error: '' });
    expect(await read(second.id)).toMatchObject({ content: 'second result', error: '' });
    const project = {
      id: projectId,
      name: '文件处理',
      path: inbox,
      isGit: false,
      currentBranch: '',
      branchCount: 0,
      worktreeCount: 0,
      sessionCount: 2,
    };
    expect(await listProjects()).toMatchObject({ projects: [project] });
    expect(await mobile.dispatch('phone-1', request('get_project', { projectId }))).toMatchObject({
      project,
    });
    const { sessions } = await mobile.dispatch(
      'phone-1', request('list_project_sessions', { projectId }),
    ) as { sessions: Array<{ id: string; projectId: string; projectPath: string }> };
    expect(sessions).toHaveLength(2);
    for (const { id, projectPath } of [first, second]) {
      expect(sessions).toContainEqual(expect.objectContaining({ id, projectId, projectPath }));
    }
    expect(await client.listProjects({})).toMatchObject({ projects: [project] });
    await expect(create('task-B', 'phone-2', 'fake-agent-b')).rejects.toMatchObject({
      code: 'failed_precondition',
    });
    await expect(create(' '.repeat(3))).rejects.toMatchObject({ code: 'invalid_argument' });
    await expect(create('a'.repeat(129))).rejects.toMatchObject({ code: 'invalid_argument' });
  });

  it('在文件处理项目手动新建会话也有独立工作目录，同名普通项目的会话保持原目录', async () => {
    const { mobile, client, create, inbox } = await setupInbox();
    const plainPath = join(await realpath(await dir('agentgo-plain-')), '文件处理');
    await mkdir(plainPath);
    const plainId = (await client.addProject({ path: plainPath })).project?.id ?? '';
    const params = { agentId: 'fake-agent', baseBranch: '' };
    const existing = await client.createProjectSession({ ...params, projectId: plainId });
    const standalone = await client.createSession({ agentId: 'fake-agent' });
    const first = await create('shared');
    const projectId = first.projectId;
    expect(projectId).not.toBe(plainId);
    await expect(mobile.dispatch('phone-1', request('create_project_session', {
      ...params, projectId, newBranch: 'feature/manual',
    }))).rejects.toMatchObject({ code: 'failed_precondition' });
    expect(await readdir(inbox)).toHaveLength(1);
    const { session } = await mobile.dispatch(
      'phone-1', request('create_project_session', { ...params, projectId }),
    ) as { session: { id: string; projectId: string; projectPath: string } };
    expect(session.projectId).toBe(projectId);
    expect(session.id).not.toBe(first.id);
    expect(session.projectPath).not.toBe(first.projectPath);
    expect(dirname(session.projectPath)).toBe(inbox);
    const path = 'output/manual.txt';
    await writeFile(join(session.projectPath, path), 'manual result');
    expect(await mobile.dispatch('phone-1', request('read_workspace_file', {
      sessionId: session.id, path,
    }))).toMatchObject({ content: 'manual result', error: '' });
    expect(await client.listProjectSessions({ projectId: plainId })).toMatchObject({
      sessions: [{ id: existing.session?.id, projectId: plainId, projectPath: plainPath }],
    });
    const loaded = await client.getSession({ sessionId: standalone.session?.id ?? '' });
    expect(loaded.session?.projectId).toBeUndefined();
    expect(await client.deleteProject({ projectId: plainId })).toMatchObject({
      unlinkedSessionCount: 1,
    });
    expect(await client.getProject({ projectId })).toMatchObject({ project: { sessionCount: 2 } });
  });

  it('禁止移除文件处理项目或连同目录及会话删除，保留已生成文件', async () => {
    const { mobile, client, create, inbox } = await setupInbox();
    const { id, projectId, projectPath } = await create('shared');
    const path = 'output/keep.txt';
    await writeFile(join(projectPath, path), 'keep');
    expect(await client.listProjects({})).toMatchObject({
      projects: [{ id: projectId, name: '文件处理', path: inbox, sessionCount: 1 }],
    });
    for (const deleteDirectory of [false, true]) {
      for (const deleteResources of [false, true]) {
        await expectDaemonBusinessCode(
          client.deleteProject({ projectId, deleteDirectory, deleteResources }),
          DaemonErrorCode.FAILED_PRECONDITION,
        );
      }
    }
    expect(await client.getProject({ projectId })).toMatchObject({ project: { id: projectId } });
    expect(await client.listProjectSessions({ projectId })).toMatchObject({
      sessions: [{ id, projectId, projectPath }],
    });
    expect(await mobile.dispatch('phone-1', request('read_workspace_file', {
      sessionId: id, path,
    }))).toMatchObject({ content: 'keep', error: '' });
  });

  it('未指定 Agent 时沿用电脑默认值，没有默认值时不创建任务', async () => {
    const osHome = await dir('agentgo-inbox-');
    const bin = await dir('agentgo-inbox-bin-');
    await writeFile(join(bin, 'claude'), '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 });
    const daemon = await startTestDaemon({
      osHome,
      env: { AGENTGO_AGENT_BIN_DIR: bin, AGENTGO_FAKE_AGENT: '' },
    });
    daemons.push(daemon);
    const create = () => daemon.handle.mobile.dispatch(
      'phone-1',
      request('create_file_session', { clientRequestId: 'default-agent' }),
    );
    await expect(create()).rejects.toMatchObject({ code: 'invalid_argument' });
    expect(await readdir(osHome)).toEqual([]);
    expect((await daemon.client.listProjects({})).projects).toEqual([]);
    await daemon.client.setDefaultAgent({ agentId: 'claude' });
    await expect(create()).resolves.toMatchObject({ session: { agentId: 'claude' } });
  });

  it('拒绝跟随预置的收件箱目录链接', async () => {
    const osHome = await dir('agentgo-inbox-');
    const other = await dir('agentgo-other-');
    const daemon = await startTestDaemon({ osHome });
    daemons.push(daemon);
    await mkdir(join(osHome, 'AgentGo'));
    await symlink(other, join(osHome, 'AgentGo', 'Inbox'), 'junction');
    await expect(daemon.handle.mobile.dispatch('phone-1', request('create_file_session', {
      agentId: 'fake-agent',
      clientRequestId: 'a',
    }))).rejects.toMatchObject({ code: 'failed_precondition' });
    expect(await readdir(other)).toEqual([]);
    expect((await daemon.client.listProjects({})).projects).toEqual([]);
  });
});

describe('[mobile-workspace/relay-methods] 移动中继工作区方法', () => {

  it('[mobile-workspace/relay-transfer-fallback] 云会话不可用时保持截断内联', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const repo = await gitRepo();
    const content = 'x'.repeat(300 * 1024);
    await writeFile(join(repo, 'large.txt'), content);
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id ?? '';
    const created = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('create_project_session', {
        projectId,
        baseBranch: 'main',
        newBranch: 'mobile/large',
        worktreeName: 'mobile-large',
        agentId: 'fake-agent',
      }),
    )) as { session: { id: string; projectPath: string } };
    await writeFile(join(created.session.projectPath, 'large.txt'), content);
    const result = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('read_workspace_file', {
        sessionId: created.session.id,
        path: 'large.txt',
      }),
    )) as {
      content: string;
      size: number;
      truncated: boolean;
      transfer?: boolean;
      sha256?: string;
    };
    expect(result.size).toBe(Buffer.byteLength(content));
    expect(result.truncated).toBe(true);
    expect(result.transfer).not.toBe(true);
    expect(result.sha256 ?? '').toBe('');
    expect(Buffer.byteLength(result.content)).toBe(256 * 1024);

    const staged = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('stage_workspace_content', {
        sessionId: created.session.id,
        kind: 'file',
        path: 'large.txt',
      }),
    )) as { error?: string };
    expect(staged.error).toMatch(/file storage is unavailable/);
  });
  it('读取项目/分支/供应商并从项目创建会话', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const repo = await gitRepo();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id ?? '';
    const mobile = testDaemon.handle.mobile;

    const projects = (await mobile.dispatch('phone-1', request('list_projects', {}))) as {
      projects: Array<{ id: string; isGit: boolean }>;
    };
    expect(projects.projects.map((item) => item.id)).toContain(projectId);
    expect(projects.projects.find((item) => item.id === projectId)?.isGit).toBe(true);
    const detail = (await mobile.dispatch('phone-1', request('get_project', { projectId }))) as {
      project: { currentBranch: string; isGit: boolean };
    };
    expect(detail.project.currentBranch).toBe('main');
    expect(detail.project.isGit).toBe(true);
    const branches = (await mobile.dispatch('phone-1', request('list_branches', { projectId }))) as {
      branches: Array<{ name: string; current: boolean }>;
    };
    expect(branches.branches.find((branch) => branch.name === 'main')?.current).toBe(true);
    const worktrees = (await mobile.dispatch('phone-1', request('list_worktrees', { projectId }))) as {
      worktrees: unknown[];
    };
    expect(worktrees.worktrees.length).toBeGreaterThan(0);

    const plainPath = await dir('agentgo-mobile-plain-');
    const plainAdded = await testDaemon.client.addProject({ path: plainPath });
    const plainProjectId = plainAdded.project?.id ?? '';
    const plainProjects = (await mobile.dispatch('phone-1', request('list_projects', {}))) as {
      projects: Array<{ id: string; isGit: boolean }>;
    };
    expect(plainProjects.projects.find((item) => item.id === plainProjectId)?.isGit).toBe(false);
    const plainDetail = (await mobile.dispatch(
      'phone-1',
      request('get_project', { projectId: plainProjectId }),
    )) as { project: { isGit: boolean } };
    expect(plainDetail.project.isGit).toBe(false);
    const plainBranches = (await mobile.dispatch(
      'phone-1',
      request('list_branches', { projectId: plainProjectId }),
    )) as { branches: unknown[] };
    expect(plainBranches.branches).toEqual([]);
    const plainWorktrees = (await mobile.dispatch(
      'phone-1',
      request('list_worktrees', { projectId: plainProjectId }),
    )) as { worktrees: unknown[] };
    expect(plainWorktrees.worktrees).toEqual([]);

    const created = (await mobile.dispatch(
      'phone-1',
      request('create_project_session', {
        projectId,
        baseBranch: 'main',
        newBranch: 'mobile/session',
        worktreeName: 'mobile-tree',
        agentId: 'fake-agent',
      }),
    )) as { session: { id: string; projectId: string; projectPath: string } };
    expect(created.session.projectId).toBe(projectId);
    expect(created.session.projectPath).toContain('mobile-tree');
    await writeFile(join(created.session.projectPath, 'mobile.txt'), 'from mobile\n');
    const changes = (await mobile.dispatch(
      'phone-1',
      request('get_changes', { sessionId: created.session.id }),
    )) as { changes: Array<{ path: string }> };
    expect(changes.changes.map((item) => item.path)).toContain('mobile.txt');
    const files = (await mobile.dispatch(
      'phone-1',
      request('list_dir', { sessionId: created.session.id }),
    )) as { entries: Array<{ path: string; directory: boolean }> };
    expect(files.entries.some((item) => item.path === 'mobile.txt' && !item.directory)).toBe(true);
    const sessions = (await mobile.dispatch(
      'phone-1',
      request('list_project_sessions', { projectId }),
    )) as { sessions: Array<{ id: string }> };
    expect(sessions.sessions.length).toBe(1);

    const providers = (await mobile.dispatch('phone-1', request('list_providers', {}))) as {
      providers: unknown[];
    };
    expect(Array.isArray(providers.providers)).toBe(true);
    await expect(
      mobile.dispatch('phone-1', {
        ...request('list_projects', {}),
        method: 'list_skills' as unknown as MobileRequest['method'],
      }),
    ).rejects.toThrow('unknown mobile method');
    await expect(
      mobile.dispatch('phone-1', request('get_project', { projectId: 'missing' })),
    ).rejects.toThrow();
  });

  it('逐层浏览电脑目录并添加项目', async () => {
    const root = await dir('agentgo-mobile-browse-');
    await mkdir(join(root, 'alpha', 'nested'), { recursive: true });
    await mkdir(join(root, 'beta'), { recursive: true });
    await mkdir(join(root, '.hidden'), { recursive: true });
    await writeFile(join(root, 'README.md'), 'root\n');
    const testDaemon = await startTestDaemon({ scenario: 'happy', osHome: root });
    daemons.push(testDaemon);
    const mobile = testDaemon.handle.mobile;
    const rootPath = await realpath(root);

    const top = (await mobile.dispatch('phone-1', request('browse_dirs', {}))) as {
      path: string;
      parent: string;
      dirs: Array<{ name: string; path: string }>;
      error?: string;
    };
    expect(top.error).toBeUndefined();
    expect(top.path).toBe(rootPath);
    expect(top.dirs.map((entry) => entry.name)).toEqual(['alpha', 'beta']);
    expect(top.dirs.every((entry) => entry.path.startsWith(rootPath))).toBe(true);

    const alpha = (await mobile.dispatch(
      'phone-1',
      request('browse_dirs', { path: join(root, 'alpha') }),
    )) as { path: string; parent: string; dirs: Array<{ name: string }>; error?: string };
    expect(alpha.error).toBeUndefined();
    expect(alpha.path).toBe(join(rootPath, 'alpha'));
    expect(alpha.parent).toBe(rootPath);
    expect(alpha.dirs.map((entry) => entry.name)).toEqual(['nested']);

    const added = (await mobile.dispatch(
      'phone-1',
      request('add_project', { path: alpha.path }),
    )) as { project: { id: string; name: string; path: string } };
    expect(added.project.name).toBe('alpha');
    expect(added.project.path).toBe(alpha.path);
    const projects = (await mobile.dispatch('phone-1', request('list_projects', {}))) as {
      projects: Array<{ id: string; path: string }>;
    };
    expect(projects.projects.some((project) => project.id === added.project.id)).toBe(true);

    const relative = (await mobile.dispatch(
      'phone-1',
      request('browse_dirs', { path: 'alpha' }),
    )) as { error?: string };
    expect(relative.error).toMatch(/absolute/);
    const missing = (await mobile.dispatch(
      'phone-1',
      request('browse_dirs', { path: join(root, 'missing') }),
    )) as { error?: string };
    expect(missing.error).toMatch(/not found/);
    const file = (await mobile.dispatch(
      'phone-1',
      request('browse_dirs', { path: join(root, 'README.md') }),
    )) as { error?: string };
    expect(file.error).toMatch(/not a directory/);
  });
});

describe('[mobile-workspace/agents-providers] 移动端模型范围', () => {
  it('list_models 只返回当前 Agent 官方模型', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const mobile = testDaemon.handle.mobile;

    const claude = (await mobile.dispatch(
      'phone-1',
      request('list_models', { agentId: 'claude' }),
    )) as { models: Array<{ model: { providerId: string; modelId: string } }> };
    expect(claude.models.some((item) => item.model.providerId === 'anthropic')).toBe(true);
    expect(claude.models.some((item) => item.model.providerId === 'fake')).toBe(false);

    const fake = (await mobile.dispatch(
      'phone-1',
      request('list_models', { agentId: 'fake-agent' }),
    )) as { models: Array<{ model: { providerId: string; modelId: string } }> };
    expect(fake.models.some((item) => item.model.providerId === 'fake')).toBe(true);
    expect(fake.models.some((item) => item.model.providerId === 'anthropic')).toBe(false);
  });

  it('[mobile-workspace/relay-model-metadata] list_models 返回供应商显示名与官方标记', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const mobile = testDaemon.handle.mobile;

    const claude = (await mobile.dispatch(
      'phone-1',
      request('list_models', { agentId: 'claude' }),
    )) as {
      models: Array<{
        model: { providerId: string; modelId: string };
        providerName?: string;
        providerOfficial?: boolean;
      }>;
    };
    expect(claude.models.length).toBeGreaterThan(0);
    for (const item of claude.models) {
      expect(item.providerName).toBe('Anthropic');
      expect(item.providerOfficial).toBe(true);
    }

    const fake = (await mobile.dispatch(
      'phone-1',
      request('list_models', { agentId: 'fake-agent' }),
    )) as { models: Array<{ providerName?: string; providerOfficial?: boolean }> };
    expect(fake.models.length).toBeGreaterThan(0);
    for (const item of fake.models) {
      expect(item.providerName).toBe('Fake');
      expect(item.providerOfficial).toBe(true);
    }
  });
});

describe('[mobile-remote-access/relay-official-subscriptions] 官方订阅元数据', () => {
  it('[mobile-remote-access/relay-official-subscriptions] 返回已安装 Agent 的登录状态', async () => {
    const testDaemon = await startTestDaemon({
      scenario: 'happy',
      officialSubscriptionsEnabled: true,
      isAgentInstalled: (agentId) => agentId === 'claude',
      loginProbe: {
        statusFor: async () => 'unauthenticated',
        invalidate: () => undefined,
      },
    });
    daemons.push(testDaemon);

    const result = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('list_providers', {}),
    )) as {
      providers: unknown[];
      officialSubscriptions: Array<{
        agentId: string;
        agentName: string;
        providerName: string;
        installed: boolean;
        authenticated: boolean;
        subscriptionLogin: boolean;
        loginStatus: string;
        planName: string;
      }>;
    };
    expect(result.providers).toEqual([]);
    expect(result.officialSubscriptions).toEqual([
      {
        agentId: 'claude',
        agentName: 'Claude Code',
        providerName: 'Anthropic',
        installed: true,
        authenticated: false,
        subscriptionLogin: false,
        loginStatus: 'unauthenticated',
        planName: '',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/token|credential/i);
  });

  it('[mobile-remote-access/relay-official-subscriptions-empty] 服务未启用返回空数组', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);

    const result = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('list_providers', {}),
    )) as { providers: unknown[]; officialSubscriptions: unknown[] };
    expect(result.providers).toEqual([]);
    expect(result.officialSubscriptions).toEqual([]);
  });
});

describe('[mobile-workspace/relay-workspace-revision] 工作区 revision 与按需读取', () => {
  it('元数据列表、unchanged、按需 diff/全文与文件增量', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const repo = await gitRepo();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id ?? '';
    const mobile = testDaemon.handle.mobile;
    const created = (await mobile.dispatch(
      'phone-1',
      request('create_project_session', {
        projectId,
        baseBranch: 'main',
        newBranch: 'mobile/lazy',
        worktreeName: 'lazy-tree',
        agentId: 'fake-agent',
      }),
    )) as { session: { id: string; projectPath: string } };
    const sessionId = created.session.id;
    const workspace = created.session.projectPath;

    await writeFile(join(workspace, 'new.txt'), 'one\ntwo\n');
    const changes = (await mobile.dispatch(
      'phone-1',
      request('get_changes', { sessionId }),
    )) as {
      changes: Array<{
        path: string;
        status: string;
        additions: number;
        deletions: number;
        diff?: string;
      }>;
      revision: string;
      unchanged: boolean;
      truncated: boolean;
      error: string;
    };
    expect(changes.error).toBe('');
    expect(changes.revision).toMatch(/^mw1:/);
    const newFile = changes.changes.find((item) => item.path === 'new.txt');
    expect(newFile?.additions).toBe(2);
    expect(newFile?.deletions).toBe(0);
    expect(newFile?.diff).toBeUndefined();

    const unchanged = (await mobile.dispatch(
      'phone-1',
      request('get_changes', { sessionId, knownRevision: changes.revision }),
    )) as { changes: unknown[]; revision: string; unchanged: boolean };
    expect(unchanged.unchanged).toBe(true);
    expect(unchanged.changes).toEqual([]);
    expect(unchanged.revision).toBe(changes.revision);

    const diff = (await mobile.dispatch(
      'phone-1',
      request('get_change_diff', { sessionId, path: 'new.txt' }),
    )) as { diff: string; error: string; revision: string };
    expect(diff.error).toBe('');
    expect(diff.diff).toContain('+one');
    expect(diff.revision).toBe(changes.revision);

    const invalidDiff = (await mobile.dispatch(
      'phone-1',
      request('get_change_diff', { sessionId, path: '../escape.txt' }),
    )) as { error: string };
    expect(invalidDiff.error).toMatch(/invalid path/);
    const notChanged = (await mobile.dispatch(
      'phone-1',
      request('get_change_diff', { sessionId, path: 'README.md' }),
    )) as { error: string };
    expect(notChanged.error).toMatch(/not in the current change list/);

    const content = (await mobile.dispatch(
      'phone-1',
      request('read_workspace_file', { sessionId, path: 'new.txt' }),
    )) as { content: string; size: number; binary: boolean; error: string };
    expect(content.error).toBe('');
    expect(content.content).toBe('one\ntwo\n');
    expect(content.size).toBe(8);
    expect(content.binary).toBe(false);

    const escaped = (await mobile.dispatch(
      'phone-1',
      request('read_workspace_file', { sessionId, path: '../escape.txt' }),
    )) as { error: string };
    expect(escaped.error).toMatch(/invalid path/);
    const internal = (await mobile.dispatch(
      'phone-1',
      request('read_workspace_file', { sessionId, path: '.agentgo/secret' }),
    )) as { error: string };
    expect(internal.error).toMatch(/invalid path/);

    const listing = (await mobile.dispatch(
      'phone-1',
      request('list_dir', { sessionId }),
    )) as {
      entries: Array<{ path: string; size: number; updatedAt: number; directory: boolean }>;
      revision: string;
      unchanged: boolean;
      error: string;
    };
    expect(listing.error).toBe('');
    expect(listing.revision).toMatch(/^mw1:dir:/);
    expect(listing.entries.some((item) => item.path === 'new.txt' && !item.directory)).toBe(true);

    const listingUnchanged = (await mobile.dispatch(
      'phone-1',
      request('list_dir', { sessionId, knownRevision: listing.revision }),
    )) as { entries: unknown[]; revision: string; unchanged: boolean };
    expect(listingUnchanged.unchanged).toBe(true);
    expect(listingUnchanged.entries).toEqual([]);
    expect(listingUnchanged.revision).toBe(listing.revision);

    await writeFile(join(workspace, 'new.txt'), 'one\ntwo\nthree\n');
    const changed = (await mobile.dispatch(
      'phone-1',
      request('list_dir', { sessionId, knownRevision: listing.revision }),
    )) as {
      entries: Array<{ path: string; size: number }>;
      unchanged: boolean;
      revision: string;
    };
    expect(changed.unchanged).toBe(false);
    expect(changed.revision).not.toBe(listing.revision);
    expect(changed.entries.some((item) => item.path === 'new.txt')).toBe(true);
  });
});

describe('[projects-workspaces/new-session-project-recency-persist] 移动端记录项目最近选择', () => {
  it('通过中继方法记录选择并在项目列表中读回', async () => {
    const testDaemon = await startTestDaemon('happy');
    daemons.push(testDaemon);
    const added = await testDaemon.client.addProject({ path: await dir('agentgo-mobile-project-') });
    const projectId = added.project?.id ?? '';

    const recorded = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('record_project_selection', { projectId }),
    )) as { lastSelectedAt: number };
    const listed = (await testDaemon.handle.mobile.dispatch(
      'phone-1',
      request('list_projects', {}),
    )) as { projects: Array<{ id: string; lastSelectedAt?: number }> };

    expect(listed.projects.find((project) => project.id === projectId)?.lastSelectedAt).toBe(
      recorded.lastSelectedAt,
    );
  });
});
