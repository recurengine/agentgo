import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createFileShare } from './file-share.js';

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-test-share-'));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const projectPath = join(home, 'project');
  const other = join(home, 'other');
  const target = { sessionId: 'session', projectPath, relativePath: 'docs/my report.pdf' };
  const file = join(projectPath, target.relativePath);
  for (const root of [projectPath, other]) {
    await mkdir(join(root, 'docs'), { recursive: true });
    await writeFile(join(root, target.relativePath), 'report');
  }
  const platform = {
    workspace: vi.fn(async (id: string) => (id === target.sessionId ? projectPath : other)),
    openMenu: vi.fn(),
    startDrag: vi.fn(),
  };
  return { target, file, other, platform };
}

describe('[desktop-chat/files-share-external] 分享工作区文件', () => {
  it('向系统分享菜单传入原文件的绝对路径', async () => {
    const { target, file, platform } = await fixture();
    const share = createFileShare(platform);
    expect(await share(target, 'share')).toBe('opened');
    expect(platform.openMenu).toHaveBeenCalledExactlyOnceWith(file);
    expect(await share(target, 'drag')).toBe('failed');
    expect(platform.startDrag).not.toHaveBeenCalled();
  });

  it('拒绝会话错配、绝对路径、目录、受保护文件、缺失文件和越界链接', async () => {
    const { target, file, platform, other } = await fixture();
    const share = createFileShare(platform);
    const { projectPath } = target;
    for (const dir of ['.git', 'docs/.agentgo']) {
      await mkdir(join(projectPath, dir));
      await writeFile(join(projectPath, dir, 'config'), 'private');
    }
    await symlink(other, join(projectPath, 'alias'), 'junction');
    expect(await share({ ...target, sessionId: 'other' }, 'share')).toBe('failed');
    for (const relativePath of [
      file,
      'docs',
      '.git/config',
      'docs/.agentgo/config',
      'missing',
      '../other/docs/my report.pdf',
      'alias/docs/my report.pdf',
    ]) {
      expect(await share({ ...target, relativePath }, 'share'), relativePath).toBe('failed');
    }
    expect(platform.openMenu).not.toHaveBeenCalled();
    expect(platform.startDrag).not.toHaveBeenCalled();
  });
});

describe('[desktop-chat/files-share-drag] 拖出原件', () => {
  it('分享菜单不可用时仅允许拖出同一会话、同一工作区内已准备的文件', async () => {
    const { target, file, other, platform } = await fixture();
    platform.openMenu.mockImplementation(() => {
      throw new Error('unavailable');
    });
    const share = createFileShare(platform);
    await writeFile(join(target.projectPath, 'another.pdf'), 'another');
    expect(await share(target, 'drag')).toBe('failed');
    expect(await share(target, 'share')).toBe('drag');
    expect(await share({ ...target, sessionId: 'other' }, 'drag')).toBe('failed');
    expect(await share({ ...target, projectPath: other }, 'drag')).toBe('failed');
    expect(await share({ ...target, relativePath: 'another.pdf' }, 'drag')).toBe('failed');
    expect(await share({ ...target }, 'drag')).toBe('opened');
    expect(platform.startDrag).toHaveBeenCalledExactlyOnceWith(file);
  });

  it('原文件在卡片打开后被替换时，须重新选择文件才可拖出', async () => {
    const { target, file, platform } = await fixture();
    const { workspace, startDrag } = platform;
    const share = createFileShare({ workspace, startDrag });
    expect(await share(target, 'share')).toBe('drag');
    await rename(file, file + '.bak');
    await writeFile(file, 'replacement');
    expect(await share(target, 'drag')).toBe('failed');
    expect(startDrag).not.toHaveBeenCalled();
    expect(await share(target, 'share')).toBe('drag');
    expect(await share(target, 'drag')).toBe('opened');
    expect(startDrag).toHaveBeenCalledExactlyOnceWith(file);
  });

  it('拖动前复核磁盘目标，拒绝被替换成工作区外链接的原件', async () => {
    const { target, platform, other } = await fixture();
    const { workspace, startDrag } = platform;
    const share = createFileShare({ workspace, startDrag });
    expect(await share(target, 'share')).toBe('drag');
    const docs = join(target.projectPath, 'docs');
    await rename(docs, join(target.projectPath, 'original'));
    await symlink(join(other, 'docs'), docs, 'junction');
    expect(await share(target, 'drag')).toBe('failed');
    expect(startDrag).not.toHaveBeenCalled();
  });
});
