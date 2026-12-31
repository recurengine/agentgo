import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createFakeServer,
  desktopSettings,
  loggedInCloudSession,
} from './test-utils.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('[desktop-management/no-direct-server] 桌面端不直连服务端', () => {
  it('服务端功能全部经 Daemon，renderer 不 fetch 服务端地址且不保存 token', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const fake = createFakeServer();
    const daemon = createFakeDaemon({
      server: fake,
      cloudSession: loggedInCloudSession(),
    });
    const storage = new MemoryStorage();
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    await screen.findByTestId('app');

    // 模型目录由 Daemon 云网关提供；环境/组织导航已删除。
    expect(screen.queryByTestId('nav-environments')).toBeNull();
    expect(screen.queryByTestId('nav-organizations')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-providers'));
    await waitFor(() => expect(fake.calls.getProviderPresets).toHaveBeenCalled());

    // 服务器联通检测由 Daemon 发起；保存地址只推送 Daemon。
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    await waitFor(() =>
      expect(screen.getByTestId('server-connectivity').textContent).toBe('已连接'),
    );
    fireEvent.click(screen.getByTestId('save-server-url'));
    await waitFor(() =>
      expect(daemon.client.cloud.setServerConfig).toHaveBeenCalledWith(
        'http://127.0.0.1:1',
        { savePreference: true },
      ),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    // 服务器地址与令牌都不落本地存储。
    const stored = storage.getItem('agentgo.desktop.settings');
    expect(stored).toBeNull();
  });
});
