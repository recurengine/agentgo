import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  downloadArtifact,
  loadManifest,
  validateSourceUrl,
  verifyArtifact,
  verifyManifestSignature,
} from './source.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentgo-update-source-'));
  dirs.push(dir);
  return dir;
}

describe('[online-updates/manifest-invalid] 更新来源校验', () => {
  it('允许 HTTPS、loopback HTTP 与 file，拒绝不安全来源', () => {
    expect(validateSourceUrl('https://updates.example.com/manifest.json').protocol).toBe('https:');
    expect(validateSourceUrl('http://127.0.0.1:8080/manifest.json').hostname).toBe('127.0.0.1');
    expect(validateSourceUrl('http://localhost:8080/manifest.json').hostname).toBe('localhost');
    expect(validateSourceUrl('file:///tmp/manifest.json').protocol).toBe('file:');
    expect(() => validateSourceUrl('http://updates.example.com/manifest.json')).toThrow(/HTTPS/);
    expect(() => validateSourceUrl('ftp://example.com/manifest.json')).toThrow(/HTTPS/);
    expect(() => validateSourceUrl('https://user:pass@example.com/manifest.json')).toThrow(
      /credentials/,
    );
  });

  it('file manifest 正确解析相对 artifact 并校验 SHA', async () => {
    const dir = await tempDir();
    const artifact = new Uint8Array([1, 2, 3, 4]);
    await writeFile(join(dir, 'artifact.js'), artifact);
    const sha256 = createHash('sha256').update(artifact).digest('hex');
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({ version: '1.2.3', artifactUrl: './artifact.js', sha256 }),
    );
    const loaded = await loadManifest(pathToFileURL(join(dir, 'manifest.json')).toString());
    expect(loaded.manifest.version).toBe('1.2.3');
    const downloaded = await downloadArtifact(loaded.artifactUrl);
    expect([...downloaded]).toEqual([...artifact]);
    verifyArtifact(downloaded, sha256);
    expect(() => verifyArtifact(downloaded, '0'.repeat(64))).toThrow(/mismatch/);
  });

  it('拒绝字段缺失、非法版本/哈希与超大 artifact', async () => {
    const dir = await tempDir();
    for (const manifest of [
      {},
      { version: 'bad', artifactUrl: './a', sha256: 'a'.repeat(64) },
      { version: '1.0.0', artifactUrl: './a', sha256: 'short' },
      { version: '1.0.0', sha256: 'a'.repeat(64) },
    ]) {
      await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
      await expect(
        loadManifest(pathToFileURL(join(dir, 'manifest.json')).toString()),
      ).rejects.toThrow();
    }
    expect(() => verifyArtifact(new Uint8Array(16), 'a'.repeat(64), 8)).toThrow(/exceeds/);
  });
});

describe('[packaging/update-signature] 更新 manifest 签名', () => {
  it('验证 Ed25519 签名并拒绝篡改/缺失', async () => {
    const { generateKeyPairSync, sign } = await import('node:crypto');
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const dir = await tempDir();
    const artifact = new Uint8Array([9, 8, 7]);
    await writeFile(join(dir, 'artifact.js'), artifact);
    const sha256 = createHash('sha256').update(artifact).digest('hex');
    const signedText = `1.2.3\n./artifact.js\n${sha256}\n`;
    const signature = sign(null, Buffer.from(signedText), privateKey).toString('base64');
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({ version: '1.2.3', artifactUrl: './artifact.js', sha256, signature }),
    );
    const loaded = await loadManifest(pathToFileURL(join(dir, 'manifest.json')).toString());
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(() => verifyManifestSignature(loaded, publicPem)).not.toThrow();
    expect(() =>
      verifyManifestSignature(loaded, publicKey.export({ type: 'spki', format: 'der' }).toString('base64')),
    ).not.toThrow();
    const tampered = { ...loaded, signedText: loaded.signedText.replace('1.2.3', '9.9.9') };
    expect(() => verifyManifestSignature(tampered, publicPem)).toThrow(/verification failed/);
    const manifestWithoutSignature = { ...loaded.manifest };
    delete manifestWithoutSignature.signature;
    const missing = { ...loaded, manifest: manifestWithoutSignature };
    expect(() => verifyManifestSignature(missing, publicPem)).toThrow(/missing/);
  });
});
