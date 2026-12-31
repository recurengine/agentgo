import { spawn } from 'node:child_process';
import {
  daemonBaseUrl,
  readEndpoint,
  type EndpointInfo,
} from '@agentgo/config/endpoint';
import { endpointPath } from '@agentgo/config/paths';

export type DaemonEndpoint = Pick<EndpointInfo, 'port' | 'token'>;

export interface DaemonChild {
  exitCode: number | null;
  stderr: {
    setEncoding(encoding: string): void;
    on(event: 'data', listener: (chunk: string) => void): unknown;
  } | null;
  kill?(signal?: NodeJS.Signals | number): unknown;
  on?(event: 'error', listener: (error: Error) => void): unknown;
  on?(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
}

export type SpawnDaemon = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => DaemonChild;

export interface CliProcessOptions {
  home: string;
  cliPath: string;
  node?: string;
  timeout?: number;
  env?: NodeJS.ProcessEnv;
  spawnDaemon?: SpawnDaemon;
}

export interface EnsureDaemonOptions extends CliProcessOptions {
  probeEndpoint?: (endpoint: DaemonEndpoint) => Promise<boolean>;
}

export type StopDaemonOptions = CliProcessOptions;

type ChildOutcome =
  | { kind: 'exit'; code: number | null }
  | { kind: 'error'; error: Error }
  | { kind: 'timeout' };

/**
 * Probes GetDaemonInfo directly with a Connect-JSON request. The main process
 * deliberately avoids importing the renderer client bundle.
 */
export async function probeDaemonEndpoint(
  endpoint: DaemonEndpoint,
  timeout = 2_000,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(
      `${daemonBaseUrl(endpoint.port)}/daemon.DaemonService/GetDaemonInfo`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
          authorization: `Bearer ${endpoint.token}`,
        },
        body: '{}',
        signal: AbortSignal.timeout(timeout),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function readEndpointAt(home: string): Promise<DaemonEndpoint | null> {
  try {
    const endpoint = await readEndpoint(endpointPath(home));
    return endpoint === null ? null : { port: endpoint.port, token: endpoint.token };
  } catch {
    return null;
  }
}

function defaultSpawn(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): DaemonChild {
  return spawn(command, args, {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  }) as unknown as DaemonChild;
}

function spawnBundledCli(options: CliProcessOptions, args: string[]): DaemonChild {
  const spawnDaemon = options.spawnDaemon ?? defaultSpawn;
  // Electron bundles its own Node runtime. Spawning `node` from PATH fails for
  // Finder-launched apps (launchd PATH has no nvm/Homebrew bin), so run the CLI
  // with the Electron binary in Node mode instead.
  return spawnDaemon(options.node ?? process.execPath, [options.cliPath, ...args], {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    ...options.env,
    AGENTGO_HOME: options.home,
  });
}

function captureStderr(child: DaemonChild): () => string {
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });
  return () => stderr.trim();
}

function awaitChild(child: DaemonChild, timeout: number): Promise<ChildOutcome> {
  if (child.exitCode !== null) {
    return Promise.resolve({ kind: 'exit', code: child.exitCode });
  }
  return new Promise<ChildOutcome>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (outcome: ChildOutcome): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(outcome);
    };
    timer = setTimeout(() => {
      try {
        child.kill?.('SIGTERM');
      } catch {
        // process already gone
      }
      finish({ kind: 'timeout' });
    }, timeout);
    timer.unref?.();
    child.on?.('error', (error) => finish({ kind: 'error', error }));
    child.on?.('exit', (code) => finish({ kind: 'exit', code }));
  });
}

export async function ensureDaemon(options: EnsureDaemonOptions): Promise<DaemonEndpoint> {
  const child = spawnBundledCli(options, ['daemon', 'ensure']);
  const stderr = captureStderr(child);
  const outcome = await awaitChild(child, options.timeout ?? 60_000);
  if (outcome.kind === 'error') {
    throw new Error(`Daemon failed to start: ${outcome.error.message}`);
  }
  const text = stderr();
  if (outcome.kind === 'timeout') {
    throw new Error(`Daemon did not become ready: ${text}`);
  }
  if (outcome.code !== 0) {
    throw new Error(`Daemon failed to start: ${text || `exit ${outcome.code}`}`);
  }
  // The bundled CLI only exits successfully after daemon ensure converged the
  // installed seed and the running daemon. Reading the endpoint before that
  // could hand the renderer an old instance that is about to be replaced.
  const endpoint = await readEndpointAt(options.home);
  if (endpoint === null) {
    throw new Error(`Daemon did not become ready: ${text || 'endpoint missing'}`);
  }
  if (options.probeEndpoint !== undefined) {
    let usable = false;
    try {
      usable = await options.probeEndpoint(endpoint);
    } catch {
      usable = false;
    }
    if (!usable) {
      throw new Error(`Daemon did not become ready: ${text || 'endpoint probe failed'}`);
    }
  }
  return endpoint;
}

export async function stopDaemonProcess(options: StopDaemonOptions): Promise<void> {
  const child = spawnBundledCli(options, ['daemon', 'stop']);
  const stderr = captureStderr(child);
  const outcome = await awaitChild(child, options.timeout ?? 30_000);
  if (outcome.kind === 'error') {
    throw new Error(`Daemon stop failed: ${outcome.error.message}`);
  }
  const text = stderr();
  if (outcome.kind === 'timeout') {
    throw new Error(`Daemon stop did not complete: ${text}`);
  }
  if (outcome.code !== 0) {
    throw new Error(`Daemon stop failed: ${text || `exit ${outcome.code}`}`);
  }
}
