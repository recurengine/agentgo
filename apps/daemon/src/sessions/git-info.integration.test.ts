import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { probeWorkspaceGitInfo, type GitStatusBaseline } from './git-info.js';

const execFileAsync = promisify(execFile);
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function probeStatus(
  workspace: string,
  baseline: GitStatusBaseline,
) {
  return (await probeWorkspaceGitInfo(workspace, baseline))?.status ?? null;
}

async function repo(): Promise<{ dir: string; initial: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-git-status-'));
  dirs.push(dir);
  await git(dir, ['init', '-b', 'main']);
  await git(dir, ['config', 'user.email', 'e2e@example.com']);
  await git(dir, ['config', 'user.name', 'E2E']);
  await writeFile(join(dir, 'README.md'), '# project\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-m', 'init']);
  return { dir, initial: await git(dir, ['rev-parse', 'HEAD']) };
}

async function commit(dir: string, message: string): Promise<string> {
  await writeFile(join(dir, `file-${message}.txt`), `${message}\n`);
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

async function worktree(dir: string, branch: string): Promise<string> {
  const tree = `${dir}-${branch.replaceAll('/', '-')}`;
  dirs.push(tree);
  await git(dir, ['worktree', 'add', '-b', branch, tree, 'main']);
  return tree;
}

describe('[session-git-status/uncommitted] 未提交状态', () => {
  it('工作区有修改时优先返回 uncommitted', async () => {
    const { dir, initial } = await repo();
    await writeFile(join(dir, 'README.md'), '# project\nchanged\n');
    const status = await probeStatus(dir, { branch: 'main', oid: initial });
    expect(status).toEqual({
      state: 'uncommitted',
      branch: 'main',
      changeCount: 1,
      commitCount: 0,
    });
  });

  it('未跟踪目录按一个条目计数', async () => {
    const { dir, initial } = await repo();
    await mkdir(join(dir, 'newdir'));
    await writeFile(join(dir, 'newdir/a.txt'), 'a\n');
    const status = await probeStatus(dir, { branch: 'main', oid: initial });
    expect(status?.state).toBe('uncommitted');
    expect(status?.changeCount).toBe(1);
  });
});

describe('[session-git-status/internal-paths-ignored] 内部路径忽略', () => {
  it('只有 .agentgo 变化时不返回状态', async () => {
    const { dir, initial } = await repo();
    await mkdir(join(dir, '.agentgo'));
    await writeFile(join(dir, '.agentgo/state.db'), '');
    await expect(
      probeStatus(dir, { branch: 'main', oid: initial }),
    ).resolves.toBeNull();
  });
});

describe('[session-git-status/no-new-commits] 无新增提交', () => {
  it('干净且基线 tip 时返回 null', async () => {
    const { dir, initial } = await repo();
    await expect(
      probeStatus(dir, { branch: 'main', oid: initial }),
    ).resolves.toBeNull();
  });

  it('已有历史提交但会话没有新增提交时不返回状态', async () => {
    const { dir } = await repo();
    await commit(dir, 'preexisting');
    const baseline = await git(dir, ['rev-parse', 'HEAD']);
    await expect(
      probeStatus(dir, { branch: 'main', oid: baseline }),
    ).resolves.toBeNull();
  });
});

describe('[session-git-status/unmerged] 未合并', () => {
  it('项目目录会话有新增提交且无其他分支包含时返回 unmerged', async () => {
    const { dir, initial } = await repo();
    await commit(dir, 'session-work');
    const status = await probeStatus(dir, { branch: 'main', oid: initial });
    expect(status).toEqual({
      state: 'unmerged',
      branch: 'main',
      changeCount: 0,
      commitCount: 1,
    });
  });

  it('worktree 会话有新增提交时返回 unmerged', async () => {
    const { dir, initial } = await repo();
    const tree = await worktree(dir, 'feature/x');
    await commit(tree, 'feature-work');
    const status = await probeStatus(tree, { branch: 'main', oid: initial });
    expect(status?.state).toBe('unmerged');
    expect(status?.branch).toBe('feature/x');
    expect(status?.commitCount).toBe(1);
  });
});

describe('[session-git-status/merged-no-indicator] 已合入本地分支', () => {
  it('worktree HEAD 被 main 包含时不返回状态', async () => {
    const { dir, initial } = await repo();
    const tree = await worktree(dir, 'feature/x');
    await commit(tree, 'feature-work');
    await git(dir, ['merge', '--ff-only', 'feature/x']);
    await expect(
      probeStatus(tree, { branch: 'main', oid: initial }),
    ).resolves.toBeNull();
  });
});

describe('[session-git-status/merged-remote-tracking-no-indicator] 已合入远程跟踪分支', () => {
  it('远程跟踪 ref 包含 HEAD 时不返回状态', async () => {
    const { dir, initial } = await repo();
    const tree = await worktree(dir, 'feature/x');
    const head = await commit(tree, 'feature-work');
    await git(dir, ['update-ref', 'refs/remotes/origin/main', head]);
    await expect(
      probeStatus(tree, { branch: 'main', oid: initial }),
    ).resolves.toBeNull();
  });
});

describe('[session-git-status/merged-excludes-same-branch] 同名分支排除', () => {
  it('同名远程跟踪分支与 remote HEAD 不算合并', async () => {
    const { dir, initial } = await repo();
    const tree = await worktree(dir, 'feature/x');
    const head = await commit(tree, 'feature-work');
    await git(dir, ['update-ref', 'refs/remotes/origin/feature/x', head]);
    await git(dir, [
      'symbolic-ref',
      'refs/remotes/origin/HEAD',
      'refs/remotes/origin/feature/x',
    ]);
    const status = await probeStatus(tree, { branch: 'main', oid: initial });
    expect(status?.state).toBe('unmerged');
  });
});

describe('[session-git-status/detached] detached HEAD', () => {
  it('脏工作区返回 uncommitted，干净时不返回状态', async () => {
    const { dir, initial } = await repo();
    await git(dir, ['checkout', '--detach', 'HEAD']);
    await writeFile(join(dir, 'README.md'), '# project\nchanged\n');
    const dirty = await probeStatus(dir, { branch: 'main', oid: initial });
    expect(dirty?.state).toBe('uncommitted');
    expect(dirty?.branch).toBe('');
    await git(dir, ['checkout', '--', 'README.md']);
    await expect(
      probeStatus(dir, { branch: 'main', oid: initial }),
    ).resolves.toBeNull();
  });
});

describe('[session-git-status/non-git] 非 Git 目录', () => {
  it('非 Git 目录返回 null', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-git-plain-'));
    dirs.push(dir);
    await expect(
      probeStatus(dir, { branch: 'main', oid: '' }),
    ).resolves.toBeNull();
  });
});

describe('[session-git-status/probe-failure] 工作区不可用', () => {
  it('目录被删除后返回 null', async () => {
    const { dir, initial } = await repo();
    await rm(dir, { recursive: true, force: true });
    await expect(
      probeStatus(dir, { branch: 'main', oid: initial }),
    ).resolves.toBeNull();
  });
});

describe('unborn HEAD 基线探测', () => {
  it('创建于 unborn HEAD 的会话提交后返回 unmerged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-git-unborn-'));
    dirs.push(dir);
    await git(dir, ['init', '-b', 'main']);
    await git(dir, ['config', 'user.email', 'e2e@example.com']);
    await git(dir, ['config', 'user.name', 'E2E']);
    await writeFile(join(dir, 'README.md'), '# project\n');
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-m', 'first']);
    const status = await probeStatus(dir, { branch: 'main', oid: '' });
    expect(status?.state).toBe('unmerged');
    expect(status?.commitCount).toBe(1);
  });
});

describe('[session-git-status/workspace-branch] 干净工作区返回当前分支', () => {
  it('worktree 干净时返回分支且无展示状态', async () => {
    const { dir, initial } = await repo();
    const tree = await worktree(dir, 'feature/x');
    await expect(
      probeWorkspaceGitInfo(tree, { branch: 'main', oid: initial }),
    ).resolves.toEqual({ branch: 'feature/x', status: null });
  });

  it('项目目录干净时返回当前分支', async () => {
    const { dir, initial } = await repo();
    const info = await probeWorkspaceGitInfo(dir, { branch: 'main', oid: initial });
    expect(info?.branch).toBe('main');
    expect(info?.status).toBeNull();
  });
});

describe('[session-git-status/workspace-branch-updates] 切换分支后刷新', () => {
  it('切换分支后下一次探测返回新分支', async () => {
    const { dir, initial } = await repo();
    const tree = await worktree(dir, 'feature/x');
    await git(tree, ['checkout', '-b', 'feature/y']);
    const info = await probeWorkspaceGitInfo(tree, { branch: 'main', oid: initial });
    expect(info?.branch).toBe('feature/y');
    expect(info?.status).toBeNull();
  });
});

describe('[session-git-status/workspace-branch-omitted] 无法解析分支时省略', () => {
  it('detached HEAD 分支为空', async () => {
    const { dir, initial } = await repo();
    await git(dir, ['checkout', '--detach', 'HEAD']);
    await expect(
      probeWorkspaceGitInfo(dir, { branch: 'main', oid: initial }),
    ).resolves.toEqual({ branch: '', status: null });
  });

  it('非 Git 目录与目录被删除返回 null', async () => {
    const plain = await mkdtemp(join(tmpdir(), 'agentgo-git-branch-plain-'));
    dirs.push(plain);
    await expect(
      probeWorkspaceGitInfo(plain, { branch: 'main', oid: '' }),
    ).resolves.toBeNull();

    const { dir, initial } = await repo();
    await rm(dir, { recursive: true, force: true });
    await expect(
      probeWorkspaceGitInfo(dir, { branch: 'main', oid: initial }),
    ).resolves.toBeNull();
  });

  it('unborn HEAD 仍能解析分支名', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-git-branch-unborn-'));
    dirs.push(dir);
    await git(dir, ['init', '-b', 'main']);
    await expect(
      probeWorkspaceGitInfo(dir, { branch: 'main', oid: '' }),
    ).resolves.toEqual({ branch: 'main', status: null });
  });
});
