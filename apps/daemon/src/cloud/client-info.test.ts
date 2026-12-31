import { describe, expect, it } from 'vitest';
import { DAEMON_VERSION } from '../version.js';
import { daemonClientInfo } from './client-info.js';

describe('[server-request-logging/client-metadata] Daemon 客户端元数据', () => {
  it('上报 daemon 标识、版本与注入的 OS', () => {
    expect(daemonClientInfo('darwin', '25.2.0')).toEqual({
      name: 'daemon',
      version: DAEMON_VERSION,
      os: 'darwin',
      osVersion: '25.2.0',
    });
  });

  it('默认使用当前平台与 OS release', () => {
    const info = daemonClientInfo();
    expect(info.os).toBe(process.platform);
    expect(info.osVersion.length).toBeGreaterThan(0);
  });
});
