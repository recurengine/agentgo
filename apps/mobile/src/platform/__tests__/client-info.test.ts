interface MockDeviceConstants {
  osVersion?: string | null;
}

const mockDeviceRef: { current: MockDeviceConstants | null } = { current: null };

jest.mock('expo', () => ({
  requireOptionalNativeModule: () => mockDeviceRef.current,
}));

import { Platform } from 'react-native';
import { DEFAULT_BUILD_VERSION } from '@agentgo/core/build-info';
import { mobileClientInfo } from '../client-info';

const sample = JSON.stringify({
  schemaVersion: 1,
  version: '2.3.4',
  commit: '32f5491d3e4a5b6c7d8e9f0a1b2c3d4e5f607182',
  commitShort: '32f5491d3e4a',
  branch: 'dev',
  buildTime: '2026-11-30T16:45:12+08:00',
  dirty: false,
});

describe('[server-request-logging/client-metadata] 移动端客户端元数据', () => {
  afterEach(() => {
    mockDeviceRef.current = null;
    delete process.env.EXPO_PUBLIC_AGENTGO_BUILD_INFO_JSON;
  });

  it('上报客户端标识、版本、OS 与 OS 版本', () => {
    mockDeviceRef.current = { osVersion: '26.2' };
    expect(mobileClientInfo()).toEqual({
      name: 'mobile',
      version: DEFAULT_BUILD_VERSION,
      os: Platform.OS,
      osVersion: '26.2',
    });
  });

  it('原生模块缺失时回退 Platform.Version', () => {
    expect(mobileClientInfo().osVersion).toBe(String(Platform.Version));
  });

  it('构建信息存在时使用构建版本', () => {
    process.env.EXPO_PUBLIC_AGENTGO_BUILD_INFO_JSON = sample;
    expect(mobileClientInfo().version).toBe('2.3.4');
  });
});
