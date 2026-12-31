import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { endpointPath } from '@agentgo/config/paths';
import { readEndpoint, type EndpointInfo } from '@agentgo/config/endpoint';
import { createDaemonClient, type DaemonClient } from '@agentgo/client/daemon';
import { createTempHome, type TempHome } from './temp-home.js';
import { repoRoot, runCli, type CommandResult } from './process.js';
import { waitFor } from './wait.js';

export const cliPath = join(repoRoot, 'apps', 'cli', 'dist', 'cli.js');
export const seedPath = join(repoRoot, 'apps', 'daemon', 'dist', 'seed');
export const fakeAgentScript = join(
  repoRoot,
  'tests',
  'fixtures',
  'fake-agent-cli',
  'index.mjs',
);
export const fakeAcpAgentScript = join(
  repoRoot,
  'tests',
  'fixtures',
  'fake-acp-agent',
  'index.mjs',
);

export interface StartDaemonOptions {
  scenario?: string;
  home?: string;
  env?: Record<string, string>;
  readyTimeout?: number;
}

export interface DaemonProcess {
  home: string;
  endpoint: EndpointInfo;
  client: DaemonClient;
  env: NodeJS.ProcessEnv;
  ensureResult: CommandResult;
  stop(): Promise<void>;
  cleanup(): Promise<void>;
  capture(): Promise<void>;
}

async function assertBuilt(): Promise<void> {
  try {
    await access(cliPath);
    await access(join(seedPath, 'main.js'));
  } catch {
    throw new Error('build artifacts missing; run `pnpm build` before tests');
  }
}

export function daemonEnv(home: string, scenario = 'happy', extra: Record<string, string> = {}) {
  return {
    ...process.env,
    AGENTGO_HOME: home,
    AGENTGO_DAEMON_SEED: seedPath,
    AGENTGO_FAKE_AGENT: fakeAgentScript,
    FAKE_AGENT_SCENARIO: scenario,
    AGENTGO_GATEWAY_ALLOW_LOOPBACK: '1',
    // Tests must never probe real CLI login state or model catalogs; scenarios
    // inject them when needed through the Daemon API.
    AGENTGO_LOGIN_PROBE: 'off',
    AGENTGO_MODEL_PROBE: 'off',
    ...extra,
  };
}

export async function connectToDaemon(home: string): Promise<{
  endpoint: EndpointInfo;
  client: DaemonClient;
}> {
  const endpoint = await waitFor(
    async () => {
      const value = await readEndpoint(endpointPath(home));
      return value === null ? null : value;
    },
    { timeout: 10_000, description: 'daemon endpoint' },
  );
  const client = createDaemonClient({
    baseUrl: `http://127.0.0.1:${endpoint.port}`,
    token: endpoint.token,
  });
  await client.getDaemonInfo({});
  return { endpoint, client };
}

export async function startDaemon(options: StartDaemonOptions = {}): Promise<DaemonProcess> {
  await assertBuilt();
  const temp: TempHome | null =
    options.home === undefined ? await createTempHome() : null;
  const home = options.home ?? temp?.home;
  if (home === undefined) throw new Error('daemon home unavailable');
  const env = daemonEnv(home, options.scenario ?? 'happy', options.env ?? {});
  const ensureResult = await runCli(['daemon', 'ensure'], {
    env,
    timeout: options.readyTimeout ?? 20_000,
  });
  if (ensureResult.code !== 0) {
    await temp?.cleanup();
    throw new Error(
      `daemon ensure failed (${String(ensureResult.code)}): ${ensureResult.stderr || ensureResult.stdout}`,
    );
  }
  const { endpoint, client } = await connectToDaemon(home);
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    await runCli(['daemon', 'stop'], { env, timeout: 15_000 }).catch(() => undefined);
    await temp?.cleanup();
  };
  return {
    home,
    endpoint,
    client,
    env,
    ensureResult,
    stop,
    async cleanup() {
      if (!stopped) {
        stopped = true;
        await runCli(['daemon', 'stop'], { env, timeout: 15_000 }).catch(() => undefined);
      }
      await temp?.cleanup();
    },
    async capture() {
      const { captureArtifacts } = await import('./artifacts.js');
      await captureArtifacts('daemon', home).catch(() => undefined);
    },
  };
}

export async function cliStatus(env: NodeJS.ProcessEnv): Promise<CommandResult> {
  return runCli(['daemon', 'status'], { env });
}
