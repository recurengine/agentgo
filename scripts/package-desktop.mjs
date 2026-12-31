import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = resolve(process.env.AGENTGO_CLI_SOURCE ?? join(root, 'apps', 'cli', 'dist', 'cli.js'));
const resources = resolve(
  process.env.AGENTGO_DESKTOP_RESOURCES ?? join(root, 'apps', 'desktop', 'resources'),
);
const target = join(resources, 'cli.js');

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

await mkdir(resources, { recursive: true });
await copyFile(source, target);
const sourceHash = await sha256(source);
const targetHash = await sha256(target);
if (sourceHash !== targetHash) {
  throw new Error(`desktop CLI hash mismatch: ${sourceHash} != ${targetHash}`);
}
console.log(JSON.stringify({ source, target, sha256: sourceHash }));
