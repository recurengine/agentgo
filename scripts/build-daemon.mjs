import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const daemonDir = join(root, 'apps', 'daemon');
const dist = join(daemonDir, 'dist');
const seed = join(dist, 'seed');

const rootPackage = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const version =
  process.env.AGENTGO_BUILD_VERSION ??
  process.env.AGENTGO_DAEMON_VERSION ??
  rootPackage.version ??
  '1.0.0';

await mkdir(seed, { recursive: true });
await build({
  entryPoints: [join(daemonDir, 'src', 'main.ts')],
  outfile: join(seed, 'main.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: false,
  external: [],
  logLevel: 'info',
  define: {
    __AGENTGO_DAEMON_VERSION__: JSON.stringify(version),
    __AGENTGO_SCHEMA_DIR__: JSON.stringify('./schema/'),
  },
});
await rm(join(seed, 'schema'), { recursive: true, force: true });
await cp(join(daemonDir, 'schema'), join(seed, 'schema'), { recursive: true });
// 清理旧版本构建留下的迁移目录。
await rm(join(seed, 'migrations'), { recursive: true, force: true });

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

// Must match apps/cli/src/daemon/seed.ts sha256SeedContent: sorted path +
// NUL + content + NUL, excluding package.json (the manifest carries the hash).
const seedEntries = [];
for (const file of await walk(seed)) {
  const relativePath = relative(seed, file).split(sep).join('/');
  if (relativePath === 'package.json') continue;
  seedEntries.push({ relativePath, content: await readFile(file) });
}
seedEntries.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
const hash = createHash('sha256');
for (const entry of seedEntries) {
  hash.update(entry.relativePath);
  hash.update('\0');
  hash.update(entry.content);
  hash.update('\0');
}
const buildId = hash.digest('hex');

await writeFile(
  join(seed, 'package.json'),
  `${JSON.stringify(
    {
      name: 'agentgo-daemon-seed',
      version,
      buildId,
      private: true,
      type: 'module',
    },
    null,
    2,
  )}\n`,
);
console.log(`daemon seed built at ${seed} version=${version} buildId=${buildId}`);
