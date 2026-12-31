import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isIPv4, pickLanIPv4, resolveLanIp } from '../../scripts/lan-ip.mjs';

function info(
  address: string,
  family: string | number = 'IPv4',
  internal = false,
): { address: string; family: string | number; internal: boolean } {
  return { address, family, internal };
}

const machineSnapshot = {
  lo0: [info('127.0.0.1', 'IPv4', true)],
  en7: [info('169.254.8.170')],
  en0: [info('192.168.10.20')],
  utun4: [info('198.18.0.1')],
  bridge100: [info('192.168.64.1')],
};

describe('[lan-ip] LAN 地址选择', () => {
  it('跳过 VPN、桥接与链接本地地址，选择物理网卡', () => {
    expect(pickLanIPv4(machineSnapshot)).toBe('192.168.10.20');
  });

  it('兼容 Node 旧版本的数值 family', () => {
    expect(
      pickLanIPv4({
        en0: [info('10.20.30.40', 4)],
      }),
    ).toBe('10.20.30.40');
  });

  it('优先 192.168 私网，其次 10/8 与 172.16/12', () => {
    expect(
      pickLanIPv4({
        eth0: [info('10.1.2.3')],
        en0: [info('192.168.0.9')],
      }),
    ).toBe('192.168.0.9');
    expect(
      pickLanIPv4({
        eth0: [info('172.20.1.2')],
      }),
    ).toBe('172.20.1.2');
  });

  it('没有可用物理网卡时回退 127.0.0.1', () => {
    expect(
      pickLanIPv4({
        utun4: [info('10.8.0.2')],
        bridge100: [info('192.168.64.1')],
        en7: [info('169.254.8.170')],
      }),
    ).toBe('127.0.0.1');
    expect(pickLanIPv4({})).toBe('127.0.0.1');
  });

  it('AGENTGO_LAN_IP 合法时优先，非法时回退自动检测', () => {
    expect(
      resolveLanIp({ env: { AGENTGO_LAN_IP: '10.20.30.40' }, interfaces: machineSnapshot }),
    ).toBe('10.20.30.40');
    expect(
      resolveLanIp({ env: { AGENTGO_LAN_IP: 'not-an-ip' }, interfaces: machineSnapshot }),
    ).toBe('192.168.10.20');
    expect(resolveLanIp({ env: { AGENTGO_LAN_IP: '127.0.0.1' }, interfaces: machineSnapshot })).toBe(
      '127.0.0.1',
    );
  });

  it('isIPv4 校验', () => {
    expect(isIPv4('192.168.10.20')).toBe(true);
    expect(isIPv4('999.1.1.1')).toBe(false);
    expect(isIPv4('192.168.1')).toBe(false);
    expect(isIPv4(undefined)).toBe(false);
  });

  it('CLI 输出合法 IPv4', () => {
    const script = fileURLToPath(new URL('../../scripts/lan-ip.mjs', import.meta.url));
    const output = execFileSync(process.execPath, [script]).toString().trim();
    expect(output).toMatch(/^(?:\d{1,3}\.){3}\d{1,3}$/);
  });
});
