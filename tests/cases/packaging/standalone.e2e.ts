import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { buildFatCli, repoRoot } from '../../harness/index.js';

const run = promisify(execFile);
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function dir(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(path);
  return path;
}

describe('[packaging/standalone-node] 嵌入 Node 的 standalone 分发', () => {
  it('PATH 无系统 Node 时使用随包 Node 启动 Daemon', async () => {
    const root = await dir('agentgo-standalone-');
    const cli = join(root, 'cli.js');
    const built = await buildFatCli({ outfile: cli, version: '0.1.0' });
    expect(built.code).toBe(0);
    const output = join(root, 'release');
    const packaged = await run(process.execPath, [join(repoRoot, 'scripts', 'package-standalone.mjs')], {
      env: { ...process.env, AGENTGO_STANDALONE_OUT: output, AGENTGO_STANDALONE_CLI: cli, AGENTGO_CLI_VERSION: '0.1.0' },
      timeout: 120_000,
    });
    const manifest = JSON.parse(packaged.stdout.trim().split('\n').at(-1) ?? '{}') as { directory?: string; tar?: string };
    expect(manifest.directory).toBeDefined();
    expect(manifest.tar).toBeDefined();
    const packageDir = manifest.directory ?? join(output, 'agentgo');
    const shim = join(packageDir, 'agentgo');
    const standalone = JSON.parse(await readFile(join(packageDir, 'standalone.json'), 'utf8')) as { files: string[] };
    expect(standalone.files).toContain('node');
    const home = join(root, 'home');
    const env = { ...process.env, PATH: '/nonexistent', AGENTGO_HOME: home, AGENTGO_FAKE_AGENT: join(repoRoot, 'tests', 'fixtures', 'fake-agent-cli', 'index.mjs') };
    const ensured = await run(shim, ['daemon', 'ensure'], { env, timeout: 30_000 });
    expect(ensured.stdout).toContain('running');
    await run(shim, ['daemon', 'status'], { env, timeout: 15_000 });
    await run(shim, ['daemon', 'stop'], { env, timeout: 15_000 });
    const current = await readFile(join(home, 'daemon', 'current'), 'utf8');
    expect(current.trim()).toBe('0.1.0');
  }, 180_000);
});
