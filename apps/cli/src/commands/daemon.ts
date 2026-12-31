import { readFile, unlink } from 'node:fs/promises';
import {
  daemonLockPath,
  endpointPath,
  resolveAgentgoHome,
} from '@agentgo/config/paths';
import {
  readEndpoint,
  removeEndpoint,
  type EndpointInfo,
} from '@agentgo/config/endpoint';
import { compareVersions } from '@agentgo/config/version';
import { daemonInfo } from '../client/index.js';
import {
  installSeedFiles,
  loadSeedFiles,
  planSeedInstall,
  readInstalledSeed,
  resolveSeedDir,
  seedIdentityFromFiles,
  startDaemonProcess,
  type InstalledSeed,
  type SeedIdentity,
} from '../daemon/seed.js';
import {
  embeddedSeedIdentity,
  hasEmbeddedSeed,
  installEmbeddedSeed,
} from '../daemon/embedded.js';

export class DaemonCommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DaemonCommandError';
  }
}

export interface DaemonCommandOptions {
  home?: string;
  seedDir?: string;
  timeout?: number;
  stopTimeout?: number;
}

export interface RunningDaemon {
  status: 'running';
  reused: boolean;
  endpoint: EndpointInfo;
  version: string;
}

export interface StoppedDaemon {
  status: 'stopped';
  stale: boolean;
}

export type DaemonStatus = RunningDaemon | StoppedDaemon;

interface SeedSource {
  identity: SeedIdentity;
  install(): Promise<InstalledSeed>;
}

async function waitFor<T>(
  probe: () => Promise<T | null>,
  timeout: number,
  interval = 25,
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await probe();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new DaemonCommandError('timeout', 'timed out waiting for daemon to become ready');
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function probeEndpoint(endpoint: EndpointInfo): Promise<SeedIdentity | null> {
  try {
    const info = await daemonInfo(endpoint);
    return { version: info.version, buildId: info.buildId };
  } catch {
    return null;
  }
}

function shouldReuseRunning(running: SeedIdentity, desired: SeedIdentity): boolean {
  if (running.version === desired.version) return running.buildId === desired.buildId;
  return compareVersions(running.version, desired.version) === 1;
}

async function resolveSeedSource(
  home: string,
  options: DaemonCommandOptions,
): Promise<SeedSource> {
  const explicitSeed =
    options.seedDir !== undefined ||
    (process.env.AGENTGO_DAEMON_SEED !== undefined &&
      process.env.AGENTGO_DAEMON_SEED.length > 0);
  if (!explicitSeed && hasEmbeddedSeed()) {
    const identity = embeddedSeedIdentity();
    if (identity !== null) {
      return {
        identity,
        install: async () => {
          const installed = await installEmbeddedSeed(home);
          if (installed === null) {
            throw new DaemonCommandError('seed_missing', 'embedded daemon seed unavailable');
          }
          return installed;
        },
      };
    }
  }
  let seedDir: string;
  try {
    seedDir = await resolveSeedDir(options.seedDir);
  } catch (error) {
    throw new DaemonCommandError(
      'seed_missing',
      error instanceof Error ? error.message : 'daemon seed missing',
    );
  }
  const files = await loadSeedFiles(seedDir);
  const identity = seedIdentityFromFiles(files);
  return { identity, install: () => installSeedFiles(home, identity, files) };
}

async function waitForProcessExit(pid: number, timeout: number): Promise<boolean> {
  if (!isAlive(pid)) return true;
  try {
    await waitFor(async () => (isAlive(pid) ? null : true), timeout, 25);
    return true;
  } catch {
    return false;
  }
}

async function removeStaleLock(home: string, pid: number): Promise<void> {
  const lockPath = daemonLockPath(home);
  try {
    const recorded = Number((await readFile(lockPath, 'utf8')).trim());
    if (recorded === pid && !isAlive(pid)) await unlink(lockPath);
  } catch {
    // lock absent or unreadable
  }
}

export async function ensureDaemon(options: DaemonCommandOptions = {}): Promise<RunningDaemon> {
  const home = options.home ?? resolveAgentgoHome();
  const endpointFile = endpointPath(home);
  const source = await resolveSeedSource(home, options);
  const installed = await readInstalledSeed(home);
  const plan = planSeedInstall(installed, source.identity, home);

  const existing = await readEndpoint(endpointFile);
  let running: { endpoint: EndpointInfo; identity: SeedIdentity } | null = null;
  if (existing !== null) {
    const identity = await probeEndpoint(existing);
    if (identity !== null) running = { endpoint: existing, identity };
    else await removeEndpoint(endpointFile);
  }
  if (running !== null && shouldReuseRunning(running.identity, plan)) {
    return {
      status: 'running',
      reused: true,
      endpoint: running.endpoint,
      version: running.identity.version,
    };
  }
  if (running !== null) {
    await stopDaemon({
      home,
      ...(options.stopTimeout === undefined ? {} : { timeout: options.stopTimeout }),
    });
  }
  const seed: InstalledSeed = plan.needsInstall
    ? await source.install()
    : {
        version: plan.version,
        buildId: plan.buildId,
        directory: plan.directory,
        entry: plan.entry,
      };
  const pid = startDaemonProcess(seed.entry, home);
  if (pid === undefined) {
    throw new DaemonCommandError('spawn_failed', 'failed to start daemon process');
  }
  try {
    const ready = await waitFor(
      async () => {
        const endpoint = await readEndpoint(endpointFile);
        if (endpoint === null) return null;
        const identity = await probeEndpoint(endpoint);
        if (identity === null) return null;
        if (identity.version !== seed.version || identity.buildId !== seed.buildId) return null;
        return { endpoint, version: identity.version };
      },
      options.timeout ?? 15_000,
    );
    return { status: 'running', reused: false, endpoint: ready.endpoint, version: ready.version };
  } catch (error) {
    if (!isAlive(pid)) {
      await removeEndpoint(endpointFile).catch(() => undefined);
      throw new DaemonCommandError('start_failed', 'daemon process exited before becoming ready');
    }
    throw error;
  }
}

export async function startDaemon(options: DaemonCommandOptions = {}): Promise<RunningDaemon> {
  return ensureDaemon(options);
}

export async function statusDaemon(options: DaemonCommandOptions = {}): Promise<DaemonStatus> {
  const home = options.home ?? resolveAgentgoHome();
  const endpoint = await readEndpoint(endpointPath(home));
  if (endpoint === null) return { status: 'stopped', stale: false };
  const identity = await probeEndpoint(endpoint);
  if (identity === null) return { status: 'stopped', stale: true };
  return { status: 'running', reused: true, endpoint, version: identity.version };
}

export async function stopDaemon(options: DaemonCommandOptions = {}): Promise<StoppedDaemon> {
  const home = options.home ?? resolveAgentgoHome();
  const endpointFile = endpointPath(home);
  const endpoint = await readEndpoint(endpointFile);
  if (endpoint === null) return { status: 'stopped', stale: false };
  if (isAlive(endpoint.pid)) {
    try {
      process.kill(endpoint.pid, 'SIGTERM');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
    let exited = await waitForProcessExit(endpoint.pid, options.timeout ?? 10_000);
    if (!exited) {
      try {
        process.kill(endpoint.pid, 'SIGKILL');
      } catch {
        // already gone
      }
      exited = await waitForProcessExit(endpoint.pid, 5_000);
      if (!exited) {
        throw new DaemonCommandError('stop_failed', `daemon process ${endpoint.pid} did not exit`);
      }
    }
    await removeStaleLock(home, endpoint.pid);
    const remaining = await readEndpoint(endpointFile).catch(() => null);
    if (remaining !== null && remaining.pid === endpoint.pid) {
      await removeEndpoint(endpointFile);
    }
  } else {
    await removeEndpoint(endpointFile);
    await removeStaleLock(home, endpoint.pid);
  }
  return { status: 'stopped', stale: false };
}
