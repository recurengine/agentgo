import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readEndpoint, removeEndpoint, validateEndpoint, writeEndpoint } from './index.js';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-endpoint-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const endpoint = {
  version: '0.1.0',
  pid: 1234,
  port: 5555,
  token: 'a'.repeat(64),
  startedAt: '2026-01-01T00:00:00.000Z',
};

describe('[daemon/endpoint-discovery] endpoint 校验与读写', () => {
  it('合法 endpoint 通过校验', () => {
    expect(validateEndpoint(endpoint)).toBe(true);
  });

  it('缺少 token 或端口越界时拒绝', () => {
    expect(validateEndpoint({ ...endpoint, token: 'short' })).toBe(false);
    expect(validateEndpoint({ ...endpoint, port: 70000 })).toBe(false);
    expect(validateEndpoint({ ...endpoint, pid: 0 })).toBe(false);
  });

  it('写入后可按 0600 读取，删除后返回 null', async () => {
    const dir = await tempDir();
    const file = join(dir, 'endpoint.json');
    await writeEndpoint(file, endpoint);
    expect(await readEndpoint(file)).toEqual(endpoint);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await removeEndpoint(file);
    expect(await readEndpoint(file)).toBeNull();
  });

  it('损坏的 JSON 视为无效', async () => {
    const dir = await tempDir();
    const file = join(dir, 'endpoint.json');
    await writeFile(file, '{not-json');
    expect(await readEndpoint(file)).toBeNull();
  });
});
