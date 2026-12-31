import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertSafeProjectLocation,
  inspectDeletableProjectDirectory,
  ownedWorktreeRoot,
  safeRemoveWithin,
} from './path-safety.js';

const paths: string[] = [];

afterEach(async () => {
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function tempDir(prefix = 'agentgo-path-'): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  paths.push(path);
  return path;
}

function location(storedPath: string, overrides: Partial<Parameters<typeof assertSafeProjectLocation>[0]> = {}) {
  return {
    storedPath,
    home: '/home/user/.agentgo',
    worktreesRoot: '/home/user/.agentgo/worktrees',
    userHome: '/home/user',
    otherProjectPaths: [],
    ...overrides,
  };
}

describe('[projects-workspaces/delete-project-unsafe-path] 项目路径安全', () => {
  it('允许普通项目路径，拒绝根、用户 home 与其祖先', async () => {
    await expect(
      assertSafeProjectLocation(location('/srv/projects/demo')),
    ).resolves.toBeUndefined();
    await expect(assertSafeProjectLocation(location('/'))).rejects.toThrow(/filesystem root/);
    await expect(assertSafeProjectLocation(location('/home/user'))).rejects.toThrow(/user home/);
    await expect(assertSafeProjectLocation(location('/home'))).rejects.toThrow(/user home/);
  });

  it('拒绝与 AgentGo home、worktrees root 重叠的路径', async () => {
    for (const path of [
      '/home/user/.agentgo',
      '/home/user/.agentgo/projects/demo',
      '/home/user',
      '/home/user/.agentgo/worktrees',
      '/home/user/.agentgo/worktrees/project-1',
    ]) {
      await expect(assertSafeProjectLocation(location(path))).rejects.toThrow();
    }
  });

  it('拒绝与另一个已登记项目存在祖先/后代关系', async () => {
    await expect(
      assertSafeProjectLocation(
        location('/srv/projects/parent', {
          otherProjectPaths: ['/srv/projects/parent/child'],
        }),
      ),
    ).rejects.toThrow(/nested/);
    await expect(
      assertSafeProjectLocation(
        location('/srv/projects/parent/child', {
          otherProjectPaths: ['/srv/projects/parent'],
        }),
      ),
    ).rejects.toThrow(/nested/);
  });

  it('worktree root 只接受合法的项目 ID', () => {
    expect(ownedWorktreeRoot('/home/user/.agentgo/worktrees', 'project-1')).toBe(
      '/home/user/.agentgo/worktrees/project-1',
    );
    expect(() => ownedWorktreeRoot('/home/user/.agentgo/worktrees', '../escape')).toThrow();
    expect(() => ownedWorktreeRoot('/home/user/.agentgo/worktrees', 'a/b')).toThrow();
  });

  it('识别缺失、普通目录、文件与 symlink', async () => {
    const dir = await tempDir();
    const real = await (await import('node:fs/promises')).realpath(dir);
    await expect(inspectDeletableProjectDirectory(real)).resolves.toEqual({
      state: 'present',
      path: real,
    });

    const missing = join(real, 'missing');
    await expect(inspectDeletableProjectDirectory(missing)).resolves.toEqual({
      state: 'missing',
    });

    const file = join(real, 'file.txt');
    await writeFile(file, 'x');
    await expect(inspectDeletableProjectDirectory(file)).rejects.toThrow(/non-directory/);

    const link = join(real, 'link');
    await symlink(real, link);
    await expect(inspectDeletableProjectDirectory(link)).rejects.toThrow(/symlinked/);
  });

  it('safeRemoveWithin 只删除根内目标', async () => {
    const root = await tempDir();
    const target = join(root, 'session-1');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(target, { recursive: true });
    await expect(safeRemoveWithin(root, target)).resolves.toBe(true);
    await expect(safeRemoveWithin(root, target)).resolves.toBe(false);
    await expect(safeRemoveWithin(root, '/tmp')).rejects.toThrow(/outside/);
  });
});
