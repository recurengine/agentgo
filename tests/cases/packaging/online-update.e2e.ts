import { generateKeyPairSync, sign } from 'node:crypto';
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildFatCli, runFatCli, sha256File } from '../../harness/index.js';

const dirs: string[] = [];
let shared: string;
let baseline: string;
let newer: string;
let newerHash: string;
let server: Server;
let baseUrl: string;
let publicKeyPem = '';
let signedManifest = '';
let badSignatureManifest = '';
const requests: string[] = [];

async function dir(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(path);
  return path;
}

beforeAll(async () => {
  shared = await dir('agentgo-online-assets-');
  baseline = join(shared, 'agentgo-0.1.0.js');
  newer = join(shared, 'agentgo-0.2.0.js');
  for (const [path, version] of [
    [baseline, '0.1.0'],
    [newer, '0.2.0'],
  ] as const) {
    const built = await buildFatCli({ outfile: path, version });
    if (built.code !== 0) throw new Error(built.stderr);
  }
  newerHash = await sha256File(newer);
  const baselineHash = await sha256File(baseline);
  const keys = generateKeyPairSync('ed25519');
  publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const signedText = `0.2.0\n./agentgo-0.2.0.js\n${newerHash}\n`;
  signedManifest = JSON.stringify({
    version: '0.2.0',
    artifactUrl: './agentgo-0.2.0.js',
    sha256: newerHash,
    signature: sign(null, Buffer.from(signedText), keys.privateKey).toString('base64'),
  });
  badSignatureManifest = JSON.stringify({
    version: '0.2.0',
    artifactUrl: './agentgo-0.2.0.js',
    sha256: newerHash,
    signature: Buffer.alloc(64).toString('base64'),
  });
  server = createServer((request, response) => {
    const path = request.url ?? '/';
    requests.push(path);
    if (path === '/manifest.json') {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({ version: '0.2.0', artifactUrl: './agentgo-0.2.0.js', sha256: newerHash }),
      );
      return;
    }
    if (path === '/signed.json') {
      response.setHeader('content-type', 'application/json');
      response.end(signedManifest);
      return;
    }
    if (path === '/bad-signature.json') {
      response.setHeader('content-type', 'application/json');
      response.end(badSignatureManifest);
      return;
    }
    if (path === '/bad-sha.json') {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({ version: '0.2.0', artifactUrl: './agentgo-0.2.0.js', sha256: '0'.repeat(64) }),
      );
      return;
    }
    if (path === '/old.json') {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({ version: '0.1.0', artifactUrl: './agentgo-0.1.0.js', sha256: baselineHash }),
      );
      return;
    }
    if (path === '/agentgo-0.2.0.js') {
      void readFile(newer).then((data) => response.end(data));
      return;
    }
    if (path === '/agentgo-0.1.0.js') {
      void readFile(baseline).then((data) => response.end(data));
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server bind failed');
  baseUrl = `http://127.0.0.1:${address.port}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.all(dirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

afterEach(async () => {
  requests.length = 0;
});

async function targetCopy(): Promise<{ dir: string; home: string; target: string }> {
  const root = await dir('agentgo-online-target-');
  const home = join(root, 'home');
  const target = join(root, 'agentgo');
  await copyFile(baseline, target);
  await chmod(target, 0o755);
  return { dir: root, home, target };
}

describe('[online-updates/manifest] 在线更新源', () => {
  it('HTTPS/loopback HTTP manifest 相对 artifact 成功更新并同步 marker', async () => {
    const { home, target } = await targetCopy();
    const env = { AGENTGO_HOME: home };
    await runFatCli(target, ['install', '--owner', 'standalone', '--cli-path', target], env);
    const updated = await runFatCli(target, [
      'update',
      '--manifest',
      `${baseUrl}/manifest.json`,
      '--target',
      target,
    ], env);
    expect(updated.code).toBe(0);
    expect(JSON.parse(updated.stdout.trim())).toMatchObject({ status: 'updated', to: '0.2.0' });
    expect(await sha256File(target)).toBe(newerHash);
    const marker = JSON.parse(await readFile(join(home, 'install.json'), 'utf8'));
    expect(marker.cli.version).toBe('0.2.0');
    expect(requests).toContain('/manifest.json');
    expect(requests).toContain('/agentgo-0.2.0.js');
  }, 120_000);

  it('SHA-256 不匹配时拒绝且不修改 CLI', async () => {
    const { home, target } = await targetCopy();
    const before = await sha256File(target);
    const result = await runFatCli(target, [
      'update',
      '--manifest',
      `${baseUrl}/bad-sha.json`,
      '--target',
      target,
    ], { AGENTGO_HOME: home });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/sha256/i);
    expect(await sha256File(target)).toBe(before);
  }, 120_000);

  it('目标版本不高于当前时不下载 artifact', async () => {
    const { home, target } = await targetCopy();
    const result = await runFatCli(target, [
      'update',
      '--manifest',
      `${baseUrl}/old.json`,
      '--target',
      target,
    ], { AGENTGO_HOME: home });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ status: 'up-to-date' });
    expect(requests).toContain('/old.json');
    expect(requests).not.toContain('/agentgo-0.1.0.js');
  }, 120_000);

  it('desktop owner 在访问更新源前拒绝', async () => {
    const { dir, home, target } = await targetCopy();
    await runFatCli(target, [
      'install',
      '--owner',
      'desktop',
      '--desktop-version',
      '0.1.0',
      '--desktop-app',
      dir,
      '--cli-path',
      target,
    ], { AGENTGO_HOME: home });
    const result = await runFatCli(target, [
      'update',
      '--manifest',
      `${baseUrl}/manifest.json`,
      '--target',
      target,
    ], { AGENTGO_HOME: home });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('desktop_managed');
    expect(requests).toHaveLength(0);
  }, 120_000);

  it('file manifest 作为离线更新源', async () => {
    const { home, target } = await targetCopy();
    const manifestDir = await dir('agentgo-online-file-');
    await copyFile(newer, join(manifestDir, 'agentgo-0.2.0.js'));
    await writeFile(
      join(manifestDir, 'manifest.json'),
      JSON.stringify({ version: '0.2.0', artifactUrl: './agentgo-0.2.0.js', sha256: newerHash }),
    );
    const result = await runFatCli(target, [
      'update',
      '--manifest',
      pathToFileURL(join(manifestDir, 'manifest.json')).toString(),
      '--target',
      target,
    ], { AGENTGO_HOME: home });
    expect(result.code).toBe(0);
    expect(await sha256File(target)).toBe(newerHash);
  }, 120_000);
});


describe('[packaging/update-signature] 在线更新签名', () => {
  it('配置公钥后验证签名，坏签名拒绝且不修改 CLI', async () => {
    const { home, target } = await targetCopy();
    const before = await sha256File(target);
    const updated = await runFatCli(target, [
      'update',
      '--manifest',
      `${baseUrl}/signed.json`,
      '--target',
      target,
    ], { AGENTGO_HOME: home, AGENTGO_UPDATE_PUBLIC_KEY: publicKeyPem });
    expect(updated.code).toBe(0);
    expect(JSON.parse(updated.stdout.trim())).toMatchObject({
      status: 'updated',
      signatureVerified: true,
    });
    expect(await sha256File(target)).toBe(newerHash);

    const second = await targetCopy();
    const secondBefore = await sha256File(second.target);
    const bad = await runFatCli(second.target, [
      'update',
      '--manifest',
      `${baseUrl}/bad-signature.json`,
      '--target',
      second.target,
    ], { AGENTGO_HOME: second.home, AGENTGO_UPDATE_PUBLIC_KEY: publicKeyPem });
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toMatch(/signature/i);
    expect(await sha256File(second.target)).toBe(secondBefore);
    expect(before).not.toBe(newerHash);
  }, 120_000);
});
