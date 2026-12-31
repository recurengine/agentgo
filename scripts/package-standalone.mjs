#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { access, chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = resolve(process.env.AGENTGO_STANDALONE_OUT ?? join(root, 'release', 'standalone'));
const cliSource = resolve(process.env.AGENTGO_STANDALONE_CLI ?? join(root, 'apps', 'cli', 'dist', 'cli.js'));
const version = process.env.AGENTGO_CLI_VERSION ?? '1.0.0';
const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
const arch = process.env.AGENTGO_STANDALONE_ARCH ?? process.arch;
if (process.platform !== 'darwin' && process.platform !== 'linux') {
  throw new Error(
    `standalone 分发仅支持 macOS/Linux（当前 ${process.platform}）；请在目标平台构建`,
  );
}
if (arch !== 'arm64' && arch !== 'x64') {
  throw new Error(`standalone 分发仅支持 arm64/x64（当前 ${arch}）`);
}
const artifactStem = process.env.AGENTGO_ARTIFACT_STEM;
const artifactName =
  process.env.AGENTGO_STANDALONE_ARTIFACT_NAME ??
  (artifactStem !== undefined && artifactStem.length > 0
    ? `${artifactStem}-${platform}-${arch}-standalone.tar.gz`
    : `agentgo-standalone-${platform}-${arch}.tar.gz`);
const packageDir = join(output, 'agentgo');
await mkdir(packageDir, { recursive: true });

async function officialNodeBinary() {
  const configured = process.env.AGENTGO_STANDALONE_NODE;
  if (configured !== undefined && configured.length > 0) return configured;
  const version = process.versions.node;
  const extension = platform === 'darwin' ? 'tar.gz' : 'tar.xz';
  const cacheRoot = process.env.AGENTGO_STANDALONE_CACHE ?? join(homedir(), '.cache', 'agentgo');
  const cachePath = join(cacheRoot, `node-v${version}-${platform}-${arch}`, 'bin', 'node');
  try {
    await access(cachePath);
    return cachePath;
  } catch {
    // download below
  }
  const name = `node-v${version}-${platform}-${arch}`;
  const url = `https://nodejs.org/dist/v${version}/${name}.${extension}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`unable to download Node runtime: HTTP ${response.status}`);
  const temp = await mkdtemp(join(tmpdir(), 'agentgo-node-'));
  const archive = join(temp, `${name}.${extension}`);
  await writeFile(archive, new Uint8Array(await response.arrayBuffer()));
  await run('tar', [platform === 'darwin' ? '-xzf' : '-xJf', archive, '-C', temp]);
  await mkdir(join(cacheRoot, name, 'bin'), { recursive: true });
  await copyFile(join(temp, name, 'bin', 'node'), cachePath);
  await chmod(cachePath, 0o755);
  return cachePath;
}

const nodeTarget = join(packageDir, 'node');
await copyFile(await officialNodeBinary(), nodeTarget);
await chmod(nodeTarget, 0o755);
const cliTarget = join(packageDir, 'cli.js');
await copyFile(cliSource, cliTarget);
await chmod(cliTarget, 0o755);
const shim = [
  '#!/bin/sh',
  'set -eu',
  'case "$0" in',
  '  */*) DIR=${0%/*} ;;',
  '  *) DIR=. ;;',
  'esac',
  'DIR=$(CDPATH= cd -- "$DIR" && pwd)',
  'exec "$DIR/node" "$DIR/cli.js" "$@"',
  '',
].join('\n');
const shimPath = join(packageDir, 'agentgo');
await writeFile(shimPath, shim, { mode: 0o755 });
const checksum = createHash('sha256').update(await readFile(cliTarget)).digest('hex');
const manifest = {
  version,
  platform,
  arch,
  cliSha256: checksum,
  files: ['node', 'cli.js', 'agentgo'],
};
await writeFile(join(packageDir, 'standalone.json'), `${JSON.stringify(manifest, null, 2)}\n`);
const tarPath = join(output, artifactName);
await run('tar', ['-czf', tarPath, '-C', output, 'agentgo']);
console.log(JSON.stringify({ directory: packageDir, tar: tarPath, version, cliSha256: checksum }));
