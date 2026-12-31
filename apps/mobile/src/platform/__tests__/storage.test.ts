import * as SecureStore from 'expo-secure-store';
import { clearState, loadState, newState, saveState } from '../storage';

describe('mobile secure storage', () => {
  it('保存与恢复账号、令牌与电脑', async () => {
    const state = newState('http://10.0.2.2:8080');
    state.accessToken = 'access';
    state.refreshToken = 'refresh';
    state.accessExpiresAt = 1_000;
    state.refreshExpiresAt = 2_000;
    state.email = 'me@example.com';
    state.name = 'Me';
    state.computers = [{ id: 'c1', name: 'Desktop', pairingKey: 'pk' }];
    state.activeComputerId = 'c1';
    state.theme = 'dark';
    await saveState(state);
    expect(await loadState()).toEqual(state);
    await clearState();
    expect(await loadState()).toBeNull();
  });

  it('旧状态缺省跟随系统主题', async () => {
    await SecureStore.setItemAsync(
      'agentgo.mobile.state',
      JSON.stringify({
        deviceId: 'd1',
      }),
    );
    expect((await loadState())?.theme).toBe('system');
    expect((await loadState())?.name).toBeNull();
    expect((await loadState())?.accessToken).toBeNull();
    expect((await loadState())?.refreshToken).toBeNull();
  });

  it('旧单令牌状态视为未登录', async () => {
    await SecureStore.setItemAsync(
      'agentgo.mobile.state',
      JSON.stringify({
        token: 'legacy-token',
        deviceId: 'd1',
      }),
    );
    const loaded = await loadState();
    expect(loaded?.accessToken).toBeNull();
    expect(loaded?.refreshToken).toBeNull();
    expect(loaded?.accessExpiresAt).toBe(0);
  });

  it('缺少配对密钥的旧电脑不会被恢复', async () => {
    await SecureStore.setItemAsync(
      'agentgo.mobile.state',
      JSON.stringify({
        deviceId: 'd1',
        accessToken: 'access',
        refreshToken: 'refresh',
        computers: [
          { id: 'c1', name: 'Desktop', publicKey: 'legacy-pk' },
          { id: 'c2', name: 'Desktop 2', pairingKey: 'pairing-key' },
        ],
        activeComputerId: 'c1',
      }),
    );
    const loaded = await loadState();
    expect(loaded?.computers).toEqual([
      { id: 'c2', name: 'Desktop 2', pairingKey: 'pairing-key' },
    ]);
    expect(loaded?.activeComputerId).toBeUndefined();
  });

  it('损坏数据回退为空', async () => {
    await SecureStore.setItemAsync('agentgo.mobile.state', '{not-json');
    expect(await loadState()).toBeNull();
  });
});

describe('mobile tool call blocks preference', () => {
  it('[mobile-workspace/settings-tool-blocks] 默认关闭并持久化', async () => {
    expect(newState().showToolCallBlocks).toBe(false);
    const state = newState();
    state.showToolCallBlocks = true;
    await saveState(state);
    expect((await loadState())?.showToolCallBlocks).toBe(true);
    await clearState();
  });

  it('旧状态缺少字段时保持关闭', async () => {
    await SecureStore.setItemAsync(
      'agentgo.mobile.state',
      JSON.stringify({ deviceId: 'd1' }),
    );
    expect((await loadState())?.showToolCallBlocks).toBe(false);
  });
});

describe('mobile preview cache limit', () => {
  it('默认 2 GiB，并持久化用户选择', async () => {
    expect(newState().previewCacheMaxBytes).toBe(2 * 1024 ** 3);
    await SecureStore.setItemAsync(
      'agentgo.mobile.state',
      JSON.stringify({ deviceId: 'd1', previewCacheMaxBytes: 512 * 1024 ** 2 }),
    );
    expect((await loadState())?.previewCacheMaxBytes).toBe(512 * 1024 ** 2);

    const state = newState();
    state.previewCacheMaxBytes = 1024 ** 3;
    await saveState(state);
    expect((await loadState())?.previewCacheMaxBytes).toBe(1024 ** 3);
    await clearState();
  });

  it('非法值回退默认 2 GiB', async () => {
    await SecureStore.setItemAsync(
      'agentgo.mobile.state',
      JSON.stringify({ deviceId: 'd1', previewCacheMaxBytes: -1 }),
    );
    expect((await loadState())?.previewCacheMaxBytes).toBe(2 * 1024 ** 3);
  });
});
