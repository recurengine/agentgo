import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { daemonCurrentLink, daemonVersionDir } from '@agentgo/config/paths';
import { installSeed, loadSeedFiles, seedIdentityFromFiles } from './seed.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function seed(version: string, content = `// seed ${version}\n`): Promise<string> {
  const dir = await tempDir('agentgo-seed-');
  await writeFile(join(dir, 'main.js'), content);
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'seed', version }));
  return dir;
}

describe('[packaging/seed-build-identity] seed 构建标识', () => {
  it('相同内容得到相同 buildId，内容变化改变 buildId，版本不参与 buildId', async () => {
    const first = await loadSeedFiles(await seed('1.0.0', '// same\n'));
    const second = await loadSeedFiles(await seed('9.9.9', '// same\n'));
    const changed = await loadSeedFiles(await seed('1.0.0', '// changed\n'));
    const firstIdentity = seedIdentityFromFiles(first);
    const secondIdentity = seedIdentityFromFiles(second);
    const changedIdentity = seedIdentityFromFiles(changed);
    expect(firstIdentity.buildId).toMatch(/^[0-9a-f]{64}$/);
    expect(secondIdentity.buildId).toBe(firstIdentity.buildId);
    expect(changedIdentity.buildId).not.toBe(firstIdentity.buildId);
    expect(firstIdentity.version).toBe('1.0.0');
    expect(secondIdentity.version).toBe('9.9.9');
  });

  it('安装后 manifest 写入版本与 buildId', async () => {
    const home = await tempDir('agentgo-seed-home-');
    const seedDir = await seed('1.2.3', '// content\n');
    const expected = seedIdentityFromFiles(await loadSeedFiles(seedDir));
    const installed = await installSeed(seedDir, home);
    expect(installed).toMatchObject({ version: '1.2.3', buildId: expected.buildId });
    const manifest = JSON.parse(
      await readFile(join(installed.directory, 'package.json'), 'utf8'),
    ) as { version: string; buildId: string };
    expect(manifest.version).toBe('1.2.3');
    expect(manifest.buildId).toBe(expected.buildId);
  });
});

describe('[packaging/daemon-same-version-refresh] 同版本不同构建刷新', () => {
  it('同版本不同 buildId 替换已安装目录，相同 buildId 跳过写入', async () => {
    const home = await tempDir('agentgo-seed-home-');
    const oldSeed = await seed('1.0.0', '// old build\n');
    const first = await installSeed(oldSeed, home);
    expect(await readFile(join(first.directory, 'main.js'), 'utf8')).toBe('// old build\n');
    const firstInode = (await stat(first.directory)).ino;

    const newSeed = await seed('1.0.0', '// new build\n');
    const refreshed = await installSeed(newSeed, home);
    expect(refreshed.version).toBe('1.0.0');
    expect(await readFile(join(refreshed.directory, 'main.js'), 'utf8')).toBe('// new build\n');
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('1.0.0');
    expect((await stat(refreshed.directory)).ino).not.toBe(firstInode);

    const refreshedInode = (await stat(refreshed.directory)).ino;
    const again = await installSeed(newSeed, home);
    expect(again.buildId).toBe(refreshed.buildId);
    expect((await stat(again.directory)).ino).toBe(refreshedInode);
    expect(await readFile(join(again.directory, 'main.js'), 'utf8')).toBe('// new build\n');
  });
});

describe('[packaging/daemon-never-downgrade] Daemon seed 永不降级', () => {
  it('低版本 seed 不覆盖 current 与运行目录', async () => {
    const home = await tempDir('agentgo-seed-home-');
    const high = await installSeed(await seed('2.0.0'), home);
    expect(high.version).toBe('2.0.0');
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('2.0.0');

    const low = await installSeed(await seed('1.0.0'), home);
    expect(low.version).toBe('2.0.0');
    expect(low.entry).toContain(join(daemonVersionDir(home, '2.0.0'), 'main.js'));
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('2.0.0');
    await expect(readFile(join(daemonVersionDir(home, '1.0.0'), 'main.js'), 'utf8')).rejects.toThrow();
  });

  it('新版本安装后 current 指向新版本', async () => {
    const home = await tempDir('agentgo-seed-upgrade-');
    await installSeed(await seed('1.0.0'), home);
    const upgraded = await installSeed(await seed('1.5.0'), home);
    expect(upgraded.version).toBe('1.5.0');
    expect((await readFile(daemonCurrentLink(home), 'utf8')).trim()).toBe('1.5.0');
  });

  it('buildId 算法与构建脚本一致', async () => {
    const files = await loadSeedFiles(await seed('1.0.0', '// deterministic\n'));
    const hash = createHash('sha256');
    hash.update('main.js');
    hash.update('\0');
    hash.update(Buffer.from('// deterministic\n'));
    hash.update('\0');
    expect(seedIdentityFromFiles(files).buildId).toBe(hash.digest('hex'));
  });
});
