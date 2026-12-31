import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileVault } from './file-vault.js';

const dirs: string[] = [];

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'agentgo-vault-'));
  dirs.push(home);
  return home;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[custom-providers/endpoint-key] FileVault', () => {
  it('密钥非明文落盘，可重开读取与删除', async () => {
    const home = await tempHome();
    const vault = new FileVault(home);
    const keyRef = await vault.put('sk-super-secret');
    expect(keyRef.length).toBeGreaterThan(0);
    expect(await vault.get(keyRef)).toBe('sk-super-secret');

    const store = await readFile(join(home, 'vault.json'), 'utf8');
    expect(store).not.toContain('sk-super-secret');
    expect((await stat(join(home, 'vault.key'))).mode & 0o777).toBe(0o600);
    expect((await stat(join(home, 'vault.json'))).mode & 0o777).toBe(0o600);

    const reopened = new FileVault(home);
    expect(await reopened.get(keyRef)).toBe('sk-super-secret');
    await reopened.update(keyRef, 'sk-updated-secret');
    expect(await reopened.get(keyRef)).toBe('sk-updated-secret');
    const reopenedAgain = new FileVault(home);
    expect(await reopenedAgain.get(keyRef)).toBe('sk-updated-secret');
    await reopened.delete(keyRef);
    expect(await reopened.get(keyRef)).toBeNull();
  });

  it('缺少 key 文件时读取返回 null，不静默明文降级', async () => {
    const home = await tempHome();
    const vault = new FileVault(home);
    expect(await vault.get('missing')).toBeNull();
  });
});
