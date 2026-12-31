import { afterEach, describe, expect, it } from 'vitest';
import { HostSleepPolicy } from '@agentgo/proto/daemon';
import { PowerStatusProbe, type PowerCommandRunner } from '../power/index.js';
import { startTestDaemon, type TestDaemon } from '../testing/daemon.js';

const daemons: TestDaemon[] = [];

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((daemon) => daemon.cleanup()));
});

function darwinRunner(): PowerCommandRunner {
  return async (_file: string, args: readonly string[]) => {
    const key = args.join(' ');
    if (key === '-g') return 'Currently in use:\n  sleep                10\n';
    if (key === '-g batt') return "Now drawing from 'AC Power'\n  -InternalBattery-0\n";
    if (key === '-g assertions') {
      return '   pid 42(agentgo): [0x1] 00:01:00 PreventUserIdleSystemSleep named: "Electron"';
    }
    throw new Error(`unexpected command: ${key}`);
  };
}

function probe(): PowerStatusProbe {
  return new PowerStatusProbe({
    platform: 'darwin',
    run: darwinRunner(),
    now: () => 0,
  });
}

describe('[daemon/power-status-unknown] 电源状态 RPC 如实返回', () => {
  it('Connect RPC 返回探针状态', async () => {
    const daemon = await startTestDaemon({ scenario: 'happy', powerProbe: probe() });
    daemons.push(daemon);
    await expect(daemon.client.getPowerStatus({})).resolves.toMatchObject({
      platform: 'darwin',
      policy: HostSleepPolicy.IDLE,
      idleSleepSeconds: 600,
      inhibited: true,
      onBattery: false,
      portable: true,
    });
  });

  it('探测失败时返回未知', async () => {
    const failing = new PowerStatusProbe({
      platform: 'darwin',
      run: async () => {
        throw new Error('pmset failed');
      },
      now: () => 0,
    });
    const daemon = await startTestDaemon({ scenario: 'happy', powerProbe: failing });
    daemons.push(daemon);
    const reply = await daemon.client.getPowerStatus({});
    expect(reply.policy).toBe(HostSleepPolicy.UNSPECIFIED);
    expect(reply.platform).toBe('darwin');
  });
});
