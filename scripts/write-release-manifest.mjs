#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { access, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';

const run = promisify(execFile);
const directory = resolve(process.argv[2] ?? 'release/desktop');

function artifactPlatform(name) {
  if (/\.(dmg|pkg|zip)$/.test(name)) return 'mac';
  if (/\.exe$/.test(name)) return 'win';
  if (/\.(AppImage|deb|rpm)$/.test(name)) return 'linux';
  return 'unknown';
}

async function findMacApp() {
  if (process.platform !== 'darwin') return null;
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^mac(-|$)/.test(entry.name)) continue;
    const app = join(directory, entry.name, 'agentgo.app');
    try {
      await access(app);
      return app;
    } catch {
      // try next directory
    }
  }
  return null;
}

async function macSigningState() {
  const app = await findMacApp();
  if (app === null) return { signed: false, notarized: false };
  try {
    await run('codesign', ['--verify', '--deep', '--strict', app], { timeout: 30_000 });
  } catch {
    return { signed: false, notarized: false };
  }
  let notarized = false;
  try {
    await run('spctl', ['--assess', '--type', 'execute', app], { timeout: 30_000 });
    notarized = true;
  } catch {
    notarized = false;
  }
  return { signed: true, notarized };
}

async function windowsSigningState(path) {
  try {
    await run('osslsigncode', ['verify', '-in', path], { timeout: 30_000 });
    return true;
  } catch {
    // tool missing or signature invalid; try platform tool on Windows below
  }
  if (process.platform === 'win32') {
    try {
      const { stdout } = await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `(Get-AuthenticodeSignature -LiteralPath '${path.replaceAll("'", "''")}').Status`,
        ],
        { timeout: 30_000 },
      );
      return stdout.trim() === 'Valid';
    } catch {
      return false;
    }
  }
  return false;
}

const macSigning = await macSigningState();
const entries = await readdir(directory, { withFileTypes: true });
const artifacts = [];
for (const entry of entries) {
  if (!entry.isFile()) continue;
  if (!/\.(dmg|zip|exe|AppImage|deb)$/.test(entry.name)) continue;
  const path = join(directory, entry.name);
  const info = await stat(path);
  const hash = createHash('sha256').update(await readFile(path)).digest('hex');
  const platform = artifactPlatform(entry.name);
  let signed = false;
  let notarized = false;
  if (platform === 'mac') {
    signed = macSigning.signed;
    notarized = macSigning.notarized;
  } else if (platform === 'win') {
    signed = await windowsSigningState(path);
  }
  artifacts.push({
    file: entry.name,
    platform,
    size: info.size,
    sha256: hash,
    signed,
    notarized,
  });
}
const manifest = {
  version: process.env.AGENTGO_DESKTOP_VERSION ?? '1.0.0',
  generatedAt: new Date().toISOString(),
  signed: artifacts.length > 0 && artifacts.every((artifact) => artifact.signed),
  notarized: artifacts.length > 0 && artifacts.every((artifact) => artifact.notarized),
  artifacts,
};
await writeFile(join(directory, 'release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(manifest));
