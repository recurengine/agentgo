import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  inspectChangeDiff,
  readChangeDiffContent,
  readWorkspaceFile,
  resolveWorkspaceFileForTransfer,
} from './inspect.js';

const run = promisify(execFile);
const LIMIT = 128 * 1024 * 1024;
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-transfer-'));
  dirs.push(dir);
  return dir;
}

async function repo(): Promise<string> {
  const dir = await workspace();
  await run('git', ['init', '-b', 'main'], { cwd: dir });
  await run('git', ['config', 'user.email', 'e2e@example.com'], { cwd: dir });
  await run('git', ['config', 'user.name', 'E2E'], { cwd: dir });
  await writeFile(join(dir, 'tracked.txt'), 'base\n');
  await run('git', ['add', '.'], { cwd: dir });
  await run('git', ['commit', '-m', 'init'], { cwd: dir });
  return dir;
}

function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

describe('[mobile-workspace/relay-transfer-metadata] 文件转存元数据', () => {
  it('大文本返回 sha256/transfer 与内联截断预览', async () => {
    const dir = await workspace();
    const content = `${'x'.repeat(300 * 1024)}\n`;
    await writeFile(join(dir, 'large.txt'), content);
    const view = await readWorkspaceFile(dir, 'large.txt', LIMIT);
    expect(view.error).toBe('');
    expect(view.size).toBe(Buffer.byteLength(content));
    expect(view.truncated).toBe(true);
    expect(view.transfer).toBe(true);
    expect(view.transferMaxBytes).toBe(LIMIT);
    expect(view.sha256).toBe(sha256(content));
    expect(Buffer.byteLength(view.content)).toBe(256 * 1024);

    const resolved = await resolveWorkspaceFileForTransfer(dir, 'large.txt', LIMIT);
    expect(resolved.error).toBe('');
    expect(resolved.size).toBe(Buffer.byteLength(content));
    expect(resolved.sha256).toBe(sha256(content));
    expect(resolved.binary).toBe(false);

    const withoutTransfer = await readWorkspaceFile(dir, 'large.txt');
    expect(withoutTransfer.transfer).toBe(false);
    expect(withoutTransfer.transferMaxBytes).toBeUndefined();
    expect(withoutTransfer.sha256).toBe('');

    const overLimit = await readWorkspaceFile(dir, 'large.txt', 1);
    expect(overLimit.transfer).toBe(false);
    expect(overLimit.transferMaxBytes).toBe(1);
    expect(overLimit.sha256).toBe('');
  });

  it('二进制文件返回完整 sha256 与 transfer', async () => {
    const dir = await workspace();
    const data = Buffer.from([0, 1, 2, 3, 0, 255]);
    await writeFile(join(dir, 'image.bin'), data);
    const view = await readWorkspaceFile(dir, 'image.bin', LIMIT);
    expect(view.binary).toBe(true);
    expect(view.transfer).toBe(true);
    expect(view.sha256).toBe(sha256(data));
    expect(view.content).toBe('');
  });

  it('超过传输上限时返回明确错误', async () => {
    const dir = await workspace();
    await writeFile(join(dir, 'image.bin'), Buffer.from([0, 1, 2, 3]));
    const result = await resolveWorkspaceFileForTransfer(dir, 'image.bin', 1);
    expect(result.error).toMatch(/exceeds transfer limit/);
    expect(result.filePath).toBe('');
  });

  it('中转解析拒绝工作区外路径', async () => {
    const dir = await workspace();
    const result = await resolveWorkspaceFileForTransfer(dir, '../escape.txt', LIMIT);
    expect(result.error).not.toBe('');
    expect(result.filePath).toBe('');
  });
});

describe('[mobile-workspace/changes-binary-preview] 二进制变更中转', () => {
  it('二进制变更返回可中转标记', async () => {
    const dir = await repo();
    const base = Buffer.from([0, 1, 2, 3, 0, 255]);
    await writeFile(join(dir, 'image.bin'), base);
    await run('git', ['add', 'image.bin'], { cwd: dir });
    await run('git', ['commit', '-m', 'add binary'], { cwd: dir });
    await writeFile(join(dir, 'image.bin'), Buffer.from([0, 1, 2, 4, 0, 255]));

    const view = await inspectChangeDiff(dir, 'image.bin', LIMIT);
    expect(view.binary).toBe(true);
    expect(view.transfer).toBe(true);
    expect(view.sha256).toBe('');

    const withoutTransfer = await inspectChangeDiff(dir, 'image.bin');
    expect(withoutTransfer.binary).toBe(true);
    expect(withoutTransfer.transfer).toBe(false);
    expect(withoutTransfer.transferMaxBytes).toBeUndefined();
  });
});

describe('[mobile-workspace/changes-diff-large-transfer] 大 diff 转存', () => {  it('已跟踪大 diff 返回完整内容与 sha256', async () => {
    const dir = await repo();
    const content = Array.from({ length: 40_000 }, (_, index) => `line-${index}`).join('\n');
    await writeFile(join(dir, 'tracked.txt'), `${content}\n`);
    const full = await readChangeDiffContent(dir, 'tracked.txt');
    expect(full.error).toBe('');
    expect(full.truncated).toBe(false);
    expect(full.data.byteLength).toBeGreaterThan(256 * 1024);

    const view = await inspectChangeDiff(dir, 'tracked.txt', LIMIT);
    expect(view.binary).toBe(false);
    expect(view.truncated).toBe(true);
    expect(view.transfer).toBe(true);
    expect(view.transferMaxBytes).toBe(LIMIT);
    expect(view.sha256).toBe(sha256(full.data));
    expect(view.size).toBe(full.data.byteLength);
    expect(Buffer.byteLength(view.diff)).toBeLessThanOrEqual(256 * 1024);

    const withoutTransfer = await inspectChangeDiff(dir, 'tracked.txt');
    expect(withoutTransfer.transfer).toBe(false);
    expect(withoutTransfer.sha256).toBe('');

    const overLimit = await inspectChangeDiff(dir, 'tracked.txt', 1);
    expect(overLimit.transfer).toBe(false);
    expect(overLimit.transferMaxBytes).toBe(1);
    expect(overLimit.sha256).toBe('');
  });

  it('未跟踪大文件生成完整新增 diff', async () => {
    const dir = await repo();
    const content = Array.from({ length: 30_000 }, (_, index) => `new-${index}`).join('\n');
    await writeFile(join(dir, 'new.txt'), `${content}\n`);
    const full = await readChangeDiffContent(dir, 'new.txt');
    expect(full.error).toBe('');
    expect(full.truncated).toBe(false);
    expect(full.data.byteLength).toBeGreaterThan(256 * 1024);
    const view = await inspectChangeDiff(dir, 'new.txt', LIMIT);
    expect(view.transfer).toBe(true);
    expect(view.sha256).toBe(sha256(full.data));
  });
});
