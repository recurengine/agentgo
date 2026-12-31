import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { diffContent } from '@agentgo/core/transcript';
import { AttachmentStore } from '../attachments/index.js';
import {
  buildChangesMetadata,
  inspectChangeDiff,
  inspectChanges,
  inspectDirectory,
  inspectFiles,
  probeChanges,
  readWorkspaceFile,
  readWorkspaceImage,
} from './inspect.js';

const run = promisify(execFile);
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function stats(text: string): { additions: number; removals: number } {
  const { additions, removals } = diffContent(text);
  return { additions, removals };
}

async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-'));
  dirs.push(dir);
  await run('git', ['init', '-b', 'main'], { cwd: dir });
  await run('git', ['config', 'user.email', 'e2e@example.com'], { cwd: dir });
  await run('git', ['config', 'user.name', 'E2E'], { cwd: dir });
  await writeFile(join(dir, 'tracked.txt'), 'one\n');
  await run('git', ['add', '.'], { cwd: dir });
  await run('git', ['commit', '-m', 'init'], { cwd: dir });
  return dir;
}

describe('[desktop-chat/changes-real] 会话变更/文件', () => {
  it('返回真实 diff、未跟踪文件与文件清单', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\n');
    await writeFile(join(dir, 'new.txt'), 'new content\n');
    const changes = await inspectChanges(dir);
    expect(changes.error).toBe('');
    expect(changes.changes.map((change) => change.path).sort()).toEqual(['new.txt', 'tracked.txt']);
    const tracked = changes.changes.find((change) => change.path === 'tracked.txt');
    expect(tracked?.diff).toContain('+two');
    const untracked = changes.changes.find((change) => change.path === 'new.txt');
    expect(untracked?.status).toBe('untracked');
    expect(untracked?.diff).toContain('diff --git a/new.txt b/new.txt');
    expect(untracked?.diff).toContain('@@ -0,0 +1 @@');
    expect(untracked?.diff).toContain('+new content');
    expect(stats(untracked?.diff ?? '')).toEqual({ additions: 1, removals: 0 });
    const files = await inspectFiles(dir);
    expect(files.files.map((file) => file.path)).toEqual(['new.txt', 'tracked.txt']);
  });

  it('非 Git workspace 返回明确错误', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-plain-'));
    dirs.push(dir);
    const result = await inspectChanges(dir);
    expect(result.changes).toEqual([]);
    expect(result.error).toMatch(/not a git repository/);
  });
});

describe('[desktop-chat/changes-line-counts] 变更行数来自真实 diff', () => {
  it('未跟踪文件按内容行计新增，空文件与无尾换行正确', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'multi.txt'), 'a\nb\nc\n');
    await writeFile(join(dir, 'empty.txt'), '');
    await writeFile(join(dir, 'noeol.txt'), 'abc');
    const changes = await inspectChanges(dir);

    const multi = changes.changes.find((change) => change.path === 'multi.txt');
    expect(stats(multi?.diff ?? '')).toEqual({ additions: 3, removals: 0 });

    const empty = changes.changes.find((change) => change.path === 'empty.txt');
    expect(empty?.diff).not.toContain('@@');
    expect(stats(empty?.diff ?? '')).toEqual({ additions: 0, removals: 0 });

    const noeol = changes.changes.find((change) => change.path === 'noeol.txt');
    expect(noeol?.diff).toContain('\\ No newline at end of file');
    expect(stats(noeol?.diff ?? '')).toEqual({ additions: 1, removals: 0 });
  });

  it('已修改文件只统计 hunk 内容行', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\n');
    const changes = await inspectChanges(dir);
    const tracked = changes.changes.find((change) => change.path === 'tracked.txt');
    expect(stats(tracked?.diff ?? '')).toEqual({ additions: 1, removals: 0 });
  });
});

describe('[desktop-chat/changes-deleted-file] 删除文件显示删除 diff', () => {
  it('已跟踪文件删除后返回删除 diff', async () => {
    const dir = await repo();
    await rm(join(dir, 'tracked.txt'));
    const changes = await inspectChanges(dir);
    const deleted = changes.changes.find((change) => change.path === 'tracked.txt');
    expect(deleted?.diff).toContain('-one');
    expect(stats(deleted?.diff ?? '')).toEqual({ additions: 0, removals: 1 });
  });
});

describe('[desktop-chat/changes-status-records] 状态记录逐文件', () => {
  it('未跟踪目录展开为具体文件', async () => {
    const dir = await repo();
    await mkdir(join(dir, 'newdir'), { recursive: true });
    await writeFile(join(dir, 'newdir/a.txt'), 'a\n');
    await writeFile(join(dir, 'newdir/b.txt'), 'b\n');
    const changes = await inspectChanges(dir);
    expect(changes.changes.map((change) => change.path).sort()).toEqual([
      'newdir/a.txt',
      'newdir/b.txt',
    ]);
  });

  it('重命名只产生目标路径一条记录', async () => {
    const dir = await repo();
    await run('git', ['mv', 'tracked.txt', 'renamed.txt'], { cwd: dir });
    const changes = await inspectChanges(dir);
    expect(changes.changes.map((change) => change.path)).toEqual(['renamed.txt']);
  });

  it('未出生 HEAD 的暂存文件返回真实 diff', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-unborn-'));
    dirs.push(dir);
    await run('git', ['init', '-b', 'main'], { cwd: dir });
    await writeFile(join(dir, 'first.txt'), 'hello\n');
    await run('git', ['add', 'first.txt'], { cwd: dir });
    const changes = await inspectChanges(dir);
    const first = changes.changes.find((change) => change.path === 'first.txt');
    expect(first?.status).toBe('A');
    expect(first?.diff).toContain('+hello');
    expect(stats(first?.diff ?? '')).toEqual({ additions: 1, removals: 0 });
  });

  it('未跟踪二进制文件不返回 diff', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
    const changes = await inspectChanges(dir);
    const blob = changes.changes.find((change) => change.path === 'blob.bin');
    expect(blob?.binary).toBe(true);
    expect(blob?.diff).toBe('');
  });
});

describe('[desktop-chat/attachments-hidden-from-files] 附件目录排除', () => {
  it('不在文件/变更标签中显示且 git status 干净', async () => {
    const dir = await repo();
    const home = await mkdtemp(join(tmpdir(), 'agentgo-inspect-home-'));
    dirs.push(home);
    const store = new AttachmentStore(home);
    await store.init();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
      'base64',
    );
    const { uploadId } = await store.begin({
      sessionId: 'session-1',
      clientTurnId: 'turn-1',
      clientAttachmentId: 'attachment-1',
      name: 'screenshot.png',
      mimeType: 'image/png',
      size: png.byteLength,
      sha256: createHash('sha256').update(png).digest('hex'),
    });
    await store.append(uploadId, 0, png);
    const attachment = await store.commit(uploadId);
    const materialized = await store.materialize({
      sessionId: 'session-1',
      clientTurnId: 'turn-1',
      attachmentId: attachment.id,
      workspacePath: dir,
    });
    expect(materialized.relativePath).toMatch(
      /^\.agentgo\/uploads\/session-1\/turn-1\//,
    );

    const changes = await inspectChanges(dir);
    expect(changes.error).toBe('');
    expect(changes.changes).toEqual([]);

    const files = await inspectFiles(dir);
    expect(files.error).toBe('');
    expect(files.files.map((file) => file.path)).toEqual(['tracked.txt']);

    const { stdout } = await run('git', ['status', '--porcelain'], { cwd: dir });
    expect(stdout).toBe('');
  });
});

describe('[mobile-workspace/changes-line-counts] 元数据行数', () => {
  it('与桌面 diff 行数一致（修改/删除/重命名/暂存/未跟踪/二进制）', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'rename-me.txt'), 'rename\n');
    await writeFile(join(dir, 'delete-me.txt'), 'delete\n');
    await run('git', ['add', '.'], { cwd: dir });
    await run('git', ['commit', '-m', 'more'], { cwd: dir });

    await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\n');
    await rm(join(dir, 'delete-me.txt'));
    await run('git', ['mv', 'rename-me.txt', 'renamed.txt'], { cwd: dir });
    await writeFile(join(dir, 'staged.txt'), 'staged\n');
    await run('git', ['add', 'staged.txt'], { cwd: dir });
    await writeFile(join(dir, 'new.txt'), 'new\n');
    await writeFile(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3]));

    const desktop = await inspectChanges(dir);
    const metadata = await buildChangesMetadata(dir);
    expect(metadata.error).toBe('');
    expect(metadata.revision).toMatch(/^mw1:/);
    expect(metadata.changes.map((change) => change.path).sort()).toEqual(
      desktop.changes.map((change) => change.path).sort(),
    );
    for (const change of metadata.changes) {
      const view = desktop.changes.find((candidate) => candidate.path === change.path);
      expect(view).toBeDefined();
      const counts = view?.binary ? { additions: 0, removals: 0 } : diffContent(view?.diff ?? '');
      expect({ additions: change.additions, deletions: change.deletions }).toEqual({
        additions: counts.additions,
        deletions: counts.removals,
      });
      expect(change.binary).toBe(view?.binary ?? false);
    }
  });

  it('未跟踪大文件行数按截断内容计算并标记 truncated', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'large.txt'), Buffer.alloc(300 * 1024, 'a'));
    const metadata = await buildChangesMetadata(dir);
    const large = metadata.changes.find((change) => change.path === 'large.txt');
    expect(large?.truncated).toBe(true);
    expect(large?.additions).toBe(1);
    expect(large?.deletions).toBe(0);
  });
});

describe('[mobile-workspace/relay-workspace-revision] probe revision', () => {
  it('同尺寸编辑、touch、commit 与未跟踪增删都会改变 revision', async () => {
    const dir = await repo();
    const initial = await probeChanges(dir);
    expect(initial.revision).toMatch(/^mw1:/);
    expect(initial.count).toBe(0);

    await writeFile(join(dir, 'tracked.txt'), 'ONE\n');
    const edited = await probeChanges(dir);
    expect(edited.revision).not.toBe(initial.revision);

    const next = new Date(Date.now() + 5_000);
    await utimes(join(dir, 'tracked.txt'), next, next);
    const touched = await probeChanges(dir);
    expect(touched.revision).not.toBe(edited.revision);

    await run('git', ['add', '.'], { cwd: dir });
    await run('git', ['commit', '-m', 'update'], { cwd: dir });
    const committed = await probeChanges(dir);
    expect(committed.revision).not.toBe(touched.revision);
    expect(committed.count).toBe(0);

    await writeFile(join(dir, 'untracked.txt'), 'u\n');
    const added = await probeChanges(dir);
    expect(added.count).toBe(1);
    expect(added.revision).not.toBe(committed.revision);

    await rm(join(dir, 'untracked.txt'));
    const removed = await probeChanges(dir);
    expect(removed.count).toBe(0);
    expect(removed.revision).not.toBe(added.revision);
  });
});

describe('[mobile-workspace/relay-file-content-scope] 文件全文读取', () => {
  it('读取文本，拒绝穿越/内部路径/逃逸符号链接，标记二进制与截断', async () => {
    const dir = await repo();
    await writeFile(join(dir, 'text.txt'), 'hello\n');
    const text = await readWorkspaceFile(dir, 'text.txt');
    expect(text.error).toBe('');
    expect(text.content).toBe('hello\n');
    expect(text.size).toBe(6);
    expect(text.binary).toBe(false);

    await mkdir(join(dir, 'docs'));
    await expect(readWorkspaceFile(dir, 'docs')).resolves.toMatchObject({
      error: 'path is a directory',
    });

    await expect(readWorkspaceFile(dir, '../escape.txt')).resolves.toMatchObject({
      error: 'invalid path',
    });
    await expect(readWorkspaceFile(dir, '.agentgo/secret')).resolves.toMatchObject({
      error: 'invalid path',
    });
    await expect(readWorkspaceFile(dir, '/etc/hosts')).resolves.toMatchObject({
      error: 'invalid path',
    });

    const outside = await mkdtemp(join(tmpdir(), 'agentgo-outside-'));
    dirs.push(outside);
    await writeFile(join(outside, 'secret.txt'), 'secret\n');
    await symlink(join(outside, 'secret.txt'), join(dir, 'link.txt'));
    await expect(readWorkspaceFile(dir, 'link.txt')).resolves.toMatchObject({
      error: 'path escapes the workspace',
    });
    const escapedChanges = await inspectChanges(dir);
    expect(escapedChanges.changes.find((item) => item.path === 'link.txt')?.diff).toBe('');
    const escapedMetadata = await buildChangesMetadata(dir);
    expect(escapedMetadata.changes.find((item) => item.path === 'link.txt')?.additions).toBe(0);
    await expect(inspectChangeDiff(dir, 'link.txt')).resolves.toMatchObject({
      error: 'file is not readable',
    });

    await writeFile(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
    const binary = await readWorkspaceFile(dir, 'blob.bin');
    expect(binary.binary).toBe(true);
    expect(binary.content).toBe('');

    await writeFile(join(dir, 'large.txt'), Buffer.alloc(300 * 1024, 'a'));
    const large = await readWorkspaceFile(dir, 'large.txt');
    expect(large.truncated).toBe(true);
    expect(large.content.length).toBe(256 * 1024);
  });
});

describe('[desktop-chat/files-markdown-image-scope] 工作区图片读取', () => {
  it('只读取受支持图片，拒绝非图片、越界与超限', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-image-'));
    dirs.push(dir);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    await mkdir(join(dir, 'assets'), { recursive: true });
    await writeFile(join(dir, 'assets', 'a.png'), png);
    await writeFile(join(dir, 'assets', 'a.svg'), '<svg />');

    await expect(readWorkspaceImage(dir, 'assets/a.png')).resolves.toMatchObject({
      path: 'assets/a.png',
      mimeType: 'image/png',
      size: png.length,
      error: '',
    });
    const image = await readWorkspaceImage(dir, 'assets/a.png');
    expect(Buffer.from(image.data)).toEqual(png);

    await expect(readWorkspaceImage(dir, 'assets/a.svg')).resolves.toMatchObject({
      error: 'unsupported image type',
    });
    await expect(readWorkspaceImage(dir, 'assets/a.png', png.length - 1)).resolves.toMatchObject({
      error: 'image exceeds size limit',
    });
    await expect(readWorkspaceImage(dir, '../a.png')).resolves.toMatchObject({
      error: 'invalid path',
    });
    await expect(readWorkspaceImage(dir, '.git/a.png')).resolves.toMatchObject({
      error: 'invalid path',
    });

    const outside = await mkdtemp(join(tmpdir(), 'agentgo-inspect-image-outside-'));
    dirs.push(outside);
    await writeFile(join(outside, 'a.png'), png);
    await symlink(join(outside, 'a.png'), join(dir, 'assets', 'link.png'));
    await expect(readWorkspaceImage(dir, 'assets/link.png')).resolves.toMatchObject({
      error: 'path escapes the workspace',
    });
  });
});

describe('[desktop-chat/files-skip-dependency-dirs] 文件列表跳过依赖与缓存目录', () => {
  it('不显示 node_modules、.venv 与缓存目录，项目文件正常显示', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-files-'));
    dirs.push(dir);
    await mkdir(join(dir, 'src'), { recursive: true });
    await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(join(dir, '.venv', 'lib'), { recursive: true });
    await mkdir(join(dir, '__pycache__'), { recursive: true });
    await writeFile(join(dir, 'README.md'), '# hi\n');
    await writeFile(join(dir, 'src', 'app.ts'), 'export {};\n');
    await writeFile(join(dir, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n');
    await writeFile(join(dir, '.venv', 'lib', 'python.py'), 'x = 1\n');
    await writeFile(join(dir, '__pycache__', 'cache.pyc'), '');
    const files = await inspectFiles(dir);
    expect(files.error).toBe('');
    expect(files.files.map((file) => file.path)).toEqual(['README.md', 'src/app.ts']);
    expect(files.truncated).toBe(false);
  });
});

describe('[desktop-chat/files-truncation-shallow-first] 截断优先保留浅层文件', () => {
  it('大目录不会挤占根目录文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-trunc-'));
    dirs.push(dir);
    await mkdir(join(dir, 'deep'), { recursive: true });
    await writeFile(join(dir, 'shallow.txt'), 'top\n');
    for (let index = 0; index < 30; index += 1) {
      await writeFile(join(dir, 'deep', `f${index}.txt`), 'x');
    }
    const files = await inspectFiles(dir, { maxFiles: 20 });
    expect(files.error).toBe('');
    expect(files.truncated).toBe(true);
    expect(files.files).toHaveLength(20);
    expect(files.files.map((file) => file.path)).toContain('shallow.txt');
  });

  it('默认上限允许超过 2000 个文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-large-'));
    dirs.push(dir);
    for (let index = 0; index < 2001; index += 200) {
      await Promise.all(
        Array.from({ length: Math.min(200, 2001 - index) }, (_, offset) =>
          writeFile(join(dir, `f${index + offset}.txt`), 'x'),
        ),
      );
    }
    const files = await inspectFiles(dir);
    expect(files.error).toBe('');
    expect(files.truncated).toBe(false);
    expect(files.files).toHaveLength(2001);
  });
});

describe('[mobile-workspace/relay-files-directory-listing] 目录只返回直接子项', () => {
  it('根目录与子目录只列一层，目录在前，依赖与内部目录被隐藏', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-dir-'));
    dirs.push(dir);
    await mkdir(join(dir, 'src', 'lib'), { recursive: true });
    await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(join(dir, '.agentgo'), { recursive: true });
    await writeFile(join(dir, 'README.md'), 'hi\n');
    await writeFile(join(dir, 'src', 'a.ts'), 'a\n');
    await writeFile(join(dir, 'src', 'lib', 'b.ts'), 'b\n');
    await writeFile(join(dir, 'node_modules', 'pkg', 'index.js'), 'x\n');
    await writeFile(join(dir, '.agentgo', 'secret'), 's\n');

    const root = await inspectDirectory(dir, '');
    expect(root.error).toBe('');
    expect(root.entries.map((entry) => [entry.path, entry.directory])).toEqual([
      ['src', true],
      ['README.md', false],
    ]);
    expect(root.entries.find((entry) => entry.path === 'README.md')?.size).toBe(3);

    const src = await inspectDirectory(dir, 'src');
    expect(src.entries.map((entry) => [entry.path, entry.directory])).toEqual([
      ['src/lib', true],
      ['src/a.ts', false],
    ]);

    const lib = await inspectDirectory(dir, 'src/lib');
    expect(lib.entries.map((entry) => entry.path)).toEqual(['src/lib/b.ts']);
  });
});

describe('[mobile-workspace/relay-files-directory-scope] 目录路径受限', () => {
  it('拒绝绝对路径、目录穿越、内部目录、依赖目录与非目录', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-dir-scope-'));
    dirs.push(dir);
    await writeFile(join(dir, 'a.txt'), 'a\n');
    await mkdir(join(dir, 'node_modules'), { recursive: true });
    expect((await inspectDirectory(dir, '/etc')).error).toMatch(/invalid path/);
    expect((await inspectDirectory(dir, '../outside')).error).toMatch(/invalid path/);
    expect((await inspectDirectory(dir, '.agentgo')).error).toMatch(/invalid path/);
    expect((await inspectDirectory(dir, '.git')).error).toMatch(/invalid path/);
    expect((await inspectDirectory(dir, 'node_modules')).error).toMatch(/invalid path/);
    expect((await inspectDirectory(dir, 'a.txt')).error).toMatch(/not a directory/);

    const outside = await mkdtemp(join(tmpdir(), 'agentgo-inspect-dir-outside-'));
    dirs.push(outside);
    await mkdir(join(outside, 'nested'));
    await symlink(join(outside, 'nested'), join(dir, 'link'));
    expect((await inspectDirectory(dir, 'link')).error).toMatch(
      /path escapes the workspace/,
    );
  });
});

describe('[mobile-workspace/relay-files-directory-revision] 目录级 revision', () => {
  it('目录未变化 revision 稳定，子项变化后 revision 改变', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-dir-rev-'));
    dirs.push(dir);
    await writeFile(join(dir, 'a.txt'), 'a\n');
    const first = await inspectDirectory(dir, '');
    const again = await inspectDirectory(dir, '');
    expect(first.revision).toMatch(/^mw1:dir:/);
    expect(again.revision).toBe(first.revision);
    await writeFile(join(dir, 'a.txt'), 'changed\n');
    const changed = await inspectDirectory(dir, '');
    expect(changed.revision).not.toBe(first.revision);
  });
});

describe('[mobile-workspace/relay-files-directory-pagination] 目录分页可完整翻完', () => {
  it('after 游标连续翻页不重复、不遗漏', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-inspect-dir-page-'));
    dirs.push(dir);
    for (let index = 0; index < 5; index += 1) {
      await writeFile(join(dir, `f${index}.txt`), 'x');
    }
    const first = await inspectDirectory(dir, '', { limit: 2 });
    expect(first.entries.map((entry) => entry.name)).toEqual(['f0.txt', 'f1.txt']);
    expect(first.hasMore).toBe(true);
    expect(first.nextAfter).toBe('f1.txt');
    expect(first.revision).toMatch(/^mw1:dir:/);

    const second = await inspectDirectory(dir, '', { limit: 2, after: first.nextAfter });
    expect(second.entries.map((entry) => entry.name)).toEqual(['f2.txt', 'f3.txt']);
    expect(second.revision).toBe('');
    expect(second.hasMore).toBe(true);

    const third = await inspectDirectory(dir, '', { limit: 2, after: second.nextAfter });
    expect(third.entries.map((entry) => entry.name)).toEqual(['f4.txt']);
    expect(third.hasMore).toBe(false);
    expect(third.nextAfter).toBe('');
  });
});
