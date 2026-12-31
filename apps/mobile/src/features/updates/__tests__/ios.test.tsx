import { renderHook } from '@testing-library/react-native';
import { checkForcedUpdate, checkUpdate } from '@agentgo/client/updates';
import { UpdateProvider, useAppUpdate } from '../update-context';

jest.mock('../../../build-info.js', () => ({
  getBuildInfo: () => ({ version: '1.0.0' }),
  aboutVersion: () => '1.0.0',
}));
jest.mock('@agentgo/client/updates', () => ({
  ...jest.requireActual('@agentgo/client/updates'),
  checkForcedUpdate: jest.fn(),
  checkUpdate: jest.fn(),
}));

it('[mobile-privacy/policy] iOS 即使包含升级地址也不检查或拦截启动', async () => {
  const { result } = await renderHook(() => useAppUpdate(), { wrapper: UpdateProvider });
  expect(result.current.supported).toBe(false);
  await result.current.checkNow();
  expect(checkForcedUpdate).not.toHaveBeenCalled();
  expect(checkUpdate).not.toHaveBeenCalled();
});
