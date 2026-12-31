import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { NativeAuthStatus } from '@agentgo/llm/model';
import { DaemonError } from '../errors.js';
import { SettingsRepository, type DaemonDatabase } from '../store/index.js';
import { findAgentBinary } from './binary.js';
import { KNOWN_AGENTS, knownAgent, type KnownAgent } from './catalog.js';
import { NpmAgentInstaller, type AgentInstaller } from './installer.js';
import {
  createNativeAuthProbe,
  type NativeAuthProbe,
} from './login.js';
import { SerialQueue } from './serial-queue.js';
import { extractVersion, isNewerVersion } from './version.js';

export { KNOWN_AGENTS, knownAgent } from './catalog.js';
export type { KnownAgent } from './catalog.js';
export { NpmAgentInstaller } from './installer.js';
export type { AgentInstaller } from './installer.js';
export { isNewerVersion, parseSemver } from './version.js';

const execFileAsync = promisify(execFile);

export interface AgentView {
  id: string;
  name: string;
  version: string;
  inboundProtocol: string;
  switchMode: string;
  capabilities: KnownAgent['capabilities'];
  installed: boolean;
  latestVersion: string;
  executablePath: string;
  loginStatus: NativeAuthStatus;
  updateAvailable: boolean;
  default: boolean;
}

export interface AgentManagerOptions {
  db: DaemonDatabase;
  env?: NodeJS.ProcessEnv;
  installer?: AgentInstaller;
  loginProbe?: NativeAuthProbe;
}

export class AgentManager {
  private readonly settings: SettingsRepository;
  private readonly env: NodeJS.ProcessEnv;
  private readonly installer: AgentInstaller;
  private readonly loginProbe: NativeAuthProbe;
  private readonly latest = new Map<string, string>();
  private readonly installQueue = new SerialQueue();

  constructor(options: AgentManagerOptions) {
    this.settings = new SettingsRepository(options.db);
    this.env = options.env ?? process.env;
    this.installer = options.installer ?? new NpmAgentInstaller(this.env);
    this.loginProbe =
      options.loginProbe ?? createNativeAuthProbe({ env: this.env });
  }

  defaultAgentId(): string | null {
    return this.settings.get<string>('agents.default');
  }

  async list(checkLatest = false): Promise<AgentView[]> {
    const installed = await Promise.all(KNOWN_AGENTS.map((agent) => this.detectOne(agent)));
    if (checkLatest) {
      await Promise.all(
        KNOWN_AGENTS.map(async (agent) => {
          const latest = await this.installer.latestVersion(agent.packageName);
          if (latest !== null) this.latest.set(agent.id, latest);
        }),
      );
    }
    const defaultValue = this.defaultAgentId();
    return installed.map((agent) => {
      const latest = this.latest.get(agent.id) ?? '';
      return {
        ...agent,
        latestVersion: latest,
        updateAvailable:
          latest.length > 0 && agent.installed && isNewerVersion(latest, agent.version),
        default: defaultValue === agent.id,
      };
    });
  }

  async detect(): Promise<AgentView[]> {
    this.loginProbe.invalidate();
    return this.list(true);
  }

  loginStatusFor(agentId: string): Promise<NativeAuthStatus> {
    return this.loginProbe.statusFor(agentId);
  }

  async install(agentId: string): Promise<AgentView> {
    const agent = knownAgent(agentId);
    if (agent === null) throw new DaemonError('invalid_argument', `unknown agent: ${agentId}`);
    return this.installQueue.run(() => this.installNow(agent));
  }

  private async installNow(agent: KnownAgent): Promise<AgentView> {
    await this.installer.install(agent.packageName);
    this.loginProbe.invalidate(agent.id);
    const viewed = await this.detectOne(agent);
    if (!viewed.installed) {
      throw new DaemonError('failed_precondition', `agent is still not installed: ${agent.id}`);
    }
    return (await this.list(false)).find((item) => item.id === agent.id) ?? viewed;
  }

  async upgrade(agentId: string): Promise<AgentView> {
    const agent = knownAgent(agentId);
    if (agent === null) throw new DaemonError('invalid_argument', `unknown agent: ${agentId}`);
    return this.installQueue.run(() => this.upgradeNow(agent));
  }

  private async upgradeNow(agent: KnownAgent): Promise<AgentView> {
    const current = await this.detectOne(agent);
    if (!current.installed) {
      throw new DaemonError('invalid_argument', `agent is not installed: ${agent.id}`);
    }
    const latest = await this.installer.latestVersion(agent.packageName);
    if (latest === null) {
      throw new DaemonError('failed_precondition', `latest version unavailable: ${agent.id}`);
    }
    if (!isNewerVersion(latest, current.version)) {
      this.latest.set(agent.id, latest);
      return (await this.list(false)).find((item) => item.id === agent.id) ?? current;
    }
    await this.installer.install(agent.packageName);
    this.latest.set(agent.id, latest);
    this.loginProbe.invalidate(agent.id);
    const viewed = await this.detectOne(agent);
    return (await this.list(false)).find((item) => item.id === agent.id) ?? viewed;
  }

  async setDefault(agentId: string): Promise<void> {
    const agent = knownAgent(agentId);
    if (agent === null) throw new DaemonError('invalid_argument', `unknown agent: ${agentId}`);
    const viewed = await this.detectOne(agent);
    if (!viewed.installed) {
      throw new DaemonError('invalid_argument', `agent is not installed: ${agentId}`);
    }
    this.settings.set('agents.default', agentId);
  }

  clearDefault(): void {
    this.settings.delete('agents.default');
  }

  private async detectOne(agent: KnownAgent): Promise<AgentView> {
    const path = findAgentBinary(agent.binary, this.env);
    let version = '';
    if (path !== null) {
      try {
        const { stdout } = await execFileAsync(path, ['--version'], {
          timeout: 5_000,
          env: this.env,
        });
        version = extractVersion(stdout) ?? '';
      } catch {
        version = '';
      }
    }
    const loginStatus: NativeAuthStatus =
      path === null ? 'unknown' : await this.loginProbe.statusFor(agent.id);
    return {
      id: agent.id,
      name: agent.name,
      version,
      inboundProtocol: agent.inboundProtocol,
      switchMode: agent.switchMode,
      capabilities: agent.capabilities,
      installed: path !== null,
      latestVersion: '',
      executablePath: path ?? '',
      loginStatus,
      updateAvailable: false,
      default: this.defaultAgentId() === agent.id,
    };
  }
}
