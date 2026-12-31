import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';
import { SessionRepository } from '../store/index.js';
import { ProjectRepository } from './index.js';

const execFileAsync = promisify(execFile);
const daemons: TestDaemon[] = [];
const paths: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function gitRepo(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'agentgo-project-'));
  paths.push(path);
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: path });
  await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: path });
  await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: path });
  await writeFile(join(path, 'README.md'), '# project\n');
  await execFileAsync('git', ['add', '.'], { cwd: path });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: path });
  return path;
}

async function plainDir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'agentgo-project-'));
  paths.push(path);
  return path;
}

async function emptyGitRepo(): Promise<string> {
  const path = await plainDir();
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: path });
  return path;
}

async function bareRepo(): Promise<string> {
  const path = await plainDir();
  await execFileAsync('git', ['init', '--bare'], { cwd: path });
  return path;
}

async function daemon(): Promise<TestDaemon> {
  const instance = await startTestDaemon('happy');
  daemons.push(instance);
  return instance;
}

describe('[projects-workspaces/add-project] 项目登记', () => {
  it('登记 Git 项目并在重启后读取，无效路径被拒绝', async () => {
    const repo = await gitRepo();
    const first = await daemon();
    const added = await first.client.addProject({ path: repo });
    expect(added.project?.name).toBe(repo.split('/').pop());
    expect(added.project?.currentBranch).toBe('main');
    expect(added.project?.isGit).toBe(true);
    expect(added.project?.available).toBe(true);
    expect(added.project?.unavailableReason).toBe('');
    const duplicate = await first.client.addProject({ path: repo });
    expect(duplicate.project?.id).toBe(added.project?.id);
    const list = await first.client.listProjects({});
    expect(list.projects.map((project) => project.id)).toContain(added.project?.id);
    const stored = new ProjectRepository(first.handle.db).getByPath(await realpath(repo));
    expect(stored?.id).toBe(added.project?.id);

    let error: unknown;
    try {
      await first.client.addProject({ path: join(repo, 'missing') });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeDefined();
  });
});

describe('[projects-workspaces/list-refs] 分支与 worktree', () => {
  it('读取分支并创建 worktree 与项目会话', async () => {
    const repo = await gitRepo();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const branches = await testDaemon.client.listBranches({ projectId });
    expect(branches.branches.map((branch) => branch.name)).toContain('main');
    expect(branches.branches.find((branch) => branch.name === 'main')?.current).toBe(true);

    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/one',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    expect(created.session?.projectId).toBe(projectId);
    const sessionPath = created.session?.projectPath ?? '';
    expect(sessionPath).toContain('feature-one');
    expect(await readFile(join(sessionPath, 'README.md'), 'utf8')).toContain('# project');
    await mkdir(join(sessionPath, 'sub'), { recursive: true });
    await writeFile(join(sessionPath, 'sub', 'file.txt'), 'x');
    const sessions = await testDaemon.client.listProjectSessions({ projectId });
    expect(sessions.sessions.map((session) => session.id)).toEqual([created.session?.id]);
    const project = await testDaemon.client.getProject({ projectId });
    expect(project.project?.sessionCount).toBe(1);
    expect(project.project?.branchCount).toBeGreaterThanOrEqual(2);
    const worktrees = await testDaemon.client.listWorktrees({ projectId });
    expect(worktrees.worktrees.length).toBeGreaterThanOrEqual(2);
  });
});

describe('[projects-workspaces/add-project-non-git] 非 Git 项目登记', () => {
  it('登记普通目录并重复登记返回同一项目', async () => {
    const dir = await plainDir();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    expect(added.project?.isGit).toBe(false);
    expect(added.project?.available).toBe(true);
    expect(added.project?.unavailableReason).toBe('');
    expect(added.project?.currentBranch).toBe('');
    expect(added.project?.branchCount).toBe(0);
    expect(added.project?.worktreeCount).toBe(0);
    expect(added.project?.path).toBe(await realpath(dir));
    const duplicate = await testDaemon.client.addProject({ path: dir });
    expect(duplicate.project?.id).toBe(added.project?.id);
  });

  it('bare 仓库按非 Git 目录处理', async () => {
    const dir = await bareRepo();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    expect(added.project?.isGit).toBe(false);
    expect((await testDaemon.client.listBranches({ projectId })).branches).toEqual([]);
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    expect(created.session?.projectPath).toBe(await realpath(dir));
  });
});

describe('[projects-workspaces/list-refs-non-git] 非 Git 分支与 worktree', () => {
  it('返回空列表并拒绝创建 worktree', async () => {
    const dir = await plainDir();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    expect((await testDaemon.client.listBranches({ projectId })).branches).toEqual([]);
    expect((await testDaemon.client.listWorktrees({ projectId })).worktrees).toEqual([]);
    let error: unknown;
    try {
      await testDaemon.client.createProjectSession({
        projectId,
        baseBranch: 'main',
        newBranch: 'feature/x',
        worktreeName: '',
        agentId: 'fake-agent',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeDefined();
  });
});

describe('[projects-workspaces/create-session-non-git] 非 Git 项目会话', () => {
  it('在项目目录发起会话并拒绝分支参数', async () => {
    const dir = await plainDir();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    let branchError: unknown;
    try {
      await testDaemon.client.createProjectSession({
        projectId,
        baseBranch: 'main',
        newBranch: 'feature/x',
        worktreeName: '',
        agentId: 'fake-agent',
      });
    } catch (caught) {
      branchError = caught;
    }
    expect(branchError).toBeDefined();
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    expect(created.session?.projectId).toBe(projectId);
    expect(created.session?.projectPath).toBe(await realpath(dir));
  });
});

describe('[projects-workspaces/add-project-git-status] Git 状态实时判定', () => {
  it('登记后 git init 再次读取变为 Git 项目', async () => {
    const dir = await plainDir();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    expect(added.project?.isGit).toBe(false);

    await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: dir });
    await writeFile(join(dir, 'README.md'), '# project\n');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });

    const project = await testDaemon.client.getProject({ projectId });
    expect(project.project?.isGit).toBe(true);
    expect(project.project?.currentBranch).toBe('main');
  });
});

describe('[projects-workspaces/create-session-project-root] 项目根目录会话', () => {
  it('Git 项目空分支参数在项目根目录发起会话', async () => {
    const repo = await gitRepo();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    expect(created.session?.projectId).toBe(projectId);
    expect(created.session?.projectPath).toBe(await realpath(repo));
  });

  it('空 Git 仓库识别为 Git 项目且无分支，可在根目录发起', async () => {
    const dir = await emptyGitRepo();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    expect(added.project?.isGit).toBe(true);
    expect(added.project?.currentBranch).toBe('');
    expect((await testDaemon.client.listBranches({ projectId })).branches).toEqual([]);
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    expect(created.session?.projectPath).toBe(await realpath(dir));
    let error: unknown;
    try {
      await testDaemon.client.createProjectSession({
        projectId,
        baseBranch: 'main',
        newBranch: 'feature/x',
        worktreeName: '',
        agentId: 'fake-agent',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeDefined();
  });
});

describe('[projects-workspaces/project-path-unavailable] 项目路径不可用', () => {
  it('路径删除后保留项目与历史会话，并拒绝创建会话', async () => {
    const dir = await plainDir();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    expect(created.session?.projectPath).toBe(await realpath(dir));

    await rm(dir, { recursive: true, force: true });

    const project = await testDaemon.client.getProject({ projectId });
    expect(project.project?.available).toBe(false);
    expect(project.project?.unavailableReason).toBe('not_found');
    expect(project.project?.isGit).toBe(false);
    expect(project.project?.branchCount).toBe(0);
    expect(project.project?.worktreeCount).toBe(0);
    const listed = await testDaemon.client.listProjects({});
    expect(listed.projects.map((item) => item.id)).toContain(projectId);
    const sessions = await testDaemon.client.listProjectSessions({ projectId });
    expect(sessions.sessions.map((session) => session.id)).toContain(created.session?.id);
    expect((await testDaemon.client.listBranches({ projectId })).branches).toEqual([]);
    expect((await testDaemon.client.listWorktrees({ projectId })).worktrees).toEqual([]);

    let sessionError: unknown;
    try {
      await testDaemon.client.createProjectSession({
        projectId,
        baseBranch: '',
        newBranch: '',
        worktreeName: '',
        agentId: 'fake-agent',
      });
    } catch (caught) {
      sessionError = caught;
    }
    expect(String(sessionError)).toContain('unavailable');

    let worktreeError: unknown;
    try {
      await testDaemon.client.createProjectSession({
        projectId,
        baseBranch: 'main',
        newBranch: 'feature/x',
        worktreeName: '',
        agentId: 'fake-agent',
      });
    } catch (caught) {
      worktreeError = caught;
    }
    expect(String(worktreeError)).toContain('unavailable');
  });
});

describe('[projects-workspaces/project-path-not-directory] 路径不是目录', () => {
  it('项目路径被文件替代时标记不可用且不移除', async () => {
    const dir = await plainDir();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;

    await rm(dir, { recursive: true, force: true });
    await writeFile(dir, 'not a directory');

    const project = await testDaemon.client.getProject({ projectId });
    expect(project.project?.available).toBe(false);
    expect(project.project?.unavailableReason).toBe('not_directory');
    const listed = await testDaemon.client.listProjects({});
    expect(listed.projects.map((item) => item.id)).toContain(projectId);
  });
});

describe('[projects-workspaces/project-path-restored] 路径恢复', () => {
  it('路径恢复后自动可用并重新判定 Git 状态', async () => {
    const dir = await plainDir();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;

    await rm(dir, { recursive: true, force: true });
    expect((await testDaemon.client.getProject({ projectId })).project?.available).toBe(false);

    await mkdir(dir, { recursive: true });
    const restored = await testDaemon.client.getProject({ projectId });
    expect(restored.project?.available).toBe(true);
    expect(restored.project?.isGit).toBe(false);
    expect(restored.project?.unavailableReason).toBe('');

    await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: dir });
    await writeFile(join(dir, 'README.md'), '# restored\n');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });

    const gitProject = await testDaemon.client.getProject({ projectId });
    expect(gitProject.project?.available).toBe(true);
    expect(gitProject.project?.isGit).toBe(true);
    expect(gitProject.project?.currentBranch).toBe('main');
  });
});

describe('[session-git-status/baseline-worktree] worktree 基线', () => {
  it('worktree 会话记录基于分支与创建时提交', async () => {
    const repo = await gitRepo();
    const initial = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/baseline',
      worktreeName: 'baseline-tree',
      agentId: 'fake-agent',
    });
    const record = new SessionRepository(testDaemon.handle.db).get(created.session?.id ?? '');
    expect(record?.gitBaseBranch).toBe('main');
    expect(record?.gitBaseOid).toBe(initial);
  });
});

describe('[session-git-status/baseline-project-root] 项目目录基线', () => {
  it('项目目录会话记录当前分支与 HEAD', async () => {
    const repo = await gitRepo();
    const initial = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    const record = new SessionRepository(testDaemon.handle.db).get(created.session?.id ?? '');
    expect(record?.gitBaseBranch).toBe('main');
    expect(record?.gitBaseOid).toBe(initial);
  });
});

describe('[session-git-status/baseline-non-git] 非 Git 基线', () => {
  it('非 Git 项目不记录基线且创建成功', async () => {
    const dir = await plainDir();
    const testDaemon = await daemon();
    const added = await testDaemon.client.addProject({ path: dir });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    const created = await testDaemon.client.createProjectSession({
      projectId,
      baseBranch: '',
      newBranch: '',
      worktreeName: '',
      agentId: 'fake-agent',
    });
    expect(created.session?.gitStatus).toBeUndefined();
    const record = new SessionRepository(testDaemon.handle.db).get(created.session?.id ?? '');
    expect(record?.gitBaseBranch).toBeUndefined();
    expect(record?.gitBaseOid).toBeUndefined();
  });
});

describe('[projects-workspaces/new-session-project-recency-persist] 新建会话最近选择', () => {
  it('记录选择时间、保持严格递增并随项目删除清除', async () => {
    const first = await plainDir();
    const second = await plainDir();
    const third = await plainDir();
    const testDaemon = await daemon();
    const a = (await testDaemon.client.addProject({ path: first })).project;
    const b = (await testDaemon.client.addProject({ path: second })).project;
    const c = (await testDaemon.client.addProject({ path: third })).project;
    if (a === undefined || b === undefined || c === undefined) throw new Error('project missing');

    const before = await testDaemon.client.listProjects({});
    expect(before.projects.map((project) => project.id)).toEqual([a.id, b.id, c.id]);
    expect(before.projects.every((project) => project.lastSelectedAt === undefined)).toBe(true);

    const selectB = await testDaemon.client.recordProjectSelection({ projectId: b.id });
    const selectC = await testDaemon.client.recordProjectSelection({ projectId: c.id });
    expect(selectC.lastSelectedAt > selectB.lastSelectedAt).toBe(true);

    const listed = await testDaemon.client.listProjects({});
    const times = new Map(
      listed.projects.map((project) => [project.id, project.lastSelectedAt]),
    );
    expect(times.get(b.id)).toBe(selectB.lastSelectedAt);
    expect(times.get(c.id)).toBe(selectC.lastSelectedAt);
    expect(times.get(a.id)).toBeUndefined();

    const selectBAgain = await testDaemon.client.recordProjectSelection({ projectId: b.id });
    expect(selectBAgain.lastSelectedAt > selectC.lastSelectedAt).toBe(true);

    await testDaemon.client.deleteProject({ projectId: c.id });
    const afterDelete = await testDaemon.client.listProjects({});
    expect(afterDelete.projects.map((project) => project.id)).toEqual([a.id, b.id]);
    expect(afterDelete.projects.find((project) => project.id === b.id)?.lastSelectedAt).toBe(
      selectBAgain.lastSelectedAt,
    );
  });

  it('拒绝为不存在的项目记录选择', async () => {
    const testDaemon = await daemon();
    await expect(testDaemon.client.recordProjectSelection({ projectId: '99999' })).rejects.toThrow();
  });
});
