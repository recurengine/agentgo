import { useCallback, useEffect } from 'react';
import { Pressable, Text } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { MobileRelayClient, MobileRelayOptions } from '../relay';
import {
  RelayProvider,
  useSharedRelay,
  type RelayEventHandlers,
  type RelayOptions,
} from '../relay-provider';

const relayOptions: RelayOptions = {
  serverUrl: 'http://127.0.0.1:1',
  computerId: 'c1',
  getAccessToken: async () => 'token',
  deviceId: 'd1',
  pairingKey: 'pairing-key',
};

class FakeRelay {
  options: MobileRelayOptions | null = null;
  connectError: Error | null = null;
  closed = false;
  reconnectNow = jest.fn();

  connect(): Promise<void> {
    return this.connectError === null
      ? Promise.resolve()
      : Promise.reject(this.connectError);
  }

  close(): void {
    this.closed = true;
  }

  request(): Promise<unknown> {
    return Promise.resolve({});
  }
}

const notifications: string[] = [];

function SharedProbe(): React.ReactElement {
  const shared = useSharedRelay();
  return <Text testID="shared-state">{`${String(shared?.ready)}:${shared?.error ?? ''}`}</Text>;
}

function ListenerProbe(): null {
  const shared = useSharedRelay();
  const listener = useCallback((connected: boolean, error: string | null) => {
    notifications.push(`${String(connected)}:${error ?? ''}`);
  }, []);
  const onChange = shared?.onConnectionChange;
  useEffect(() => {
    if (onChange === undefined) return undefined;
    return onChange(listener);
  }, [onChange, listener]);
  return null;
}

function DesktopStatusProbe(): React.ReactElement {
  const shared = useSharedRelay();
  return <Text testID="desktop-status">{shared?.desktopStatus ?? 'none'}</Text>;
}

function ReconnectingProbe(): React.ReactElement {
  const shared = useSharedRelay();
  return <Text testID="reconnecting-state">{String(shared?.reconnecting)}</Text>;
}

function RetryProbe(): React.ReactElement {
  const shared = useSharedRelay();
  return (
    <Pressable testID="retry-relay" onPress={() => shared?.retry()}>
      <Text>retry</Text>
    </Pressable>
  );
}

function desktopStatus(view: Awaited<ReturnType<typeof render>>): unknown {
  return view.getByTestId('desktop-status').props.children;
}


function Registrar({
  handlers,
  disposer,
}: {
  handlers: RelayEventHandlers;
  disposer: { current: (() => void) | null };
}): null {
  const shared = useSharedRelay();
  const register = shared?.registerEventHandlers;
  useEffect(() => {
    if (register === undefined) return undefined;
    const unregister = register(handlers);
    disposer.current = unregister;
    return undefined;
  }, [register, handlers, disposer]);
  return null;
}

describe('relay provider connection lifecycle', () => {
  it('[mobile-remote-access/relay-error-cleared] 重连成功后清除连接错误', async () => {
    notifications.length = 0;
    const fake = new FakeRelay();
    fake.connectError = new Error('boom');
    const createRelay = (options: MobileRelayOptions): MobileRelayClient => {
      fake.options = options;
      return fake as unknown as MobileRelayClient;
    };

    const view = await render(
      <RelayProvider options={relayOptions} createRelay={createRelay}>
        <SharedProbe />
        <ListenerProbe />
      </RelayProvider>,
    );

    await waitFor(() => {
      expect(view.getByTestId('shared-state').props.children).toBe('false:boom');
    });
    expect(notifications).toContain('false:boom');

    await act(async () => {
      fake.options?.onConnected?.();
    });

    await waitFor(() => {
      expect(view.getByTestId('shared-state').props.children).toBe('true:');
    });
    expect(notifications).toContain('true:');
    expect(notifications.at(-1)).toBe('true:');
  });

  it('[mobile-remote-access/relay-error-retry] retry 立即触发 reconnectNow', async () => {
    const fake = new FakeRelay();
    fake.connectError = new Error('relay not connected');
    const createRelay = (options: MobileRelayOptions): MobileRelayClient => {
      fake.options = options;
      return fake as unknown as MobileRelayClient;
    };

    const view = await render(
      <RelayProvider options={relayOptions} createRelay={createRelay}>
        <SharedProbe />
        <RetryProbe />
      </RelayProvider>,
    );

    await waitFor(() => {
      expect(view.getByTestId('shared-state').props.children).toBe(
        'false:relay not connected',
      );
    });

    await fireEvent.press(view.getByTestId('retry-relay'));
    expect(fake.reconnectNow).toHaveBeenCalledTimes(1);
  });
});

describe('[mobile-remote-access/relay-reconnect-connecting] 已建立连接断开的连接中过渡', () => {
  async function renderLifecycle() {
    const fake = new FakeRelay();
    const createRelay = (input: MobileRelayOptions): MobileRelayClient => {
      fake.options = input;
      return fake as unknown as MobileRelayClient;
    };
    const view = await render(
      <RelayProvider options={relayOptions} createRelay={createRelay}>
        <SharedProbe />
        <ReconnectingProbe />
      </RelayProvider>,
    );
    await waitFor(() => expect(view.getByTestId('shared-state').props.children).toBe('true:'));
    return { view, fake };
  }

  it('[mobile-remote-access/relay-reconnect-connecting] 断开先进入连接中，不立即报错', async () => {
    const { view, fake } = await renderLifecycle();
    await act(async () => {
      fake.options?.onDisconnected?.();
    });
    await waitFor(() => {
      expect(view.getByTestId('shared-state').props.children).toBe('false:');
      expect(view.getByTestId('reconnecting-state').props.children).toBe('true');
    });
  });

  it('[mobile-remote-access/relay-offline-after-retries] 连续 3 次重连失败后升级为离线错误，重连成功清除', async () => {
    const { view, fake } = await renderLifecycle();
    await act(async () => {
      fake.options?.onDisconnected?.();
    });
    await waitFor(() => expect(view.getByTestId('reconnecting-state').props.children).toBe('true'));

    for (const attempt of [1, 2, 3]) {
      await act(async () => {
        fake.options?.onReconnectAttempt?.(attempt);
      });
      expect(view.getByTestId('shared-state').props.children).toBe('false:');
      expect(view.getByTestId('reconnecting-state').props.children).toBe('true');
    }

    await act(async () => {
      fake.options?.onReconnectAttempt?.(4);
    });
    await waitFor(() => {
      expect(view.getByTestId('shared-state').props.children).toBe('false:relay disconnected');
      expect(view.getByTestId('reconnecting-state').props.children).toBe('false');
    });

    await act(async () => {
      fake.options?.onConnected?.();
    });
    await waitFor(() => {
      expect(view.getByTestId('shared-state').props.children).toBe('true:');
      expect(view.getByTestId('reconnecting-state').props.children).toBe('false');
    });
  });
});

describe('relay provider desktop status', () => {
  async function renderWithStatus(initialDesktopOnline?: boolean) {
    const fake = new FakeRelay();
    const createRelay = (input: MobileRelayOptions): MobileRelayClient => {
      fake.options = input;
      return fake as unknown as MobileRelayClient;
    };
    const view = await render(
      <RelayProvider
        options={relayOptions}
        createRelay={createRelay}
        initialDesktopOnline={initialDesktopOnline}
      >
        <DesktopStatusProbe />
      </RelayProvider>,
    );
    return { view, fake };
  }

  it('无当前电脑时显示 idle', async () => {
    const view = await render(
      <RelayProvider options={null}>
        <DesktopStatusProbe />
      </RelayProvider>,
    );
    await waitFor(() => expect(desktopStatus(view)).toBe('idle'));
  });

  it('[mobile-remote-access/desktop-offline-banner] 首个心跳前用已知在线状态播种，心跳失败后显示离线', async () => {
    const { view, fake } = await renderWithStatus(true);
    await waitFor(() => expect(desktopStatus(view)).toBe('online'));

    await act(async () => {
      fake.options?.onHeartbeatResult?.(false);
    });
    await waitFor(() => expect(desktopStatus(view)).toBe('offline'));

    await act(async () => {
      fake.options?.onDisconnected?.();
    });
    await waitFor(() => expect(desktopStatus(view)).toBe('offline'));
  });

  it('[mobile-remote-access/relay-heartbeat] 在线后断开显示连接中，心跳成功恢复在线', async () => {
    const { view, fake } = await renderWithStatus(true);
    await waitFor(() => expect(desktopStatus(view)).toBe('online'));

    await act(async () => {
      fake.options?.onDisconnected?.();
    });
    await waitFor(() => expect(desktopStatus(view)).toBe('connecting'));

    await act(async () => {
      fake.options?.onHeartbeatResult?.(true);
    });
    await waitFor(() => expect(desktopStatus(view)).toBe('online'));
  });

  it('[mobile-remote-access/relay-heartbeat-on-open] 没有已知在线状态时首个心跳前显示连接中', async () => {
    const { view } = await renderWithStatus();
    await waitFor(() => expect(desktopStatus(view)).toBe('connecting'));
  });
});

describe('relay provider event handler registration', () => {
  it('多个注册者按事件类型扇出，注销只移除本次注册且幂等', async () => {
    const fake = new FakeRelay();
    const createRelay = (options: MobileRelayOptions): MobileRelayClient => {
      fake.options = options;
      return fake as unknown as MobileRelayClient;
    };
    const handlerA: RelayEventHandlers = {
      onLiveEvent: jest.fn(),
      onSessionsChanged: jest.fn(),
    };
    const handlerB: RelayEventHandlers = {
      onLiveEvent: jest.fn(),
      onSessionEventsChanged: jest.fn(),
    };
    const disposerA: { current: (() => void) | null } = { current: null };
    const disposerB: { current: (() => void) | null } = { current: null };
    await render(
      <RelayProvider options={relayOptions} createRelay={createRelay}>
        <Registrar handlers={handlerA} disposer={disposerA} />
        <Registrar handlers={handlerB} disposer={disposerB} />
      </RelayProvider>,
    );
    await waitFor(() => {
      expect(disposerA.current).not.toBeNull();
      expect(disposerB.current).not.toBeNull();
    });

    await act(async () => {
      fake.options?.onLiveEvent?.({ sessionId: 's1' } as never);
      fake.options?.onSessionsChanged?.();
      fake.options?.onSessionEventsChanged?.({ sessionId: 's1', lastSeq: 3 });
    });
    expect(handlerA.onLiveEvent).toHaveBeenCalledTimes(1);
    expect(handlerA.onSessionsChanged).toHaveBeenCalledTimes(1);
    expect(handlerA.onSessionEventsChanged).toBeUndefined();
    expect(handlerB.onLiveEvent).toHaveBeenCalledTimes(1);
    expect(handlerB.onSessionEventsChanged).toHaveBeenCalledTimes(1);
    expect(handlerB.onSessionsChanged).toBeUndefined();

    disposerA.current?.();
    disposerA.current?.();
    await act(async () => {
      fake.options?.onLiveEvent?.({ sessionId: 's2' } as never);
      fake.options?.onSessionsChanged?.();
    });
    expect(handlerA.onLiveEvent).toHaveBeenCalledTimes(1);
    expect(handlerA.onSessionsChanged).toHaveBeenCalledTimes(1);
    expect(handlerB.onLiveEvent).toHaveBeenCalledTimes(2);

    disposerB.current?.();
    await act(async () => {
      fake.options?.onLiveEvent?.({ sessionId: 's3' } as never);
    });
    expect(handlerA.onLiveEvent).toHaveBeenCalledTimes(1);
    expect(handlerB.onLiveEvent).toHaveBeenCalledTimes(2);
  });
});
