import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readInstallInfo,
  toStandalone,
  validateDesktopMarker,
  writeInstallInfo,
} from './index.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function markerFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-install-'));
  dirs.push(dir);
  return join(dir, 'install.json');
}

describe('install marker', () => {
  it('原子写入与读取 owner', async () => {
    const file = await markerFile();
    await writeInstallInfo(file, {
      owner: 'desktop',
      desktop: { version: '1.2.3', appPath: '/Applications/agentgo.app' },
      cli: { path: '/usr/local/bin/agentgo', version: '1.2.3' },
    });
    expect(await readInstallInfo(file)).toMatchObject({ owner: 'desktop' });
    expect(await readFile(file, 'utf8')).toContain('"owner": "desktop"');
    await writeFile(file, '{broken');
    expect(await readInstallInfo(file)).toBeNull();
  });

  it('校验 desktop marker 并转换为 standalone', async () => {
    const valid = await validateDesktopMarker(
      {
        owner: 'desktop',
        desktop: { version: '1.0.0', appPath: '/app' },
        cli: { path: '/cli', version: '1.0.0' },
      },
      async () => true,
    );
    expect(valid.valid).toBe(true);
    const invalid = await validateDesktopMarker(
      {
        owner: 'desktop',
        desktop: { version: '1.0.0', appPath: '/missing' },
      },
      async () => false,
    );
    expect(invalid.valid).toBe(false);
    expect(invalid.reason).toContain('/missing');
    const converted = toStandalone(
      { owner: 'desktop', desktop: { version: '1.0.0', appPath: '/missing' } },
      { path: '/cli', version: '2.0.0' },
    );
    expect(converted).toEqual({ owner: 'standalone', cli: { path: '/cli', version: '2.0.0' } });
  });
});
