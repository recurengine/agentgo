import { createHash } from 'node:crypto';
import { readdir, readFile, mkdir, chmod, access } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cliDir = join(root, 'apps', 'cli');
const seedDir = join(root, 'apps', 'daemon', 'dist', 'seed');
const outfile = resolve(process.env.AGENTGO_CLI_OUTFILE ?? join(cliDir, 'dist', 'cli.js'));

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

try {
  await access(join(seedDir, 'main.js'));
} catch {
  throw new Error(
    `daemon seed missing at ${seedDir}; run \`pnpm --filter @agentgo/daemon build\` first`,
  );
}

const packageJson = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8'));
const version = process.env.AGENTGO_CLI_VERSION ?? packageJson.version ?? '0.0.0';

const entries = [];
for (const file of await walk(seedDir)) {
  entries.push({
    relativePath: relative(seedDir, file).split('\\').join('/'),
    content: await readFile(file),
  });
}
entries.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));

// Keep in sync with scripts/build-daemon.mjs and apps/cli/src/daemon/seed.ts.
const hash = createHash('sha256');
for (const entry of entries) {
  if (entry.relativePath === 'package.json') continue;
  hash.update(entry.relativePath);
  hash.update('\0');
  hash.update(entry.content);
  hash.update('\0');
}
const buildId = hash.digest('hex');

const seedManifest = entries.find((entry) => entry.relativePath === 'package.json');
const parsedManifest = seedManifest === undefined
  ? { name: 'agentgo-daemon-seed', private: true, type: 'module' }
  : JSON.parse(seedManifest.content.toString('utf8'));
const normalizedManifest = Buffer.from(
  `${JSON.stringify({ ...parsedManifest, version, buildId }, null, 2)}\n`,
);

const files = {};
for (const entry of entries) {
  const content = entry.relativePath === 'package.json' ? normalizedManifest : entry.content;
  files[entry.relativePath] = content.toString('base64');
}
const seedJson = JSON.stringify(files);

await mkdir(dirname(outfile), { recursive: true });
await build({
  entryPoints: [join(cliDir, 'src', 'main.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  banner: { js: '#!/usr/bin/env node' },
  sourcemap: false,
  logLevel: 'info',
  define: {
    __AGENTGO_SEED_FILES__: JSON.stringify(seedJson),
    __AGENTGO_CLI_VERSION__: JSON.stringify(version),
  },
});
await chmod(outfile, 0o755);
const digest = createHash('sha256').update(await readFile(outfile)).digest('hex');
console.log(
  `cli built at ${outfile} version=${version} buildId=${buildId} sha256=${digest}`,
);
