#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const directory = resolve(process.argv[2] ?? 'release/desktop');
let manifest;
try {
  manifest = JSON.parse(await readFile(join(directory, 'release-manifest.json'), 'utf8'));
} catch {
  console.error(`release manifest missing at ${directory}`);
  process.exit(1);
}
let failed = false;
for (const artifact of manifest.artifacts ?? []) {
  const path = join(directory, artifact.file);
  try {
    const info = await stat(path);
    const hash = createHash('sha256').update(await readFile(path)).digest('hex');
    if (info.size !== artifact.size || hash !== artifact.sha256) {
      console.error(`mismatch: ${artifact.file}`);
      failed = true;
    } else {
      console.log(`${artifact.file} ${artifact.signed ? 'signed' : 'unsigned'}`);
    }
  } catch {
    console.error(`missing: ${artifact.file}`);
    failed = true;
  }
}
if (failed) process.exit(1);
console.log(`verified ${manifest.artifacts?.length ?? 0} artifact(s) version=${manifest.version}`);
