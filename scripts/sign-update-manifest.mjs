#!/usr/bin/env node
import { createPrivateKey, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [manifestPath] = process.argv.slice(2);
if (manifestPath === undefined) {
  console.error('usage: sign-update-manifest.mjs <manifest.json>');
  process.exit(1);
}
const encodedKey = process.env.AGENTGO_UPDATE_PRIVATE_KEY;
if (encodedKey === undefined || encodedKey.trim().length === 0) {
  console.error('AGENTGO_UPDATE_PRIVATE_KEY is required (PEM or base64 raw Ed25519 key)');
  process.exit(1);
}
let privateKey;
try {
  if (encodedKey.includes('BEGIN PRIVATE KEY')) {
    privateKey = createPrivateKey(encodedKey);
  } else {
    const raw = Buffer.from(encodedKey, 'base64');
    const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
    privateKey = createPrivateKey({ key: Buffer.concat([prefix, raw]), format: 'der', type: 'pkcs8' });
  }
} catch (error) {
  console.error(`invalid private key: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
if (typeof manifest.version !== 'string' || typeof manifest.artifactUrl !== 'string' || typeof manifest.sha256 !== 'string') {
  console.error('manifest requires version, artifactUrl and sha256');
  process.exit(1);
}
const signedText = `${manifest.version}\n${manifest.artifactUrl}\n${manifest.sha256.toLowerCase()}\n`;
manifest.signature = sign(null, Buffer.from(signedText), privateKey).toString('base64');
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`signed ${manifestPath}`);
