import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDaemonClient, type DaemonClient } from '@agentgo/client/daemon';
import type { CredentialVault } from '@agentgo/core/credentials';
import type { NativeSessionSource } from '@agentgo/provider';
import { MemoryVault } from '@agentgo/core/testing';
import { startDaemon, type DaemonHandle } from '../process/index.js';
import type { NativeAuthProbe } from '../agents/login.js';
import type { AgentModelProbe } from '../agents/models.js';
import type { CredentialPorts } from '../agents/subscriptions/credentials.js';
import type { PowerStatusProbe } from '../power/index.js';
import type { SessionGitInfoService } from '../sessions/git-info.js';

const scriptPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/fake-agent-cli/index.mjs',
);

export interface TestDaemon {
  home: string;
  handle: DaemonHandle;
  client: DaemonClient;
  vault: CredentialVault;
  cleanup(): Promise<void>;
}

export interface TestDaemonOptions {
  scenario?: string;
  vault?: CredentialVault;
  env?: Record<string, string>;
  loginProbe?: NativeAuthProbe;
  modelProbe?: AgentModelProbe;
  usageFetch?: typeof globalThis.fetch;
  oauthFetch?: typeof globalThis.fetch;
  osHome?: string;
  officialCredentialPorts?: Partial<CredentialPorts>;
  isAgentInstalled?: (agentId: string) => boolean;
  officialSubscriptionsEnabled?: boolean;
  powerProbe?: PowerStatusProbe;
  gitInfo?: SessionGitInfoService;
  importSources?: Record<string, NativeSessionSource>;
}

export async function startTestDaemon(
  input: string | TestDaemonOptions = 'happy',
): Promise<TestDaemon> {
  const options = typeof input === 'string' ? { scenario: input } : input;
  const scenario = options.scenario ?? 'happy';
  const vault = options.vault ?? new MemoryVault();
  const home = await mkdtemp(join(tmpdir(), 'agentgo-daemon-test-'));
  const handle = await startDaemon({
    home,
    env: {
      ...process.env,
      AGENTGO_FAKE_AGENT: scriptPath,
      FAKE_AGENT_SCENARIO: scenario,
      AGENTGO_GATEWAY_ALLOW_LOOPBACK: '1',
      AGENTGO_LOGIN_PROBE: 'off',
      AGENTGO_MODEL_PROBE: 'off',
      ...options.env,
    },
    vault,
    installSignalHandlers: false,
    ...(options.loginProbe === undefined ? {} : { loginProbe: options.loginProbe }),
    ...(options.modelProbe === undefined ? {} : { modelProbe: options.modelProbe }),
    ...(options.usageFetch === undefined ? {} : { usageFetch: options.usageFetch }),
    ...(options.oauthFetch === undefined ? {} : { oauthFetch: options.oauthFetch }),
    ...(options.osHome === undefined ? {} : { osHome: options.osHome }),
    ...(options.officialCredentialPorts === undefined
      ? {}
      : { officialCredentialPorts: options.officialCredentialPorts }),
    ...(options.isAgentInstalled === undefined
      ? {}
      : { isAgentInstalled: options.isAgentInstalled }),
    ...(options.officialSubscriptionsEnabled === undefined
      ? {}
      : { officialSubscriptionsEnabled: options.officialSubscriptionsEnabled }),
    ...(options.powerProbe === undefined ? {} : { powerProbe: options.powerProbe }),
    ...(options.gitInfo === undefined ? {} : { gitInfo: options.gitInfo }),
    ...(options.importSources === undefined
      ? {}
      : { importSources: options.importSources }),
  });
  const client = createDaemonClient({
    baseUrl: `http://127.0.0.1:${handle.endpoint.port}`,
    token: handle.endpoint.token,
  });
  return {
    home,
    handle,
    client,
    vault,
    async cleanup() {
      await handle.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}
