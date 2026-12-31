import { chmod, copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildFatCli, runFatCli, sha256File } from '../../harness/index.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[packaging/doctor-fix] doctor 诊断与修复', () => {
  it('失效 desktop marker 诊断，--fix 转 standalone 后可更新', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-doctor-'));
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
    const env = { AGENTGO_HOME: home };
    const installed = await runFatCli(target, [
      'install',
      '--owner',
      'desktop',
      '--desktop-version',
      '0.1.0',
      '--desktop-app',
      join(dir, 'missing-app'),
      '--cli-path',
      target,
    ], env);
    expect(installed.code).toBe(0);

    const diagnosis = await runFatCli(target, ['doctor', '--cli-path', target], env);
    expect(diagnosis.code).not.toBe(0);
    const report = JSON.parse(diagnosis.stdout.trim());
    expect(report.owner).toBe('desktop');
    expect(report.desktopMarkerValid).toBe(false);
    expect(report.problems.length).toBeGreaterThan(0);

    const fixed = await runFatCli(target, ['doctor', '--fix', '--cli-path', target], env);
    expect(fixed.code).toBe(0);
    const fixedReport = JSON.parse(fixed.stdout.trim());
    expect(fixedReport.fixed).toBe(true);
    const marker = JSON.parse(await readFile(join(home, 'install.json'), 'utf8'));
    expect(marker.owner).toBe('standalone');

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
    expect(await sha256File(target)).toBe(await sha256File(newer));
  }, 120_000);
});
