import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { repoRoot } from '../../harness/index.js';

const run = promisify(execFile);
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('[release-distribution/verify] 桌面安装包清单验证', () => {
  it('生成未签名清单并校验哈希，篡改后失败', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentgo-release-'));
    dirs.push(dir);
    await writeFile(join(dir, 'agentgo-0.1.0-mac-arm64.dmg'), 'dmg-bytes');
    await writeFile(join(dir, 'agentgo-0.1.0-win-x64.exe'), 'exe-bytes');
    const manifest = await run(process.execPath, [join(repoRoot, 'scripts', 'write-release-manifest.mjs'), dir], {
      env: { ...process.env, AGENTGO_DESKTOP_VERSION: '0.1.0' },
    });
    const parsed = JSON.parse(manifest.stdout.trim().split('\n').at(-1) ?? '{}') as {
      signed: boolean;
      artifacts: Array<{ file: string; signed: boolean }>;
    };
    expect(parsed.signed).toBe(false);
    expect(parsed.artifacts.map((artifact) => artifact.file).sort()).toEqual([
      'agentgo-0.1.0-mac-arm64.dmg',
      'agentgo-0.1.0-win-x64.exe',
    ]);
    expect(parsed.artifacts.every((artifact) => !artifact.signed)).toBe(true);
    await run(process.execPath, [join(repoRoot, 'scripts', 'verify-release.mjs'), dir]);
    await writeFile(join(dir, 'agentgo-0.1.0-mac-arm64.dmg'), 'tampered');
    let failed = false;
    try {
      await run(process.execPath, [join(repoRoot, 'scripts', 'verify-release.mjs'), dir]);
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    const config = await readFile(join(repoRoot, 'apps', 'desktop', 'electron-builder.yml'), 'utf8');
    expect(config).toContain('dmg');
    expect(config).toContain('nsis');
    expect(config).toContain('AppImage');
    expect(config).toContain('deb');
  });
});

describe('[release-distribution/installers] macOS 打包目标', () => {
  it('只生成 dmg，不生成 zip', async () => {
    const config = await readFile(join(repoRoot, 'apps', 'desktop', 'electron-builder.yml'), 'utf8');
    const macSection = config.split(/^mac:/m)[1]?.split(/^win:/m)[0] ?? '';
    expect(macSection).toMatch(/^\s*- dmg\s*$/m);
    expect(macSection).not.toMatch(/^\s*- zip\s*$/m);
  });
});

describe('[release-distribution/android-abi-arm64] Android 发布 ABI', () => {
  it('expo-build-properties 只配置 arm64-v8a', async () => {
    const appConfig = JSON.parse(
      await readFile(join(repoRoot, 'apps', 'mobile', 'app.json'), 'utf8'),
    ) as {
      expo: { plugins: unknown[] };
    };
    const plugin = appConfig.expo.plugins.find(
      (entry) => Array.isArray(entry) && entry[0] === 'expo-build-properties',
    ) as [string, { android?: { buildArchs?: string[] } }] | undefined;
    expect(plugin?.[1]?.android?.buildArchs).toEqual(['arm64-v8a']);
  });
});
