import { Platform, Text } from 'react-native';
import { act, render, waitFor } from '@testing-library/react-native';

const mockCheckForcedUpdate = jest.fn();

jest.mock('@agentgo/client/updates', () => ({
  ...jest.requireActual('@agentgo/client/updates'),
  checkForcedUpdate: (...args: unknown[]) => mockCheckForcedUpdate(...args),
  checkUpdate: jest.fn(async () => ({ updateAvailable: false, latest: null })),
}));

jest.mock('../../../build-info.js', () => ({
  getBuildInfo: () => ({ version: '0.1.0' }),
  aboutVersion: () => '0.1.0',
}));

import { UpdateProvider } from '../update-context';

describe('mobile update provider profile', () => {
  const originalOS = Platform.OS;
  beforeAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  });
  afterAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  });
  beforeEach(() => {
    mockCheckForcedUpdate.mockReset();
    mockCheckForcedUpdate.mockResolvedValue({ required: false, latest: null });
  });

  it('启动后先渲染内容，再异步执行强制升级检查', async () => {
    jest.useFakeTimers();
    try {
      const view = await render(
        <UpdateProvider
          serverUrl="https://api.example.com"
          installId="device-1"
          computerIds={['11', '22']}
        >
          <Text>content</Text>
        </UpdateProvider>,
      );
      expect(view.getByText('content')).toBeTruthy();
      expect(mockCheckForcedUpdate).not.toHaveBeenCalled();
      await act(async () => {
        jest.advanceTimersByTime(0);
      });
      expect(mockCheckForcedUpdate).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
    const options = mockCheckForcedUpdate.mock.calls[0]?.[0] as {
      baseUrl: string;
      platform: string;
      profile?: { installId: string; os: string; osVersion: string; computerIds?: string[] };
    };
    expect(options.baseUrl).toBe('https://api.example.com');
    expect(options.platform).toBe('android');
    expect(options.profile).toMatchObject({
      installId: 'device-1',
      os: 'android',
      computerIds: ['11', '22'],
    });
    expect(options.profile?.osVersion.length).toBeGreaterThan(0);
  });

  it('没有配对电脑时仍传空列表', async () => {
    await render(
      <UpdateProvider serverUrl="https://api.example.com" installId="device-1" computerIds={[]}>
        <Text>content</Text>
      </UpdateProvider>,
    );
    await waitFor(() => expect(mockCheckForcedUpdate).toHaveBeenCalledTimes(1));
    const options = mockCheckForcedUpdate.mock.calls[0]?.[0] as {
      profile?: { computerIds?: string[] };
    };
    expect(options.profile?.computerIds).toEqual([]);
  });

  it('未配置服务器地址时不检查，地址就绪后使用该地址检查', async () => {
    const view = await render(
      <UpdateProvider installId="device-1" computerIds={[]}>
        <Text>content</Text>
      </UpdateProvider>,
    );
    expect(mockCheckForcedUpdate).not.toHaveBeenCalled();
    await view.rerender(
      <UpdateProvider
        serverUrl="https://server.example.com"
        installId="device-1"
        computerIds={[]}
      >
        <Text>content</Text>
      </UpdateProvider>,
    );
    await waitFor(() => expect(mockCheckForcedUpdate).toHaveBeenCalledTimes(1));
    const options = mockCheckForcedUpdate.mock.calls[0]?.[0] as { baseUrl: string };
    expect(options.baseUrl).toBe('https://server.example.com');
  });
});
