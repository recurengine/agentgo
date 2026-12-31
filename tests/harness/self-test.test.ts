import { tmpdir } from 'node:os';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { captureArtifacts } from './artifacts.js';
import { createTempHome } from './temp-home.js';
import { waitFor } from './wait.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe('tests/harness 自测', () => {
  it('临时 home 位于 tmpdir 且可清理', async () => {
    const temp = await createTempHome();
    cleanups.push(temp.cleanup);
    expect(temp.home.startsWith(resolve(tmpdir()))).toBe(true);
    await writeFile(join(temp.home, 'value.txt'), 'ok');
    expect(await readFile(join(temp.home, 'value.txt'), 'utf8')).toBe('ok');
  });

  it('waitFor 等待条件成立', async () => {
    let ready = false;
    const timer = setTimeout(() => {
      ready = true;
    }, 20);
    timer.unref?.();
    await waitFor(() => ready, { timeout: 1_000, interval: 5 });
    expect(ready).toBe(true);
  });

  it('失败 artifacts 不包含 endpoint token', async () => {
    const temp = await createTempHome();
    cleanups.push(temp.cleanup);
    await writeFile(
      join(temp.home, 'endpoint.json'),
      JSON.stringify({ version: '0.1.0', pid: 1, port: 1, token: 'super-secret-token', startedAt: 'x' }),
    );
    const destination = await captureArtifacts('harness-self-test', temp.home);
    try {
      const redacted = await readFile(join(destination, 'endpoint.redacted.json'), 'utf8');
      expect(redacted).not.toContain('super-secret-token');
      expect(redacted).toContain('"port"');
    } finally {
      await rm(destination, { recursive: true, force: true });
    }
  });
});
