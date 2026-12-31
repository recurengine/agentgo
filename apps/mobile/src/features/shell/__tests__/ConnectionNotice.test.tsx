import { Text } from 'react-native';
import { render, act, waitFor } from '@testing-library/react-native';
import type { MobileRelayClient, MobileRelayOptions } from '../../../platform/relay';
import {
  RelayProvider,
  useSharedRelay,
  type RelayOptions,
} from '../../../platform/relay-provider';
import { ConnectionNotice } from '../ConnectionNotice';
import { usePageLoadError } from '../connection-notice-context';

const relayOptions: RelayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

class FakeRelay {
  options: MobileRelayOptions | null = null;

  connect(): Promise<void> {
    return Promise.resolve();
  }

  close(): void {}

  request(): Promise<unknown> {
    return Promise.resolve({});
  }
}

function Probe(): React.ReactElement {
  const relay = useSharedRelay();
  return (
    <Text testID="relay-probe">{`${String(relay?.ready)}:${relay?.desktopStatus ?? 'none'}`}</Text>
  );
}

async function setup(): Promise<{
  fake: FakeRelay;
  view: Awaited<ReturnType<typeof render>>;
}> {
  const fake = new FakeRelay();
  const createRelay = (options: MobileRelayOptions): MobileRelayClient => {
    fake.options = options;
    return fake as unknown as MobileRelayClient;
  };
  const view = await render(
    <RelayProvider options={relayOptions} createRelay={createRelay}>
      <Probe />
      <ConnectionNotice />
    </RelayProvider>,
  );
  return { fake, view };
}

describe('[mobile-remote-access/desktop-offline-banner] 电脑端未连接横幅', () => {
  it('socket 正常但电脑离线时展示准确提示', async () => {
    const { fake, view } = await setup();
    await waitFor(() =>
      expect(view.getByTestId('relay-probe').props.children).toBe('true:connecting'),
    );
    await act(async () => {
      fake.options?.onDesktopStatus?.(false);
    });
    await waitFor(() => {
      expect(view.getByText('电脑端未连接')).toBeTruthy();
    });
    expect(view.queryByText('无法连接到服务器')).toBeNull();
    expect(view.getByText(/电脑端 AgentGo/)).toBeTruthy();
  });

  it('电脑恢复在线后清除横幅', async () => {
    const { fake, view } = await setup();
    await waitFor(() =>
      expect(view.getByTestId('relay-probe').props.children).toBe('true:connecting'),
    );
    await act(async () => {
      fake.options?.onDesktopStatus?.(false);
    });
    await waitFor(() => expect(view.getByText('电脑端未连接')).toBeTruthy());
    await act(async () => {
      fake.options?.onDesktopStatus?.(true);
    });
    await waitFor(() => {
      expect(view.queryByText('电脑端未连接')).toBeNull();
    });
  });
});


describe('[mobile-remote-access/relay-reconnect-connecting] 连接中提示', () => {
  it('已建立连接断开显示连接中提示而不是错误横幅', async () => {
    const { fake, view } = await setup();
    await waitFor(() =>
      expect(view.getByTestId('relay-probe').props.children).toBe('true:connecting'),
    );
    await act(async () => {
      fake.options?.onDisconnected?.();
    });
    await waitFor(() => expect(view.getByTestId('app-connecting')).toBeTruthy());
    expect(view.getByText('连接中…')).toBeTruthy();
    expect(view.queryByTestId('app-error')).toBeNull();
  });

  it('[mobile-remote-access/relay-offline-after-retries] 连续重试失败后才显示错误横幅，恢复后清除', async () => {
    const { fake, view } = await setup();
    await waitFor(() =>
      expect(view.getByTestId('relay-probe').props.children).toBe('true:connecting'),
    );
    await act(async () => {
      fake.options?.onDisconnected?.();
    });
    await waitFor(() => expect(view.getByTestId('app-connecting')).toBeTruthy());

    for (const attempt of [1, 2, 3]) {
      await act(async () => {
        fake.options?.onReconnectAttempt?.(attempt);
      });
      expect(view.getByTestId('app-connecting')).toBeTruthy();
      expect(view.queryByTestId('app-error')).toBeNull();
    }

    await act(async () => {
      fake.options?.onReconnectAttempt?.(4);
    });
    await waitFor(() => expect(view.getByTestId('app-error')).toBeTruthy());
    expect(view.getByText(/无法连接到服务器/)).toBeTruthy();
    expect(view.queryByTestId('app-connecting')).toBeNull();

    await act(async () => {
      fake.options?.onConnected?.();
    });
    await waitFor(() => {
      expect(view.queryByTestId('app-error')).toBeNull();
      expect(view.queryByTestId('app-connecting')).toBeNull();
    });
  });
});

function PageLoadProbe({ error, testID }: { error: unknown; testID: string }): React.ReactElement {
  const state = usePageLoadError(error);
  return (
    <Text testID={testID}>{state.covered ? 'covered' : String(state.error)}</Text>
  );
}

describe('页面加载错误由连接横幅接管', () => {
  it('连接横幅接管连接和电脑离线加载错误', async () => {
    const fake = new FakeRelay();
    const createRelay = (options: MobileRelayOptions): MobileRelayClient => {
      fake.options = options;
      return fake as unknown as MobileRelayClient;
    };
    const view = await render(
      <RelayProvider options={relayOptions} createRelay={createRelay}>
        <ConnectionNotice appError="fetch failed">
          <PageLoadProbe error="fetch failed" testID="connection-page" />
          <PageLoadProbe error="desktop offline" testID="desktop-page" />
        </ConnectionNotice>
      </RelayProvider>,
    );
    await waitFor(() =>
      expect(view.getByTestId('connection-page').props.children).toBe('covered'),
    );
    expect(view.getByTestId('desktop-page').props.children).toBe('covered');
  });

  it('电脑离线横幅同样接管连接和电脑离线加载错误', async () => {
    const fake = new FakeRelay();
    const createRelay = (options: MobileRelayOptions): MobileRelayClient => {
      fake.options = options;
      return fake as unknown as MobileRelayClient;
    };
    const view = await render(
      <RelayProvider options={relayOptions} createRelay={createRelay}>
        <ConnectionNotice>
          <PageLoadProbe error="fetch failed" testID="connection-page" />
          <PageLoadProbe error="desktop offline" testID="desktop-page" />
        </ConnectionNotice>
      </RelayProvider>,
    );
    await act(async () => {
      fake.options?.onDesktopStatus?.(false);
    });
    await waitFor(() =>
      expect(view.getByTestId('desktop-page').props.children).toBe('covered'),
    );
    expect(view.getByTestId('connection-page').props.children).toBe('covered');
  });

  it('[mobile-workspace/error-single-banner] 横幅激活、未激活与恢复后连接类页面错误始终不在页面内渲染', async () => {
    const fake = new FakeRelay();
    const createRelay = (options: MobileRelayOptions): MobileRelayClient => {
      fake.options = options;
      return fake as unknown as MobileRelayClient;
    };
    const view = await render(
      <RelayProvider options={relayOptions} createRelay={createRelay}>
        <Probe />
        <ConnectionNotice>
          <PageLoadProbe error="fetch failed" testID="connection-page" />
          <PageLoadProbe error="desktop offline" testID="desktop-page" />
          <PageLoadProbe error="session missing" testID="other-page" />
        </ConnectionNotice>
      </RelayProvider>,
    );
    await waitFor(() =>
      expect(view.getByTestId('relay-probe').props.children).toBe('true:connecting'),
    );
    expect(view.getByTestId('connection-page').props.children).toBe('covered');
    expect(view.getByTestId('desktop-page').props.children).toBe('covered');
    expect(view.getByTestId('other-page').props.children).toBe('session missing');

    await act(async () => {
      fake.options?.onDesktopStatus?.(false);
    });
    await waitFor(() => expect(view.getByText('电脑端未连接')).toBeTruthy());
    expect(view.getByTestId('desktop-page').props.children).toBe('covered');
    expect(view.getByTestId('connection-page').props.children).toBe('covered');

    await act(async () => {
      fake.options?.onDesktopStatus?.(true);
    });
    await waitFor(() => expect(view.queryByText('电脑端未连接')).toBeNull());
    expect(view.getByTestId('desktop-page').props.children).toBe('covered');
    expect(view.getByTestId('connection-page').props.children).toBe('covered');
    expect(view.getByTestId('other-page').props.children).toBe('session missing');
  });

  it('不在全局连接横幅容器内时页面错误照常展示', async () => {
    const view = await render(
      <PageLoadProbe error="fetch failed" testID="connection-page" />,
    );
    expect(view.getByTestId('connection-page').props.children).toBe('fetch failed');
  });
});
