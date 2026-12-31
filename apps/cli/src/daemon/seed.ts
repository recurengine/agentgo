import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '@agentgo/config/atomic';
import { compareVersions } from '@agentgo/config/version';
import {
  daemonCurrentLink,
  daemonVersionDir,
  daemonVersionsDir,
} from '@agentgo/config/paths';

const PACKAGE_JSON = 'package.json';

export interface SeedIdentity {
  version: string;
  buildId: string;
}

export interface InstalledSeed extends SeedIdentity {
  directory: string;
  entry: string;
}

export type SeedFiles = Record<string, Buffer>;

export interface SeedPlan extends InstalledSeed {
  needsInstall: boolean;
}

function sha256SeedContent(files: SeedFiles): string {
  const hash = createHash('sha256');
  for (const path of Object.keys(files)
    .filter((path) => path !== PACKAGE_JSON)
    .sort()) {
    hash.update(path);
    hash.update('\0');
    hash.update(files[path]!);
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function parseSeedVersion(files: SeedFiles): string {
  const packageFile = files[PACKAGE_JSON];
  if (packageFile !== undefined) {
    try {
      const parsed = JSON.parse(packageFile.toString('utf8')) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.length > 0) return parsed.version;
    } catch {
      // fall back to default version
    }
  }
  return '1.0.0';
}

export function seedIdentityFromFiles(files: SeedFiles): SeedIdentity {
  return { version: parseSeedVersion(files), buildId: sha256SeedContent(files) };
}

export async function loadSeedFiles(directory: string): Promise<SeedFiles> {
  const files: SeedFiles = {};
  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const relativePath = relative(directory, full).split(sep).join('/');
        files[relativePath] = await readFile(full);
      }
    }
  }
  await walk(directory);
  return files;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function defaultSeedCandidates(): string[] {
  if (
    process.env.AGENTGO_DAEMON_SEED !== undefined &&
    process.env.AGENTGO_DAEMON_SEED.length > 0
  ) {
    return [process.env.AGENTGO_DAEMON_SEED];
  }
  const here = dirname(fileURLToPath(import.meta.url));
  return [
    join(process.cwd(), 'apps', 'daemon', 'dist', 'seed'),
    join(here, '..', '..', '..', 'daemon', 'dist', 'seed'),
    join(here, '..', '..', 'daemon', 'dist', 'seed'),
    join(here, '..', 'daemon', 'dist', 'seed'),
  ];
}

export async function resolveSeedDir(explicit?: string): Promise<string> {
  const candidates = explicit === undefined ? defaultSeedCandidates() : [explicit];
  for (const candidate of candidates) {
    if (await exists(join(candidate, 'main.js'))) return candidate;
  }
  throw new Error(
    'daemon seed not found; run `pnpm --filter @agentgo/daemon build` or set AGENTGO_DAEMON_SEED',
  );
}

export async function readInstalledSeed(home: string): Promise<InstalledSeed | null> {
  let current: string;
  try {
    current = (await readFile(daemonCurrentLink(home), 'utf8')).trim();
  } catch {
    return null;
  }
  if (current.length === 0) return null;
  const directory = daemonVersionDir(home, current);
  const entry = join(directory, 'main.js');
  if (!(await exists(entry))) return null;
  let buildId = '';
  try {
    const parsed = JSON.parse(await readFile(join(directory, PACKAGE_JSON), 'utf8')) as {
      buildId?: unknown;
    };
    if (typeof parsed.buildId === 'string') buildId = parsed.buildId;
  } catch {
    // legacy installs without a manifest keep an empty buildId
  }
  return { version: current, buildId, directory, entry };
}

export function planSeedInstall(
  installed: InstalledSeed | null,
  desired: SeedIdentity,
  home: string,
): SeedPlan {
  if (installed !== null) {
    const comparison = compareVersions(installed.version, desired.version);
    if (comparison === 1) {
      return {
        version: installed.version,
        buildId: installed.buildId,
        directory: installed.directory,
        entry: installed.entry,
        needsInstall: false,
      };
    }
    if (comparison === 0 && installed.buildId === desired.buildId) {
      return {
        version: installed.version,
        buildId: installed.buildId,
        directory: installed.directory,
        entry: installed.entry,
        needsInstall: false,
      };
    }
  }
  const directory = daemonVersionDir(home, desired.version);
  return {
    version: desired.version,
    buildId: desired.buildId,
    directory,
    entry: join(directory, 'main.js'),
    needsInstall: true,
  };
}

function validatePaths(files: SeedFiles): void {
  for (const relativePath of Object.keys(files)) {
    if (
      relativePath.length === 0 ||
      relativePath.startsWith('/') ||
      relativePath.split('/').includes('..')
    ) {
      throw new Error(`invalid embedded seed path: ${relativePath}`);
    }
  }
}

function normalizedPackage(files: SeedFiles, identity: SeedIdentity): Buffer {
  const raw = files[PACKAGE_JSON];
  let manifest: Record<string, unknown> = {
    name: 'agentgo-daemon-seed',
    private: true,
    type: 'module',
  };
  if (raw !== undefined) {
    try {
      const parsed: unknown = JSON.parse(raw.toString('utf8'));
      if (typeof parsed === 'object' && parsed !== null) {
        manifest = parsed as Record<string, unknown>;
      }
    } catch {
      // rewrite malformed manifest below
    }
  }
  manifest.version = identity.version;
  manifest.buildId = identity.buildId;
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
}

async function writeSeedDirectory(
  home: string,
  identity: SeedIdentity,
  files: SeedFiles,
): Promise<void> {
  validatePaths(files);
  const versionsDir = daemonVersionsDir(home);
  await mkdir(versionsDir, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(versionsDir, '.staging-'));
  const target = daemonVersionDir(home, identity.version);
  const backup = join(
    versionsDir,
    `.backup-${process.pid}-${randomBytes(6).toString('hex')}`,
  );
  let movedOld = false;
  let installedNew = false;
  try {
    const written: SeedFiles = { ...files, [PACKAGE_JSON]: normalizedPackage(files, identity) };
    for (const [relativePath, content] of Object.entries(written)) {
      const destination = join(staging, relativePath);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, content, { mode: 0o600 });
    }
    try {
      await rename(target, backup);
      movedOld = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
      await rename(staging, target);
      installedNew = true;
    } catch (error) {
      if (movedOld) await rename(backup, target).catch(() => undefined);
      movedOld = false;
      throw error;
    }
    await writeFileAtomic(daemonCurrentLink(home), `${identity.version}\n`, { mode: 0o600 });
  } catch (error) {
    if (installedNew) {
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
      if (movedOld) await rename(backup, target).catch(() => undefined);
    }
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  if (movedOld) await rm(backup, { recursive: true, force: true }).catch(() => undefined);
}

export async function installSeedFiles(
  home: string,
  identity: SeedIdentity,
  files: SeedFiles,
): Promise<InstalledSeed> {
  const installed = await readInstalledSeed(home);
  const plan = planSeedInstall(installed, identity, home);
  if (!plan.needsInstall) {
    return {
      version: plan.version,
      buildId: plan.buildId,
      directory: plan.directory,
      entry: plan.entry,
    };
  }
  await writeSeedDirectory(home, identity, files);
  return {
    version: identity.version,
    buildId: identity.buildId,
    directory: daemonVersionDir(home, identity.version),
    entry: join(daemonVersionDir(home, identity.version), 'main.js'),
  };
}

export async function installSeed(seedDir: string, home: string): Promise<InstalledSeed> {
  const files = await loadSeedFiles(seedDir);
  return installSeedFiles(home, seedIdentityFromFiles(files), files);
}

export function startDaemonProcess(entry: string, home: string): number | undefined {
  const child = spawn(process.execPath, [entry], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, AGENTGO_HOME: home },
  });
  child.unref();
  return child.pid;
}
