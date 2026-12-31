import { chmod, copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildFatCli, runFatCli, sha256File } from '../../harness/index.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(): Promise<{
  dir: string;
  home: string;
  target: string;
  baseline: string;
  newer: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-update-'));
  dirs.push(dir);
  const home = join(dir, 'home');
  const target = join(dir, 'agentgo');
  const baseline = join(dir, 'agentgo-0.1.0.js');
  const newer = join(dir, 'agentgo-0.2.0.js');
  for (const [path, version] of [
    [baseline, '0.1.0'],
    [newer, '0.2.0'],
  ] as const) {
    const built = await buildFatCli({ outfile: path, version });
    if (built.code !== 0) throw new Error(built.stderr);
  }
  await copyFile(baseline, target);
  await chmod(target, 0o755);
  return { dir, home, target, baseline, newer };
}

describe('[packaging/update-owner] 升级归属与永不降级', () => {
  it('desktop owner 拒绝自更新，standalone 更新且不降级', async () => {
    const { dir, home, target, baseline, newer } = await setup();
    const env = { AGENTGO_HOME: home };
    const installed = await runFatCli(target, [
      'install',
      '--owner',
      'desktop',
      '--desktop-version',
      '0.1.0',
      '--desktop-app',
      dir,
      '--cli-path',
      target,
    ], env);
    expect(installed.code).toBe(0);
    const marker = JSON.parse(await readFile(join(home, 'install.json'), 'utf8'));
    expect(marker.owner).toBe('desktop');

    const independent = await runFatCli(target, [
      'install',
      '--owner',
      'standalone',
      '--cli-path',
      target,
    ], env);
    expect(independent.code).not.toBe(0);
    expect(independent.stderr).toContain('desktop_managed');
    expect(JSON.parse(await readFile(join(home, 'install.json'), 'utf8')).owner).toBe('desktop');

    const targetHash = await sha256File(target);
    const refused = await runFatCli(target, [
      'update',
      '--artifact',
      newer,
      '--version',
      '0.2.0',
      '--target',
      target,
    ], env);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain('desktop_managed');
    expect(await sha256File(target)).toBe(targetHash);

    const standalone = await runFatCli(target, [
      'install',
      '--owner',
      'standalone',
      '--cli-path',
      target,
      '--standalone',
    ], env);
    expect(standalone.code).toBe(0);

    const updated = await runFatCli(target, [
      'update',
      '--artifact',
      newer,
      '--version',
      '0.2.0',
      '--target',
      target,
    ], env);
    expect(updated.code).toBe(0);
    expect(JSON.parse(updated.stdout.trim())).toMatchObject({ status: 'updated', to: '0.2.0' });
    expect(await sha256File(target)).toBe(await sha256File(newer));
    const updatedMarker = JSON.parse(await readFile(join(home, 'install.json'), 'utf8'));
    expect(updatedMarker.owner).toBe('standalone');
    expect(updatedMarker.cli.version).toBe('0.2.0');

    const updatedHash = await sha256File(target);
    const downgrade = await runFatCli(target, [
      'update',
      '--artifact',
      baseline,
      '--version',
      '0.1.0',
      '--target',
      target,
    ], env);
    expect(downgrade.code).toBe(0);
    expect(JSON.parse(downgrade.stdout.trim())).toMatchObject({ status: 'up-to-date' });
    expect(await sha256File(target)).toBe(updatedHash);
  }, 120_000);
});
