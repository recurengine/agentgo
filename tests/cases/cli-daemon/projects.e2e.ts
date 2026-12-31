import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { startDaemon, waitFor, type DaemonProcess } from '../../harness/index.js';

const execFileAsync = promisify(execFile);
const daemons: DaemonProcess[] = [];
const paths: string[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function gitRepo(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'agentgo-cli-project-'));
  paths.push(path);
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: path });
  await execFileAsync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: path });
  await execFileAsync('git', ['config', 'user.name', 'E2E'], { cwd: path });
  await writeFile(join(path, 'README.md'), '# cli project\n');
  await execFileAsync('git', ['add', '.'], { cwd: path });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: path });
  return path;
}

describe('[projects-workspaces/create-worktree] CLI → Daemon 项目会话', () => {
  it('登记项目、创建 worktree 与项目绑定会话并按项目过滤', async () => {
    const repo = await gitRepo();
    const daemon = await startDaemon({ scenario: 'happy' });
    daemons.push(daemon);
    onTestFailed(async () => {
      await daemon.capture();
    });
    const added = await daemon.client.addProject({ path: repo });
    const projectId = added.project?.id;
    expect(projectId).toBeDefined();
    if (projectId === undefined) return;
    expect(added.project?.currentBranch).toBe('main');
    const branches = await daemon.client.listBranches({ projectId });
    expect(branches.branches.find((branch) => branch.name === 'main')?.current).toBe(true);

    const created = await daemon.client.createProjectSession({
      projectId,
      baseBranch: 'main',
      newBranch: 'feature/session',
      worktreeName: 'e2e-tree',
      agentId: 'fake-agent',
    });
    const sessionId = created.session?.id;
    expect(sessionId).toBeDefined();
    expect(created.session?.projectId).toBe(projectId);
    const projectPath = created.session?.projectPath ?? '';
    expect(projectPath).toContain('e2e-tree');
    await writeFile(join(projectPath, 'result.txt'), 'done');
    expect(await readFile(join(projectPath, 'result.txt'), 'utf8')).toBe('done');

    const listed = await daemon.client.listProjectSessions({ projectId });
    expect(listed.sessions.map((session) => session.id)).toEqual([sessionId]);
    const project = await daemon.client.getProject({ projectId });
    expect(project.project?.sessionCount).toBe(1);
    await waitFor(async () => {
      const sessions = await daemon.client.listSessions({});
      return sessions.sessions.length >= 1 ? true : null;
    });
  });
});
