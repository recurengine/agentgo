import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFatCli,
  packageDesktopCli,
  repoRoot,
  runFatCli,
  sha256File,
} from '../../harness/index.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `agentgo-${prefix}-`));
  dirs.push(dir);
  return dir;
}

describe('[packaging/fat-cli] fat CLI 单文件与哈希一致', () => {
  it('重复构建同哈希，内嵌 seed 可启动 Daemon，桌面复制同哈希', async () => {
    const dir = await tempDir('fat-cli');
    const first = join(dir, 'agentgo-a.js');
    const second = join(dir, 'agentgo-b.js');
    const buildA = await buildFatCli({ outfile: first, version: '0.1.0' });
    const buildB = await buildFatCli({ outfile: second, version: '0.1.0' });
    expect(buildA.code).toBe(0);
    expect(buildB.code).toBe(0);
    expect(await sha256File(first)).toBe(await sha256File(second));

    const home = await tempDir('fat-cli-home');
    const env = {
      AGENTGO_HOME: home,
      AGENTGO_FAKE_AGENT: join(repoRoot, 'tests', 'fixtures', 'fake-agent-cli', 'index.mjs'),
    };
    const ensured = await runFatCli(first, ['daemon', 'ensure'], env);
    expect(ensured.code).toBe(0);
    const ensuredJson = JSON.parse(ensured.stdout.trim()) as { status: string };
    expect(ensuredJson.status).toBe('running');
    const status = await runFatCli(first, ['daemon', 'status'], env);
    expect(status.code).toBe(0);
    const stopped = await runFatCli(first, ['daemon', 'stop'], env);
    expect(stopped.code).toBe(0);
    const current = await readFile(join(home, 'daemon', 'current'), 'utf8');
    expect(current.trim()).toBe('0.1.0');
    expect((await readFile(join(home, 'daemon', 'versions', '0.1.0', 'main.js'), 'utf8')).length)
      .toBeGreaterThan(0);

    const realHome = await tempDir('fat-cli-real-home');
    const real = await runFatCli(first, ['daemon', 'ensure'], { AGENTGO_HOME: realHome });
    expect(real.code).toBe(0);
    await runFatCli(first, ['daemon', 'stop'], { AGENTGO_HOME: realHome });

    const resources = await tempDir('desktop-resources');
    const packaged = await packageDesktopCli({ source: first, resources });
    expect(packaged.sha256).toBe(await sha256File(first));
    expect(await sha256File(packaged.target)).toBe(await sha256File(first));
  }, 120_000);
});
