interface MockDeviceConstants {
  modelName?: string | null;
  deviceName?: string | null;
  osVersion?: string | null;
}

const mockDeviceRef: { current: MockDeviceConstants | null } = { current: null };

jest.mock('expo', () => ({
  requireOptionalNativeModule: () => mockDeviceRef.current,
}));

import { Platform } from 'react-native';
import { mobileDeviceLabel } from '../platform/device-label';

describe('[mobile-remote-access/pairing-device-name] 设备名称', () => {
  beforeEach(() => {
    mockDeviceRef.current = null;
  });

  it('由机型与系统版本组成', () => {
    mockDeviceRef.current = {
      modelName: 'iPhone 17 Pro',
      deviceName: 'Test iPhone',
      osVersion: '26.2',
    };
    expect(mobileDeviceLabel()).toBe('iPhone 17 Pro · iOS 26.2');
  });

  it('原生模块缺失时回退为平台与系统版本', () => {
    const label = mobileDeviceLabel();
    expect(label).toMatch(/^iPhone · iOS /);
    expect(label).toContain(String(Platform.Version));
  });
});
