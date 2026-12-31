import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * 大体积 Agent 首次安装需要下载大量依赖；冷缓存或慢网络下 5 分钟不足以完成。
 * 保留兜底超时，但放宽到 15 分钟，避免把可完成的安装误杀。
 */
export const DEFAULT_INSTALL_TIMEOUT_MS = 15 * 60_000;

export interface AgentInstaller {
  install(packageName: string): Promise<void>;
  latestVersion(packageName: string): Promise<string | null>;
}

export class NpmAgentInstaller implements AgentInstaller {
  private readonly npm: string;

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    npm?: string,
    private readonly installTimeout: number = DEFAULT_INSTALL_TIMEOUT_MS,
  ) {
    this.npm = npm ?? env.AGENTGO_AGENT_NPM ?? 'npm';
  }

  async install(packageName: string): Promise<void> {
    await execFileAsync(this.npm, ['install', '-g', `${packageName}@latest`], {
      timeout: this.installTimeout,
      env: this.env,
    });
  }

  async latestVersion(packageName: string): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync(this.npm, ['view', packageName, 'version'], {
        timeout: 60_000,
        env: this.env,
      });
      const value = stdout.trim();
      return value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }
}
