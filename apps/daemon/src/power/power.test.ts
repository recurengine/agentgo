import { describe, expect, it, vi } from 'vitest';
import {
  PowerStatusProbe,
  hasUserSleepAssertion,
  parseActivePowerScheme,
  parsePmsetSleep,
  parseRegistryDword,
  type PowerCommandRunner,
} from './status.js';

const MAC_GLOBAL_AC_IDLE = `System-wide power settings:
 SleepDisabled\t\t0
Currently in use:
  sleep                1
  displaysleep         10
`;

const MAC_GLOBAL_NEVER = `System-wide power settings:
 SleepDisabled\t\t0
Currently in use:
  sleep                0 (sleep prevented by powerd)
  displaysleep         10
`;

const MAC_GLOBAL_DISABLED = `System-wide power settings:
 SleepDisabled\t\t1
Currently in use:
  sleep                10
`;

const MAC_BATT_LAPTOP_AC = `Now drawing from 'AC Power'
 -InternalBattery-0 (id=23658595)\t100%; charged; 0:00 remaining present: true
`;

const MAC_ASSERTIONS_POWERD_ONLY = `Assertion status system-wide:
   PreventUserIdleSystemSleep     1
Listed by owning process:
   pid 361(powerd): [0x000322360001825f] 00:19:10 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on"
`;

const MAC_ASSERTIONS_CAFFEINATE = `Assertion status system-wide:
   PreventUserIdleSystemSleep     1
Listed by owning process:
   pid 361(powerd): [0x000322360001825f] 00:19:10 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on"
   pid 98716(caffeinate): [0x0003266100018335] 00:01:23 PreventUserIdleSystemSleep named: "caffeinate command-line tool"
`;

const WIN_SCHEME = `HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes
    ActivePowerScheme    REG_SZ    381b4222-f694-41f0-9685-ff5bb260df2e
`;

const WIN_AC_IDLE = `HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes\\381b4222-f694-41f0-9685-ff5bb260df2e\\238c9fa8-0aad-41ed-83f4-97be242c8f20\\29f6c1db-86da-48c5-9fdb-f2b67b1f44da
    ACSettingIndex    REG_DWORD    0x708
`;

const WIN_AC_NEVER = WIN_AC_IDLE.replace('0x708', '0x0');

function macRunner(
  global = MAC_GLOBAL_AC_IDLE,
  batt = MAC_BATT_LAPTOP_AC,
  assertions = MAC_ASSERTIONS_CAFFEINATE,
): PowerCommandRunner {
  return vi.fn(async (_file: string, args: readonly string[]) => {
    const key = args.join(' ');
    if (key === '-g') return global;
    if (key === '-g batt') return batt;
    if (key === '-g assertions') return assertions;
    throw new Error(`unexpected command: ${key}`);
  });
}

describe('[daemon/power-status-idle] 报告空闲休眠策略', () => {
  it('macOS 读取当前电源来源并换算为秒', async () => {
    const run = macRunner();
    const probe = new PowerStatusProbe({ platform: 'darwin', run, now: () => 0 });
    await expect(probe.status()).resolves.toEqual({
      platform: 'darwin',
      policy: 'idle',
      idleSleepSeconds: 60,
      inhibited: true,
      onBattery: false,
      portable: true,
    });
    expect(run).toHaveBeenCalledWith('pmset', ['-g'], 2000);
    expect(run).toHaveBeenCalledWith('pmset', ['-g', 'batt'], 2000);
    expect(run).toHaveBeenCalledWith('pmset', ['-g', 'assertions'], 2000);
  });

  it('Windows 读取当前方案的交流电空闲秒数', async () => {
    const run = vi.fn(async (_file: string, args: readonly string[]) =>
      args.includes('ActivePowerScheme') ? WIN_SCHEME : WIN_AC_IDLE,
    );
    const probe = new PowerStatusProbe({ platform: 'win32', run, now: () => 0 });
    await expect(probe.status()).resolves.toEqual({
      platform: 'win32',
      policy: 'idle',
      idleSleepSeconds: 1800,
      inhibited: false,
      onBattery: false,
      portable: false,
    });
  });
});

describe('[daemon/power-status-never] 报告不会自动休眠', () => {
  it('macOS sleep 0 视为不会自动休眠', async () => {
    const probe = new PowerStatusProbe({
      platform: 'darwin',
      run: macRunner(MAC_GLOBAL_NEVER),
      now: () => 0,
    });
    const status = await probe.status();
    expect(status.policy).toBe('never');
    expect(status.idleSleepSeconds).toBe(0);
  });

  it('macOS SleepDisabled 1 视为不会自动休眠', async () => {
    const probe = new PowerStatusProbe({
      platform: 'darwin',
      run: macRunner(MAC_GLOBAL_DISABLED),
      now: () => 0,
    });
    const status = await probe.status();
    expect(status.policy).toBe('never');
  });

  it('Windows ACSettingIndex 0 视为不会自动休眠', async () => {
    const run = vi.fn(async (_file: string, args: readonly string[]) =>
      args.includes('ActivePowerScheme') ? WIN_SCHEME : WIN_AC_NEVER,
    );
    const probe = new PowerStatusProbe({ platform: 'win32', run, now: () => 0 });
    await expect(probe.status()).resolves.toMatchObject({ policy: 'never' });
  });
});

describe('[daemon/power-status-inhibited] 区分系统显示断言与真实阻止', () => {
  it('仅 powerd 的显示断言不判为阻止', () => {
    expect(hasUserSleepAssertion(MAC_ASSERTIONS_POWERD_ONLY)).toBe(false);
  });

  it('caffeinate 或 Electron 的断言判为阻止', () => {
    expect(hasUserSleepAssertion(MAC_ASSERTIONS_CAFFEINATE)).toBe(true);
    expect(
      hasUserSleepAssertion(
        '   pid 4242(agentgo): [0x1] 00:01:00 PreventUserIdleSystemSleep named: "Electron"',
      ),
    ).toBe(true);
  });

  it('探测结果反映真实阻止', async () => {
    const probe = new PowerStatusProbe({
      platform: 'darwin',
      run: macRunner(MAC_GLOBAL_AC_IDLE, MAC_BATT_LAPTOP_AC, MAC_ASSERTIONS_POWERD_ONLY),
      now: () => 0,
    });
    await expect(probe.status()).resolves.toMatchObject({ inhibited: false });
  });
});

describe('[daemon/power-status-unknown] 无法检测时返回未知', () => {
  it('命令失败返回未知且不抛错', async () => {
    const probe = new PowerStatusProbe({
      platform: 'darwin',
      run: vi.fn(async () => {
        throw new Error('pmset failed');
      }),
      now: () => 0,
    });
    await expect(probe.status()).resolves.toEqual({
      platform: 'darwin',
      policy: 'unknown',
      idleSleepSeconds: 0,
      inhibited: false,
      onBattery: false,
      portable: false,
    });
  });

  it('Linux 返回未知且不执行命令', async () => {
    const run = vi.fn(async () => '');
    const probe = new PowerStatusProbe({ platform: 'linux', run, now: () => 0 });
    await expect(probe.status()).resolves.toMatchObject({ policy: 'unknown' });
    expect(run).not.toHaveBeenCalled();
  });

  it('无法解析的 pmset 输出视为未知', async () => {
    const probe = new PowerStatusProbe({
      platform: 'darwin',
      run: macRunner('unexpected output'),
      now: () => 0,
    });
    await expect(probe.status()).resolves.toMatchObject({ policy: 'unknown' });
  });
});

describe('[daemon/power-status-readonly] 检测只读', () => {
  it('只执行查询命令，不含修改设置或提权参数', async () => {
    const run = macRunner();
    const probe = new PowerStatusProbe({ platform: 'darwin', run, now: () => 0 });
    await probe.status();
    for (const call of vi.mocked(run).mock.calls) {
      const [file, args] = call;
      expect(file).toBe('pmset');
      expect(args).not.toContain('-a');
      expect(args).not.toContain('disablesleep');
      expect(args.join(' ')).not.toContain('sudo');
    }
  });
});

describe('电源状态缓存与并发', () => {
  it('缓存有效期内不重复执行命令', async () => {
    let now = 1_000;
    const run = macRunner();
    const probe = new PowerStatusProbe({
      platform: 'darwin',
      run,
      now: () => now,
      cache: 5_000,
    });
    await probe.status();
    await probe.status();
    expect(run).toHaveBeenCalledTimes(3);
    now += 5_001;
    await probe.status();
    expect(run).toHaveBeenCalledTimes(6);
  });

  it('并发调用共享同一探测', async () => {
    let resolveGlobal!: (value: string) => void;
    const pending = new Promise<string>((resolve) => {
      resolveGlobal = resolve;
    });
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args.join(' ') === '-g') return pending;
      if (args.join(' ') === '-g batt') return MAC_BATT_LAPTOP_AC;
      return MAC_ASSERTIONS_POWERD_ONLY;
    });
    const probe = new PowerStatusProbe({ platform: 'darwin', run, now: () => 0 });
    const first = probe.status();
    const second = probe.status();
    resolveGlobal(MAC_GLOBAL_AC_IDLE);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(run).toHaveBeenCalledTimes(3);
  });
});

describe('解析器边界', () => {
  it('解析 sleep 行尾括注与 SleepDisabled', () => {
    expect(parsePmsetSleep('  sleep                0 (sleep prevented by powerd)')).toEqual({
      policy: 'never',
      seconds: 0,
    });
    expect(parsePmsetSleep('  sleep                15')).toEqual({
      policy: 'idle',
      seconds: 900,
    });
    expect(parsePmsetSleep('SleepDisabled\t\t1')).toEqual({
      policy: 'never',
      seconds: 0,
    });
    expect(parsePmsetSleep('nothing here')).toBeNull();
  });

  it('解析 Windows GUID 与十六进制/十进制 DWORD', () => {
    expect(parseActivePowerScheme(WIN_SCHEME)).toBe(
      '381b4222-f694-41f0-9685-ff5bb260df2e',
    );
    expect(parseActivePowerScheme('no scheme')).toBeNull();
    expect(parseRegistryDword(WIN_AC_IDLE, 'ACSettingIndex')).toBe(1800);
    expect(
      parseRegistryDword('    ACSettingIndex    REG_DWORD    0x0', 'ACSettingIndex'),
    ).toBe(0);
    expect(
      parseRegistryDword('    ACSettingIndex    REG_DWORD    600', 'ACSettingIndex'),
    ).toBe(600);
    expect(parseRegistryDword('missing', 'ACSettingIndex')).toBeNull();
  });
});
