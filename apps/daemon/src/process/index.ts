import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createServer, type Server } from 'node:http';
import {
  endpointPath,
  daemonLockPath,
  resolveAgentgoHome,
  stateDbPath,
} from '@agentgo/config/paths';
import { removeEndpoint, writeEndpoint, type EndpointInfo } from '@agentgo/config/endpoint';
import type { NativeSessionSource, ProviderRegistry } from '@agentgo/provider';
import type { CredentialVault } from '@agentgo/core/credentials';
import { findModel } from '@agentgo/llm/model';
import { createModelGateway, type ModelGateway } from '@agentgo/llm/gateway';
import {
  closeDatabase,
  NativeContextRepository,
  openDatabaseAt,
  SettingsRepository,
  type DaemonDatabase,
} from '../store/index.js';
import { SessionManager } from '../sessions/index.js';
import { attachLegacyFileSessions } from '../sessions/file-inbox.js';
import type { SessionGitInfoService } from '../sessions/git-info.js';
import { ProviderUsageService } from '../providers/usage/service.js';
import { ProviderOAuthService } from '../providers/oauth.js';
import { ProviderUsageRecipeCatalog } from '../providers/usage/recipe-catalog.js';
import { OfficialSubscriptionService } from '../agents/subscriptions/service.js';
import type { CredentialPorts } from '../agents/subscriptions/credentials.js';
import { MobileRelayService } from '../mobile/service.js';
import { AgentManager } from '../agents/index.js';
import {
  createNativeAuthProbe,
  type NativeAuthProbe,
} from '../agents/login.js';
import {
  createAgentModelProbe,
  type AgentModelProbe,
} from '../agents/models.js';
import { ProjectService } from '../projects/index.js';
import { ProjectDeletionService } from '../projects/project-deletion.js';
import { createDaemonHandler } from '../rpc/index.js';
import { NativeImportService } from '../imports/service.js';
import { createNativeImportSources } from '../imports/sources.js';
import { handleSessionMediaRequest, isSessionMediaRequest } from '../rpc/media.js';
import { StorageSettingsService } from '../storage/index.js';
import { createProviderRegistry, type WorkerEnvironment } from '../workers/index.js';
import { FileVault } from '../credentials/file-vault.js';
import { createDaemonAppUpdate } from '../cloud/app-update.js';
import { CloudGateway } from '../cloud/gateway.js';
import { CloudSessionStore } from '../cloud/session.js';
import { DAEMON_BUILD_ID, DAEMON_VERSION } from '../version.js';
import { PowerStatusProbe } from '../power/index.js';

export interface StartDaemonOptions {
  home?: string;
  version?: string;
  buildId?: string;
  env?: NodeJS.ProcessEnv;
  vault?: CredentialVault;
  installSignalHandlers?: boolean;
  /** Test seam: inject a deterministic native login probe. */
  loginProbe?: NativeAuthProbe;
  /** Test seam: inject a deterministic official model catalog probe. */
  modelProbe?: AgentModelProbe;
  /** Test seam: inject provider usage HTTP. */
  usageFetch?: typeof globalThis.fetch;
  /** Test seam: inject provider OAuth HTTP. */
  oauthFetch?: typeof globalThis.fetch;
  /** Test seam: OS home used for official CLI credentials. */
  osHome?: string;
  /** Test seam: inject official credential discovery ports. */
  officialCredentialPorts?: Partial<CredentialPorts>;
  /** Test seam: override installed-agent detection. */
  isAgentInstalled?: (agentId: string) => boolean;
  /** Test seam: force-enable official subscription queries. */
  officialSubscriptionsEnabled?: boolean;
  /** Test seam: inject host power probing. */
  powerProbe?: PowerStatusProbe;
  /** Test seam: inject the session Git info service. */
  gitInfo?: SessionGitInfoService;
  /** Test seam: replace Agent CLI import sources. */
  importSources?: Record<string, NativeSessionSource>;
  /** Test seam: inject cloud gateway HTTP defaults. */
  cloud?: {
    fetch?: typeof globalThis.fetch;
    defaultServerUrl?: string;
  };
}

export interface DaemonHandle {
  home: string;
  endpoint: EndpointInfo;
  server: Server;
  manager: SessionManager;
  mobile: MobileRelayService;
  cloud: CloudSessionStore;
  db: DaemonDatabase;
  close(): Promise<void>;
}

export class DaemonAlreadyRunningError extends Error {
  constructor(readonly pid: number) {
    super(`daemon already running with pid ${pid}`);
    this.name = 'DaemonAlreadyRunningError';
  }
}

function readLockPid(filePath: string): number | null {
  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function acquireLock(home: string): number {
  const lockPath = daemonLockPath(home);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
      return process.pid;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const pid = readLockPid(lockPath);
      if (pid !== null && isProcessAlive(pid)) throw new DaemonAlreadyRunningError(pid);
      rmSync(lockPath, { force: true });
    }
  }
  throw new Error(`unable to acquire daemon lock at ${lockPath}`);
}

function workerEnvironment(env: NodeJS.ProcessEnv): Omit<WorkerEnvironment, 'home'> {
  return {
    fakeAgentScript: env.AGENTGO_FAKE_AGENT,
    fakeAgentScenario: env.FAKE_AGENT_SCENARIO,
  };
}

export async function startDaemon(options: StartDaemonOptions = {}): Promise<DaemonHandle> {
  const env = options.env ?? process.env;
  const home = options.home ?? resolveAgentgoHome(env);
  const version = options.version ?? DAEMON_VERSION;
  await mkdir(home, { recursive: true, mode: 0o700 });
  acquireLock(home);

  let db: DaemonDatabase | null = null;
  let manager: SessionManager | null = null;
  let gateway: ModelGateway | null = null;
  let mobile: MobileRelayService | null = null;
  let storage: StorageSettingsService | null = null;
  let server: Server | null = null;
  try {
    db = openDatabaseAt(stateDbPath(home));
    const registry: ProviderRegistry = await createProviderRegistry({
      ...workerEnvironment(env),
      home,
      baseEnv: env,
    });
    const vault = options.vault ?? new FileVault(home);
    const cloud = new CloudSessionStore({
      db,
      vault,
      ...(options.cloud?.defaultServerUrl === undefined
        ? {}
        : { defaultServerUrl: options.cloud.defaultServerUrl }),
      ...(options.cloud?.fetch === undefined ? {} : { fetch: options.cloud.fetch }),
      onCleared: (reason) => {
        if (mobile === null) return;
        if (reason === 'auth-lost') mobile.handleAuthLost();
        else mobile.disableForSession();
      },
    });
    const appUpdate = createDaemonAppUpdate({
      deviceId: () => mobile?.deviceId ?? '',
      serverUrl: () => cloud.getServerUrl(),
    });
    const cloudGateway = new CloudGateway(cloud, {
      // Desktop logout revokes this computer's phone pairings before the cloud
      // session disappears, so phones fall back to the scan screen.
      beforeLogout: async () => {
        await mobile?.revokePairedDevices();
      },
      ...appUpdate,
    });
    const loginProbe =
      options.loginProbe ?? createNativeAuthProbe({ env });
    const modelProbe =
      options.modelProbe ?? createAgentModelProbe({ env, home });
    await attachLegacyFileSessions(db, options.osHome ?? homedir());
    manager = new SessionManager({
      home,
      db,
      registry,
      vault,
      nativeAuth: (agentId) => loginProbe.statusFor(agentId),
      officialModels: modelProbe,
      ...(options.gitInfo === undefined ? {} : { gitInfo: options.gitInfo }),
    });
    manager.reconcileInterruptedTurns();
    const activeManager = manager;
    storage = new StorageSettingsService({
      db,
      purgeSessions: (cutoff) => activeManager.purgeExpiredSessions(cutoff),
    });
    try {
      await storage.runCleanup();
    } catch (error) {
      process.stderr.write(
        `storage retention cleanup failed: ${
          error instanceof Error ? error.message : String(error)
        }\n`,
      );
    }
    storage.startScheduler();
    const providerOAuth = new ProviderOAuthService(vault, {
      ...(options.oauthFetch === undefined ? {} : { fetch: options.oauthFetch }),
    });
    gateway = await createModelGateway({
      resolveProvider: (ref) => {
        const found = findModel(activeManager.providers.catalog(), ref);
        return found?.provider ?? null;
      },
      getCredential: (ref) => providerOAuth.resolveCredential(ref),
      allowLoopback:
        env.AGENTGO_GATEWAY_ALLOW_LOOPBACK === '1' || env.AGENTGO_E2E === '1',
      ...(env.AGENTGO_DEBUG_GATEWAY === '1'
        ? {
            logger: (entry) => {
              process.stderr.write(`${JSON.stringify(entry)}\n`);
            },
          }
        : {}),
    });
    manager.attachGateway(gateway);
    const agentManager = new AgentManager({ db, env, loginProbe });
    const projectService = new ProjectService({
      db,
      home,
      sessionCount: (projectId) => manager?.sessionCount(projectId) ?? 0,
      sessionCounts: () => manager?.projectSessionCounts() ?? new Map(),
    });
    const importService = new NativeImportService({
      agentManager,
      projects: projectService,
      sessions: activeManager,
      nativeContexts: new NativeContextRepository(db),
      sources: createNativeImportSources({
        env,
        homeDir: options.osHome ?? homedir(),
        ...(options.importSources === undefined
          ? {}
          : { overrides: options.importSources }),
      }),
    });
    const projectDeletionService = new ProjectDeletionService({
      projects: projectService,
      sessions: activeManager,
      home,
    });
    const providerUsageSettings = new SettingsRepository(db);
    const providerUsageRecipes = new ProviderUsageRecipeCatalog({
      settings: providerUsageSettings,
      serverUrl: () => cloud.getServerUrl(),
      load: async () => {
        const response = await cloudGateway.getProviderPresets({ request: {} } as never);
        return {
          version: response.reply.version,
          entries: response.reply.usageRecipes,
        };
      },
    });
    const providerUsage = new ProviderUsageService({
      providers: manager.providers,
      settings: providerUsageSettings,
      vault,
      recipeCatalog: providerUsageRecipes,
      resolveCredential: (ref) => providerOAuth.resolveCredential(ref),
      ...(options.usageFetch === undefined ? {} : { fetch: options.usageFetch }),
      allowLoopback:
        env.AGENTGO_GATEWAY_ALLOW_LOOPBACK === '1' || env.AGENTGO_E2E === '1',
    });
    const officialSubscriptions = new OfficialSubscriptionService({
      env,
      osHome: options.osHome ?? homedir(),
      loginStatusFor: (agentId) => loginProbe.statusFor(agentId),
      ...(options.isAgentInstalled === undefined
        ? {}
        : { isAgentInstalled: options.isAgentInstalled }),
      ...(options.usageFetch === undefined ? {} : { fetch: options.usageFetch }),
      ...(options.officialCredentialPorts === undefined
        ? {}
        : { credentialPorts: options.officialCredentialPorts }),
      ...(options.officialSubscriptionsEnabled === undefined
        ? {}
        : { enabled: options.officialSubscriptionsEnabled }),
    });
    const powerProbe = options.powerProbe ?? new PowerStatusProbe();
    mobile = new MobileRelayService({
      manager,
      db,
      cloud,
      osHome: options.osHome ?? homedir(),
      ...(storage === null ? {} : { storage }),
      features: {
        projects: projectService,
        agents: agentManager,
        officialSubscriptions,
        providerUsage,
        imports: importService,
      },
    });
    const activeMobile = mobile;
    const token = randomBytes(32).toString('hex');
    const handler = createDaemonHandler(
      manager,
      token,
      activeMobile,
      {
        agentManager,
        projects: projectService,
        projectDeletion: projectDeletionService,
        providerUsage,
        officialSubscriptions,
        providerOAuth,
      },
      cloudGateway,
      storage ?? undefined,
      powerProbe,
      importService,
    );
    server = createServer((request, response) => {
      if (isSessionMediaRequest(request)) {
        void handleSessionMediaRequest(request, response, {
          token,
          workspaceFor: (sessionId) => {
            if (manager === null) throw new Error('daemon manager unavailable');
            return manager.workspacePathFor(sessionId);
          },
        }).catch(() => {
          if (!response.headersSent) {
            response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            response.end('media read failed');
          } else {
            response.destroy();
          }
        });
        return;
      }
      const origin = request.headers.origin;
      if (origin !== undefined && (origin === 'app://agentgo' || origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:'))) {
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Vary', 'Origin');
        response.setHeader(
          'Access-Control-Allow-Headers',
          'content-type, connect-protocol-version, connect-timeout-ms, authorization, x-user-agent',
        );
        response.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
        response.setHeader('Access-Control-Expose-Headers', 'connect-protocol-version');
      }
      if (request.method === 'OPTIONS') {
        response.writeHead(204);
        response.end();
        return;
      }
      handler(request, response);
    });
    await new Promise<void>((resolve, reject) => {
      server?.once('error', reject);
      server?.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('daemon failed to bind a loopback port');
    }
    const endpoint: EndpointInfo = {
      version,
      buildId: options.buildId ?? DAEMON_BUILD_ID,
      pid: process.pid,
      port: address.port,
      token,
      startedAt: new Date().toISOString(),
    };
    await writeEndpoint(endpointPath(home), endpoint);
    void (async () => {
      await cloud.restore().catch(() => undefined);
      await activeMobile.restore().catch(() => undefined);
    })();
    let closed = false;
    const close = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      const current = manager;
      const currentDb = db;
      const currentServer = server;
      const currentGateway = gateway;
      const currentMobile = mobile;
      server = null;
      storage?.close();
      storage = null;
      db = null;
      manager = null;
      gateway = null;
      mobile = null;
      if (currentMobile !== null) currentMobile.close();
      if (current !== null) await current.shutdown();
      if (currentGateway !== null) await currentGateway.close();
      await removeEndpoint(endpointPath(home)).catch(() => undefined);
      if (currentServer !== null) {
        currentServer.closeAllConnections?.();
        await new Promise<void>((resolve) => currentServer.close(() => resolve()));
      }
      if (currentDb !== null) closeDatabase(currentDb);
      rmSync(daemonLockPath(home), { force: true });
    };
    if (options.installSignalHandlers !== false) {
      const shutdown = (): void => {
        void close().finally(() => process.exit(0));
      };
      process.once('SIGTERM', shutdown);
      process.once('SIGINT', shutdown);
    }
    const activeDb = db;
    return { home, endpoint, server, manager, mobile, cloud, db: activeDb, close };
  } catch (error) {
    storage?.close();
    if (manager !== null) await manager.shutdown().catch(() => undefined);
    mobile?.close();
    if (gateway !== null) await gateway.close().catch(() => undefined);
    if (server !== null) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server?.close(() => resolve()));
    }
    if (db !== null) closeDatabase(db);
    rmSync(daemonLockPath(home), { force: true });
    await removeEndpoint(endpointPath(home)).catch(() => undefined);
    throw error;
  }
}
