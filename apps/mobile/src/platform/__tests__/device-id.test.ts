import * as SecureStore from 'expo-secure-store';
import { loadDeviceId, resetDeviceIdCache } from '../device-id';

describe('[device-identity/mobile-stable-id] 移动安装级设备标识', () => {
  beforeEach(async () => {
    resetDeviceIdCache();
    await SecureStore.deleteItemAsync('agentgo.mobile.device-id');
  });

  it('缺少 crypto.randomUUID 时用随机字节生成 UUID v4', async () => {
    const original = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const id = await loadDeviceId();
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: original, configurable: true });
    }
  });

  it('首次生成后跨重新加载与登录状态清理保持不变', async () => {
    const first = await loadDeviceId();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    await SecureStore.deleteItemAsync('agentgo.mobile.state');
    resetDeviceIdCache();
    expect(await loadDeviceId()).toBe(first);
  });
});
