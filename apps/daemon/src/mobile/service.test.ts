import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stageBinaryWorkspaceChange } from './service.js';

const LIMIT = 1024 * 1024;
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-stage-binary-'));
  dirs.push(dir);
  return dir;
}

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

describe('[mobile-workspace/changes-binary-preview] 二进制变更中转', () => {
  it('上传当前工作区文件并返回文件标识', async () => {
    const dir = await workspace();
    const data = Buffer.from([0, 1, 2, 3, 0, 255]);
    await writeFile(join(dir, 'image.bin'), data);
    const uploadFile = vi.fn(async () => ({ uploaded: true }));

    const result = await stageBinaryWorkspaceChange(dir, 'image.bin', LIMIT, uploadFile);

    expect(result).toEqual({
      sha256: sha256(data),
      size: data.byteLength,
      binary: true,
      uploaded: true,
      error: '',
    });
    expect(uploadFile).toHaveBeenCalledWith(
      await realpath(join(dir, 'image.bin')),
      sha256(data),
      data.byteLength,
    );
  });

  it('透传上传进度回调', async () => {
    const dir = await workspace();
    const data = Buffer.from([1, 2, 3, 4]);
    await writeFile(join(dir, 'image.bin'), data);
    const uploadFile = vi.fn(async () => ({ uploaded: true }));
    const onProgress = vi.fn();

    const result = await stageBinaryWorkspaceChange(
      dir,
      'image.bin',
      LIMIT,
      uploadFile,
      onProgress,
    );

    expect(result.uploaded).toBe(true);
    expect(uploadFile).toHaveBeenCalledWith(
      await realpath(join(dir, 'image.bin')),
      sha256(data),
      data.byteLength,
      onProgress,
    );
  });

  it('已删除文件返回可诊断错误且不上传', async () => {
    const dir = await workspace();
    const uploadFile = vi.fn(async () => undefined);

    const result = await stageBinaryWorkspaceChange(dir, 'gone.bin', LIMIT, uploadFile);

    expect(result.error).not.toBe('');
    expect(result.sha256).toBe('');
    expect(result.uploaded).toBe(false);
    expect(uploadFile).not.toHaveBeenCalled();
  });
});
