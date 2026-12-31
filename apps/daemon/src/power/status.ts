import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEFAULT_CACHE_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 2_000;

/** 主机空闲休眠策略。 */
export type HostSleepPolicy = 'unknown' | 'never' | 'idle';

/** 主机电源状态；与 proto `daemon.GetPowerStatusReply` 对应。 */
export interface HostPowerStatus {
  platform: string;
  policy: HostSleepPolicy;
  idleSleepSeconds: number;
  inhibited: boolean;
  onBattery: boolean;
  portable: boolean;
}

/** 只读命令执行端口；测试可注入固定输出。 */
export type PowerCommandRunner = (
  file: string,
  args: readonly string[],
  timeout: number,
) => Promise<string>;

export interface PowerStatusProbeOptions {
  /** 平台标识；默认 `process.platform`。 */
  platform?: NodeJS.Platform | string;
  /** 命令 runner；默认 `execFile`。 */
  run?: PowerCommandRunner;
  /** 时钟覆盖，用于缓存测试。 */
  now?: () => number;
  /** 缓存时长；默认 5 秒。 */
  cache?: number;
  /** 单条命令超时；默认 2 秒。 */
  timeout?: number;
}

/** 无法检测时的主机电源状态。 */
export function unknownHostPowerStatus(platform: string): HostPowerStatus {
  return {
    platform,
    policy: 'unknown',
    idleSleepSeconds: 0,
    inhibited: false,
    onBattery: false,
    portable: false,
  };
}

async function runPowerCommand(
  file: string,
  args: readonly string[],
  timeout: number,
): Promise<string> {
  const { stdout } = await execFileAsync(file, [...args], {
    timeout: timeout,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

/**
 * 只读探测本机空闲休眠状态。
 *
 * macOS 读取当前电源来源的 `pmset` 设置与用户断言；Windows 读取当前电源
 * 方案的注册表交流电设置；其他平台返回未知。探测失败一律返回未知，
 * 不修改系统设置，也不要求提权。
 */
export class PowerStatusProbe {
  private readonly platform: string;
  private readonly run: PowerCommandRunner;
  private readonly now: () => number;
  private readonly cache: number;
  private readonly timeout: number;
  private cached: { at: number; status: HostPowerStatus } | null = null;
  private inFlight: Promise<HostPowerStatus> | null = null;

  constructor(options: PowerStatusProbeOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.run = options.run ?? runPowerCommand;
    this.now = options.now ?? Date.now;
    this.cache = options.cache ?? DEFAULT_CACHE_MS;
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
  }

  async status(): Promise<HostPowerStatus> {
    const now = this.now();
    if (this.cached !== null && now - this.cached.at < this.cache) {
      return this.cached.status;
    }
    if (this.inFlight !== null) return this.inFlight;
    this.inFlight = this.probe()
      .catch(() => unknownHostPowerStatus(this.platform))
      .then((status) => {
        this.cached = { at: this.now(), status };
        return status;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  private async probe(): Promise<HostPowerStatus> {
    switch (this.platform) {
      case 'darwin':
        return this.probeDarwin();
      case 'win32':
        return this.probeWindows();
      default:
        return unknownHostPowerStatus(this.platform);
    }
  }

  private async probeDarwin(): Promise<HostPowerStatus> {
    const [globalResult, battResult, assertionsResult] = await Promise.allSettled([
      this.run('pmset', ['-g'], this.timeout),
      this.run('pmset', ['-g', 'batt'], this.timeout),
      this.run('pmset', ['-g', 'assertions'], this.timeout),
    ]);
    if (globalResult.status !== 'fulfilled') {
      return unknownHostPowerStatus(this.platform);
    }
    const sleep = parsePmsetSleep(globalResult.value);
    if (sleep === null) return unknownHostPowerStatus(this.platform);
    const batt = battResult.status === 'fulfilled' ? battResult.value : '';
    const assertions =
      assertionsResult.status === 'fulfilled' ? assertionsResult.value : '';
    return {
      platform: this.platform,
      policy: sleep.policy,
      idleSleepSeconds: sleep.seconds,
      inhibited: hasUserSleepAssertion(assertions),
      onBattery: /Now drawing from 'Battery Power'/i.test(batt),
      portable: /InternalBattery/i.test(batt),
    };
  }

  private async probeWindows(): Promise<HostPowerStatus> {
    try {
      const schemeOutput = await this.run(
        'reg',
        [
          'query',
          'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes',
          '/v',
          'ActivePowerScheme',
        ],
        this.timeout,
      );
      const scheme = parseActivePowerScheme(schemeOutput);
      if (scheme === null) return unknownHostPowerStatus(this.platform);
      const key = [
        'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes',
        scheme,
        '238c9fa8-0aad-41ed-83f4-97be242c8f20',
        '29f6c1db-86da-48c5-9fdb-f2b67b1f44da',
      ].join('\\');
      const settingOutput = await this.run(
        'reg',
        ['query', key, '/v', 'ACSettingIndex'],
        this.timeout,
      );
      const seconds = parseRegistryDword(settingOutput, 'ACSettingIndex');
      if (seconds === null) return unknownHostPowerStatus(this.platform);
      return {
        platform: this.platform,
        policy: seconds === 0 ? 'never' : 'idle',
        idleSleepSeconds: seconds,
        inhibited: false,
        onBattery: false,
        portable: false,
      };
    } catch {
      return unknownHostPowerStatus(this.platform);
    }
  }
}

/** 解析 `pmset -g` 的当前电源来源空闲休眠设置（分钟）。 */
export function parsePmsetSleep(
  output: string,
): { policy: 'never' | 'idle'; seconds: number } | null {
  if (/^\s*SleepDisabled\s+1\s*$/m.test(output)) {
    return { policy: 'never', seconds: 0 };
  }
  const match = /^\s*sleep\s+(\d+)(?:\s|$)/m.exec(output);
  if (match === null) return null;
  const minutes = Number(match[1]);
  if (!Number.isSafeInteger(minutes) || minutes < 0) return null;
  return minutes === 0
    ? { policy: 'never', seconds: 0 }
    : { policy: 'idle', seconds: minutes * 60 };
}

/**
 * 判断是否存在真实用户休眠阻止。排除 `powerd` 在显示器亮着时的常驻断言；
 * 汇总计数会把它算进去，不能直接使用。
 */
export function hasUserSleepAssertion(output: string): boolean {
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*pid\s+\d+\(([^)]+)\):.*\b(?:PreventUserIdleSystemSleep|PreventSystemSleep)\b/.exec(
      line,
    );
    if (match === null) continue;
    const owner = (match[1] ?? '').trim().toLowerCase();
    if (owner === '' || owner === 'powerd') continue;
    return true;
  }
  return false;
}

/** 解析 `reg query ... /v ActivePowerScheme` 的当前方案 GUID。 */
export function parseActivePowerScheme(output: string): string | null {
  const match = /ActivePowerScheme\s+REG_SZ\s+([0-9a-fA-F-]{36})/.exec(output);
  const raw = match?.[1];
  return raw === undefined ? null : raw.toLowerCase();
}

/** 解析 `reg query` 的 REG_DWORD 值（支持十六进制与十进制）。 */
export function parseRegistryDword(
  output: string,
  valueName: string,
): number | null {
  const escaped = valueName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(
    `${escaped}\\s+REG_DWORD\\s+(0x[0-9a-fA-F]+|\\d+)`,
  ).exec(output);
  if (match === null) return null;
  const raw = match?.[1] ?? '';
  const value = /^0x/i.test(raw)
    ? Number.parseInt(raw, 16)
    : Number.parseInt(raw, 10);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
