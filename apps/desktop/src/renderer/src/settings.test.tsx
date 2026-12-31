import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonCloudSession } from '@agentgo/client/daemon';
import { HostSleepPolicy } from '@agentgo/proto/daemon';
import { LoginStatus } from '@agentgo/proto/server';
import manifest from '../../../package.json';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createFakeServer,
  desktopSettings,
  fakeAgent,
  loggedInCloudSession,
} from './test-utils.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  globalThis.localStorage?.clear();
});

const ENCODED_PAIRING_KEY = `${'A'.repeat(43)}%3D`;
const LOGIN_PAYLOAD = `agentgo://login?server=http%3A%2F%2F127.0.0.1%3A1&credential=credential-1&key=${ENCODED_PAIRING_KEY}`;

function stubAgentgoBridge(overrides: {
  setKeepAwake?: (...args: [boolean]) => Promise<boolean>;
  openPowerSettings?: () => Promise<boolean>;
} = {}) {
  const setKeepAwake = overrides.setKeepAwake ?? vi.fn(async () => true);
  const openPowerSettings = overrides.openPowerSettings ?? vi.fn(async () => true);
  vi.stubGlobal('agentgo', {
    getDaemonEndpoint: vi.fn(async () => ({ port: 1, token: 'test' })),
    pickDirectory: vi.fn(async () => null),
    setKeepAwake,
    openPowerSettings,
    reportTrayStatus: vi.fn(),
    windowControl: {
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      close: vi.fn(),
    },
  });
  return { setKeepAwake, openPowerSettings };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('[desktop-management/settings] 设置页', () => {
  it('展示通用、账户、服务器、移动端访问、存储与关于；未登录不生成登录凭证也不关闭中继', async () => {
    const daemon = createFakeDaemon();
    const storage = new MemoryStorage();
    const checkHealth = vi.mocked(daemon.client.cloud.checkServerHealth);
    checkHealth.mockResolvedValue({ online: true, latency: 5 });
    render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} storage={storage} />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    expect(await screen.findByTestId('settings-page')).toBeTruthy();
    fireEvent.click(screen.getByTestId('settings-nav-about'));
    expect(screen.getByText(`agentgo desktop ${manifest.version}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    expect((screen.getByTestId('server-url-input') as HTMLInputElement).value).toBe(
      'http://127.0.0.1:1',
    );
    expect(screen.getByText('未登录')).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByTestId('server-connectivity') as HTMLElement).textContent).toBe(
        '已连接',
      ),
    );
    checkHealth.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByTestId('check-server'));
    await waitFor(() =>
      expect((screen.getByTestId('server-connectivity') as HTMLElement).textContent).toBe(
        '无法连接',
      ),
    );
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    expect(screen.getByText('登录后可用')).toBeTruthy();
    expect(screen.queryByTestId('login-qr')).toBeNull();
    expect(screen.queryByTestId('login-credential')).toBeNull();
    expect(daemon.calls.setMobileRelay).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-nav-storage')).toBeTruthy();
  });

  it('[desktop-management/settings-tool-blocks] 显示工具调用块开关默认关闭并持久化', async () => {
    const daemon = createFakeDaemon();
    const storage = new MemoryStorage();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings({ showToolCallBlocks: false })}
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    const toggle = (await screen.findByTestId(
      'show-tool-call-blocks-toggle',
    )) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByText('显示工具调用块')).toBeTruthy();
    expect(screen.getByText(/读\/搜索始终折叠为摘要/)).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')
          .showToolCallBlocks,
      ).toBe(true),
    );
    expect(
      (screen.getByTestId('show-tool-call-blocks-toggle') as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('默认 Agent 与模型读写 Daemon 且不写本地', async () => {
    const daemon = createFakeDaemon();
    const storage = new MemoryStorage();
    render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} storage={storage} />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    const agentSelect = await screen.findByTestId('default-agent-select');
    await waitFor(() => expect(agentSelect.querySelectorAll('option').length).toBeGreaterThan(1));
    fireEvent.change(agentSelect, { target: { value: 'fake-agent' } });
    await waitFor(() =>
      expect(daemon.calls.setDefaultAgent).toHaveBeenCalledWith({
        agentId: 'fake-agent',
      }),
    );
    await waitFor(() =>
      expect((agentSelect as HTMLSelectElement).value).toBe('fake-agent'),
    );
    expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).not.toHaveProperty(
      'defaultAgentId',
    );

    const modelSelect = screen.getByTestId('default-model-select');
    await waitFor(() => expect(modelSelect.querySelectorAll('option').length).toBeGreaterThan(1));
    fireEvent.change(modelSelect, { target: { value: 'fake/two' } });
    await waitFor(() =>
      expect(daemon.calls.setDefaultModel).toHaveBeenCalledWith(
        expect.objectContaining({
          model: expect.objectContaining({ providerId: 'fake', modelId: 'two' }),
        }),
      ),
    );
    await waitFor(() =>
      expect((modelSelect as HTMLSelectElement).value).toBe('fake/two'),
    );
    expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).not.toHaveProperty(
      'defaultModel',
    );
  });

  it('默认模型显示供应商名，配置模型当前不可选时保留占位', async () => {
    const daemon = createFakeDaemon({
      defaultModel: {
        model: { providerId: 'removed', modelId: 'model' },
        effort: 2,
      },
    });
    const storage = new MemoryStorage();
    render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} storage={storage} />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    const modelSelect = (await screen.findByTestId(
      'default-model-select',
    )) as HTMLSelectElement;
    await waitFor(() => expect(modelSelect.textContent).toContain('Fake · one'));
    expect(modelSelect.textContent).toContain('removed/model（当前不可选）');
    expect(modelSelect.value).toBe('removed/model');
  });

  it('开启手机接入生成登录凭证，撤销设备需二次确认', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    fireEvent.click(await screen.findByTestId('mobile-access-toggle'));
    await waitFor(() =>
      expect(daemon.calls.setMobileRelay).toHaveBeenCalledWith({ enabled: true }),
    );
    expect((await screen.findByTestId('paired-device-phone-1')).textContent).toContain('Pixel');
    expect(fake.calls.createLoginCredential).toHaveBeenCalledWith({ computerId: 1n });
    expect(await screen.findByTestId('login-qr')).toBeTruthy();
    expect((await screen.findByTestId('login-credential')).textContent).toContain(LOGIN_PAYLOAD);
    expect(await screen.findByTestId('login-credential-expiry')).toBeTruthy();
    expect((await screen.findByTestId('mobile-access-status')).textContent).toContain('在线');

    fireEvent.click(screen.getByTestId('revoke-mobile-device-phone-1'));
    expect(fake.calls.revokePairing).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cancel-revoke-mobile-device'));
    expect(fake.calls.revokePairing).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('revoke-mobile-device-phone-1'));
    fireEvent.click(screen.getByTestId('confirm-revoke-mobile-device'));
    await waitFor(() =>
      expect(fake.calls.revokePairing).toHaveBeenCalledWith({
        computerId: 1n,
        deviceId: 'phone-1',
      }),
    );
  });

  it('恢复已开启的手机接入时重新生成登录凭证与设备列表', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    expect((await screen.findByTestId('login-credential')).textContent).toContain(
      'credential=credential-1',
    );
    expect(await screen.findByTestId('login-qr')).toBeTruthy();
    expect(await screen.findByTestId('paired-device-phone-1')).toBeTruthy();
    expect((await screen.findByTestId('mobile-access-status')).textContent).toContain('在线');
  });

  it('[desktop-management/mobile-relay-status-refresh] 设置页轮询中继状态并随连接变化刷新', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: false, authLost: false });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    await waitFor(() =>
      expect((screen.getByTestId('mobile-access-status') as HTMLElement).textContent).toContain(
        '连接中',
      ),
    );

    daemon.setMobileRelayState({ enabled: true, connected: true });
    await waitFor(
      () =>
        expect(
          (screen.getByTestId('mobile-access-status') as HTMLElement).textContent,
        ).toContain('在线'),
      { timeout: 4_000 },
    );

    daemon.setMobileRelayState({ enabled: true, connected: false });
    await waitFor(
      () =>
        expect(
          (screen.getByTestId('mobile-access-status') as HTMLElement).textContent,
        ).toContain('连接中'),
      { timeout: 4_000 },
    );
  });

  it('[desktop-management/mobile-access-paired-devices-live] 设置页保持打开时新配对设备自动出现', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    let devices = [
      {
        id: 'pair-1',
        computerId: 1n,
        deviceId: 'phone-1',
        deviceName: 'Pixel 8 · Android 15',
        pairedAt: 1n,
      },
    ];
    fake.calls.listPairedDevices.mockImplementation(async () => ({ devices }));
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    expect(await screen.findByTestId('paired-device-phone-1')).toBeTruthy();
    expect(screen.queryByTestId('paired-device-phone-2')).toBeNull();

    devices = [
      ...devices,
      {
        id: 'pair-2',
        computerId: 1n,
        deviceId: 'phone-2',
        deviceName: 'iPhone 17 Pro · iOS 26.2',
        pairedAt: 2n,
      },
    ];
    await waitFor(
      () => expect(screen.getByTestId('paired-device-phone-2')).toBeTruthy(),
      { timeout: 4_000 },
    );
    expect(screen.getAllByTestId(/^paired-device-/)).toHaveLength(2);
  });

  it('[desktop-management/mobile-access-device-identity] 设备行展示名称与唯一 ID 尾段', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    fake.calls.listPairedDevices.mockImplementation(async () => ({
      devices: [
        {
          id: 'pair-1',
          computerId: 1n,
          deviceId: 'device-1765788000000-aaaa1111',
          deviceName: 'iPhone 17 Pro · iOS 26.2',
          pairedAt: 1n,
        },
        {
          id: 'pair-2',
          computerId: 1n,
          deviceId: 'device-1765788000000-bbbb2222',
          deviceName: 'Pixel 8 · Android 15',
          pairedAt: 2n,
        },
      ],
    }));
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));

    const first = await screen.findByTestId('paired-device-device-1765788000000-aaaa1111');
    expect(first.textContent).toContain('iPhone 17 Pro · iOS 26.2');
    expect(first.textContent).toContain('#aaaa1111');
    expect(first.textContent).not.toContain('device-1…');
    expect(screen.getByTitle('device-1765788000000-aaaa1111')).toBeTruthy();

    const second = screen.getByTestId('paired-device-device-1765788000000-bbbb2222');
    expect(second.textContent).toContain('Pixel 8 · Android 15');
    expect(second.textContent).toContain('#bbbb2222');
  });

  it('手机接入认证失败时在云会话已登录下重新开启', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: false, authLost: true });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    await waitFor(() =>
      expect(daemon.calls.setMobileRelay).toHaveBeenCalledWith({ enabled: true }),
    );
    await waitFor(() =>
      expect((screen.getByTestId('mobile-access-status') as HTMLElement).textContent).toContain(
        '在线',
      ),
    );
    expect(await screen.findByTestId('login-qr')).toBeTruthy();
  });

  it('复制登录凭证并在刷新后生成新凭证', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    fireEvent.click(await screen.findByTestId('mobile-access-toggle'));
    const credential = await screen.findByTestId('login-credential');
    expect(credential.textContent).toContain(LOGIN_PAYLOAD);
    fireEvent.click(screen.getByTestId('copy-login-credential'));
    expect(writeText).toHaveBeenCalledWith(LOGIN_PAYLOAD);

    fake.calls.createLoginCredential.mockResolvedValueOnce({
      credential: 'credential-2',
      expiresAt: BigInt(Date.now() + 300_000),
    });
    fireEvent.click(screen.getByTestId('refresh-login-credential'));
    await waitFor(() =>
      expect(screen.getByTestId('login-credential').textContent).toContain(
        'credential=credential-2',
      ),
    );
    expect(fake.calls.createLoginCredential).toHaveBeenCalledTimes(2);
  });

  it('生成永久凭证后禁用刷新，撤销后恢复一次性二维码', async () => {
    const fake = createFakeServer();
    fake.calls.createLoginCredential.mockImplementation(async (request: { permanent?: boolean }) =>
      request.permanent === true
        ? { credential: 'permanent-credential', expiresAt: 0n }
        : { credential: 'credential-1', expiresAt: BigInt(Date.now() + 300_000) },
    );
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    fireEvent.click(await screen.findByTestId('mobile-access-toggle'));
    expect((await screen.findByTestId('toggle-permanent-credential')).textContent).toContain(
      '生成永久凭证',
    );
    expect(await screen.findByTestId('login-credential-expiry')).toBeTruthy();

    fireEvent.click(screen.getByTestId('toggle-permanent-credential'));
    await waitFor(() =>
      expect(fake.calls.createLoginCredential).toHaveBeenCalledWith({
        computerId: 1n,
        permanent: true,
      }),
    );
    expect(await screen.findByTestId('login-credential-permanent')).toBeTruthy();
    expect(screen.queryByTestId('login-credential-expiry')).toBeNull();
    expect((screen.getByTestId('login-credential').textContent)).toContain(
      'credential=permanent-credential',
    );
    expect((screen.getByTestId('refresh-login-credential') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('toggle-permanent-credential').textContent)).toContain(
      '撤销永久凭证',
    );

    fake.calls.createLoginCredential.mockResolvedValueOnce({
      credential: 'credential-after-revoke',
      expiresAt: BigInt(Date.now() + 300_000),
    });
    fireEvent.click(screen.getByTestId('toggle-permanent-credential'));
    await waitFor(() =>
      expect(fake.calls.revokeLoginCredential).toHaveBeenCalledWith({ computerId: 1n }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('login-credential').textContent).toContain(
        'credential=credential-after-revoke',
      ),
    );
    expect((screen.getByTestId('toggle-permanent-credential').textContent)).toContain(
      '生成永久凭证',
    );
    expect((screen.getByTestId('refresh-login-credential') as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(await screen.findByTestId('login-credential-expiry')).toBeTruthy();
  });

  it('重启后从本机恢复永久二维码，不重新生成一次性凭证', async () => {
    const fake = createFakeServer();
    fake.calls.createLoginCredential.mockImplementation(async (request: { permanent?: boolean }) =>
      request.permanent === true
        ? { credential: 'permanent-credential', expiresAt: 0n }
        : { credential: 'credential-1', expiresAt: BigInt(Date.now() + 300_000) },
    );
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    const first = render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    fireEvent.click(await screen.findByTestId('mobile-access-toggle'));
    fireEvent.click(await screen.findByTestId('toggle-permanent-credential'));
    await screen.findByTestId('login-credential-permanent');
    first.unmount();

    const restored = createFakeServer();
    restored.calls.listPairedDevices.mockResolvedValue({
      hasPermanentCredential: true,
      devices: [],
    });
    const restoredDaemon = createFakeDaemon({
      server: restored,
      cloudSession: loggedInCloudSession(),
    });
    restoredDaemon.setMobileRelayState({ enabled: true, connected: true });
    render(
      <App
        daemonClient={restoredDaemon.client}
        createServer={() => restored.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    await waitFor(() =>
      expect(screen.getByTestId('login-credential').textContent).toContain(
        'credential=permanent-credential',
      ),
    );
    expect(await screen.findByTestId('login-credential-permanent')).toBeTruthy();
    expect(restored.calls.createLoginCredential).not.toHaveBeenCalled();
  });

  it('重置配对密钥需确认，并用新密钥刷新登录凭证', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    fireEvent.click(await screen.findByTestId('mobile-access-toggle'));
    await screen.findByTestId('login-credential');

    fireEvent.click(screen.getByTestId('reset-pairing-key'));
    expect(vi.mocked(daemon.client.resetMobilePairingKey)).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('reset-pairing-key-confirm'));

    await waitFor(() => expect(vi.mocked(daemon.client.resetMobilePairingKey)).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('login-credential').textContent).toContain(
        `key=${'B'.repeat(43)}%3D`,
      ),
    );
    expect((await screen.findByTestId('mobile-access-notice')).textContent).toContain('重新扫码');
  });
});

describe('[desktop-management/mobile-login] 移动端访问需登录', () => {
  it('未登录显示去登录入口，点击后仅切换到账户分组', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));

    expect(screen.getByText('手机接入')).toBeTruthy();
    expect(screen.getByText('登录后可用')).toBeTruthy();
    expect(screen.queryByText('未登录')).toBeNull();
    expect(screen.queryByTestId('login-qr')).toBeNull();

    const goLogin = screen.getByTestId('mobile-go-login');
    expect(goLogin.textContent).toBe('去登录');
    expect(goLogin.className).toContain('btn-primary');

    fireEvent.click(goLogin);

    expect(screen.getByTestId('settings-nav-user').className).toContain('is-active');
    expect(screen.getByTestId('github-login')).toBeTruthy();
    expect(screen.queryByTestId('settings-mobile')).toBeNull();
    expect(screen.queryByTestId('github-login-code')).toBeNull();
    expect(vi.mocked(daemon.client.cloud.startLogin)).not.toHaveBeenCalled();
    expect(daemon.calls.setMobileRelay).not.toHaveBeenCalled();
  });
});

describe('[desktop-management/settings-server-edit] 编辑服务器地址', () => {
  it('保存不同地址后推送 Daemon、清除派生状态并对新地址重新登录', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    const storage = new MemoryStorage();
    const createServer = vi.fn(() => fake.server);
    const checkHealth = vi.mocked(daemon.client.cloud.checkServerHealth);
    checkHealth.mockResolvedValue({ online: true, latency: 5 });
    const setServerConfig = vi.mocked(daemon.client.cloud.setServerConfig);
    render(
      <App
        daemonClient={daemon.client}
        createServer={createServer}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: '  http://192.168.10.20:8080/  ' },
    });
    fireEvent.click(screen.getByTestId('save-server-url'));

    await waitFor(() =>
      expect(setServerConfig).toHaveBeenCalledWith('http://192.168.10.20:8080', {
        savePreference: true,
      }),
    );
    await waitFor(() =>
      expect((screen.getByTestId('server-url-input') as HTMLInputElement).value).toBe(
        'http://192.168.10.20:8080',
      ),
    );
    const storedAfterSave = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}');
    expect(storedAfterSave).not.toHaveProperty('serverUrl');
    expect(storedAfterSave).not.toHaveProperty('serverUrlCustom');
    expect(storedAfterSave).not.toHaveProperty('token');
    // 关闭手机接入由 Daemon 在地址变化时处理，桌面不再直接调用中继开关。
    expect(daemon.calls.setMobileRelay).not.toHaveBeenCalled();
    expect(screen.getByText('未登录')).toBeTruthy();
    await waitFor(() => expect(checkHealth).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    vi.spyOn(window, 'open').mockReturnValue(null);
    let resolvePoll: (value: unknown) => void = () => undefined;
    fake.calls.pollLogin.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePoll = resolve;
      }),
    );
    fireEvent.click(await screen.findByTestId('github-login'));
    await waitFor(() =>
      expect(createServer).toHaveBeenCalledWith(
        expect.objectContaining({ baseUrl: 'http://192.168.10.20:8080' }),
      ),
    );
    daemon.setCloudSession({
      loggedIn: true,
      user: { id: 'user-1', email: 'me@example.com', name: 'Me' },
      serverUrl: 'http://192.168.10.20:8080',
    });
    resolvePoll({
      status: LoginStatus.AUTHORIZED,
      intervalSeconds: 0,
    });
    expect((await screen.findByTestId('user-email')).textContent).toBe('me@example.com');
    const stored = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}');
    expect(stored).not.toHaveProperty('serverUrl');
    expect(stored).not.toHaveProperty('serverUrlCustom');
    expect(stored).not.toHaveProperty('token');
  });

  it('旧地址延迟返回的登录结果不会写回令牌', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    const pending = deferred<Awaited<ReturnType<typeof fake.calls.login>>>();
    fake.calls.login.mockReturnValueOnce(pending.promise);
    const storage = new MemoryStorage();
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(await screen.findByTestId('github-login'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'http://192.168.10.20:8080' },
    });
    fireEvent.click(screen.getByTestId('save-server-url'));
    pending.resolve({
      loginSessionId: 'login-session-old',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://github.com/login/device',
      expiresAt: BigInt(Date.now() + 900_000),
      intervalSeconds: 60,
    });
    await waitFor(() =>
      expect(daemon.client.cloud.setServerConfig).toHaveBeenCalledWith(
        'http://192.168.10.20:8080',
        { savePreference: true },
      ),
    );
    const stored = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}');
    expect(stored).not.toHaveProperty('serverUrl');
    expect(stored).not.toHaveProperty('serverUrlCustom');
    expect(stored).not.toHaveProperty('token');
  });
});

describe('[desktop-management/settings-server-invalid] 非法服务器地址', () => {
  it('页内报错且不持久化、不改变登录与中继状态', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    const storage = new MemoryStorage();
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    const input = screen.getByTestId('server-url-input');
    for (const value of ['ftp://example.com', 'http:///path', 'http://exa mple.com']) {
      fireEvent.change(input, { target: { value } });
      fireEvent.click(screen.getByTestId('save-server-url'));
      expect((await screen.findByTestId('server-url-error')).textContent).toContain(
        '服务器地址',
      );
      expect((input as HTMLInputElement).value).toBe(value);
    }
    expect(storage.getItem('agentgo.desktop.settings')).toBeNull();
    expect(daemon.calls.setMobileRelay).not.toHaveBeenCalled();
    expect(daemon.client.cloud.setServerConfig).not.toHaveBeenCalled();
    expect(screen.getByText('已登录')).toBeTruthy();
  });
});

describe('[desktop-management/settings-server-same-address] 相同地址保存', () => {
  it('仅尾斜杠差异保留登录并重新检测连接', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    const storage = new MemoryStorage();
    const checkHealth = vi.mocked(daemon.client.cloud.checkServerHealth);
    checkHealth.mockResolvedValue({ online: true, latency: 5 });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'http://127.0.0.1:1/' },
    });
    fireEvent.click(screen.getByTestId('save-server-url'));
    await waitFor(() =>
      expect(daemon.client.cloud.setServerConfig).toHaveBeenCalledWith(
        'http://127.0.0.1:1',
        { savePreference: true },
      ),
    );
    expect(storage.getItem('agentgo.desktop.settings')).toBeNull();
    expect(daemon.calls.setMobileRelay).not.toHaveBeenCalled();
    expect(screen.getByText('已登录')).toBeTruthy();
    await waitFor(() => expect(checkHealth).toHaveBeenCalled());
  });
});

describe('[desktop-management/settings-server-dev-override] 开发覆盖', () => {
  it('覆盖地址作为未自定义时的默认值且始终可编辑', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({
      server: fake,
      cloudSession: loggedInCloudSession({ serverUrl: 'http://192.168.10.20:8080' }),
    });
    const storage = new MemoryStorage();
    const checkHealth = vi.mocked(daemon.client.cloud.checkServerHealth);
    checkHealth.mockResolvedValue({ online: true, latency: 5 });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        serverUrlOverride="http://192.168.10.20:8080"
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    const input = screen.getByTestId('server-url-input') as HTMLInputElement;
    expect(input.value).toBe('http://192.168.10.20:8080');
    expect(input.readOnly).toBe(false);
    expect((screen.getByTestId('save-server-url') as HTMLButtonElement).disabled).toBe(false);
    await waitFor(() => expect(checkHealth).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    fireEvent.click(await screen.findByTestId('mobile-access-toggle'));
    await waitFor(() =>
      expect(daemon.calls.setMobileRelay).toHaveBeenCalledWith({ enabled: true }),
    );
    expect((await screen.findByTestId('login-credential')).textContent).toContain(
      `agentgo://login?server=http%3A%2F%2F192.168.10.20%3A8080&credential=credential-1&key=${ENCODED_PAIRING_KEY}`,
    );

    fireEvent.click(screen.getByTestId('settings-nav-general'));
    const agentSelect = await screen.findByTestId('default-agent-select');
    await waitFor(() => expect(agentSelect.querySelectorAll('option').length).toBeGreaterThan(1));
    fireEvent.change(agentSelect, { target: { value: 'fake-agent' } });
    await waitFor(() =>
      expect(daemon.calls.setDefaultAgent).toHaveBeenCalledWith({
        agentId: 'fake-agent',
      }),
    );
    const stored = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}');
    expect(stored).not.toHaveProperty('defaultAgentId');
    expect(stored).not.toHaveProperty('serverUrl');
    expect(stored).not.toHaveProperty('serverUrlCustom');
  });
});

describe('[desktop-management/settings-server-dev-override-saved] 自定义地址优先', () => {
  it('保存自定义地址后以 Daemon 偏好为准并忽略开发覆盖', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({
      server: fake,
      cloudSession: loggedInCloudSession({ serverUrl: 'http://192.168.10.20:8080' }),
    });
    const storage = new MemoryStorage();
    const setServerConfig = vi.mocked(daemon.client.cloud.setServerConfig);
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        serverUrlOverride="http://192.168.10.20:8080"
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'http://10.0.0.5:9090' },
    });
    fireEvent.click(screen.getByTestId('save-server-url'));
    await waitFor(() =>
      expect(setServerConfig).toHaveBeenCalledWith('http://10.0.0.5:9090', {
        savePreference: true,
      }),
    );
    await waitFor(() =>
      expect((screen.getByTestId('server-url-input') as HTMLInputElement).value).toBe(
        'http://10.0.0.5:9090',
      ),
    );
    expect(daemon.cloudSession()).toMatchObject({
      hasServerUrlPreference: true,
      preferenceServerUrl: 'http://10.0.0.5:9090',
      serverUrl: 'http://10.0.0.5:9090',
    });
    const stored = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}');
    expect(stored).not.toHaveProperty('serverUrl');
    expect(stored).not.toHaveProperty('serverUrlCustom');
  });
});

describe('[desktop-management/mobile-access-server-change] 更换服务器关闭接入', () => {
  it('换地址后由 Daemon 关闭中继并清空二维码、凭证与设备', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    fireEvent.click(await screen.findByTestId('mobile-access-toggle'));
    expect(await screen.findByTestId('login-qr')).toBeTruthy();

    fireEvent.click(screen.getByTestId('settings-nav-server'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'http://192.168.10.20:8080' },
    });
    fireEvent.click(screen.getByTestId('save-server-url'));
    await waitFor(() =>
      expect(daemon.client.cloud.setServerConfig).toHaveBeenCalledWith(
        'http://192.168.10.20:8080',
        { savePreference: true },
      ),
    );
    // 桌面只调用过开启；关闭由 Daemon 在地址变化时完成。
    expect(daemon.calls.setMobileRelay).toHaveBeenCalledTimes(1);
    expect(daemon.calls.setMobileRelay).toHaveBeenCalledWith({ enabled: true });

    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    expect(screen.getByText('登录后可用')).toBeTruthy();
    expect(screen.queryByTestId('login-qr')).toBeNull();
    expect(screen.queryByTestId('login-credential')).toBeNull();
    expect(screen.queryByTestId('paired-device-phone-1')).toBeNull();
  });
});

describe('[desktop-management/settings-server-preference-startup] 启动对齐偏好', () => {
  it('Daemon 偏好对齐运行时并展示', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({
      server: fake,
      cloudSession: {
        loggedIn: false,
        serverUrl: 'http://127.0.0.1:1',
        hasServerUrlPreference: true,
        preferenceServerUrl: 'http://10.0.0.5:9090',
      },
    });
    const storage = new MemoryStorage();
    render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} storage={storage} />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    await waitFor(() =>
      expect(daemon.client.cloud.setServerConfig).toHaveBeenCalledWith(
        'http://10.0.0.5:9090',
        { savePreference: false },
      ),
    );
    await waitFor(() =>
      expect((screen.getByTestId('server-url-input') as HTMLInputElement).value).toBe(
        'http://10.0.0.5:9090',
      ),
    );
    expect(storage.getItem('agentgo.desktop.settings')).toBeNull();
  });
});

describe('[desktop-management/settings-server-legacy-cache-ignored] 忽略旧版本本地地址缓存', () => {
  it('本地残留测试地址不参与对账，正式构建使用构建默认地址', async () => {
    vi.stubGlobal('__AGENTGO_DEFAULT_SERVER_URL__', 'https://api.agentgo.club');
    const fake = createFakeServer();
    const daemon = createFakeDaemon({
      server: fake,
      cloudSession: {
        loggedIn: false,
        serverUrl: 'http://127.0.0.1:10000',
        hasServerUrlPreference: false,
        preferenceServerUrl: '',
      },
    });
    const storage = new MemoryStorage({
      'agentgo.desktop.settings': JSON.stringify({
        theme: 'light',
        language: 'zh-CN',
        serverUrl: 'https://api.example.com',
        serverUrlCustom: false,
      }),
    });
    render(<App daemonClient={daemon.client} storage={storage} />);
    await waitFor(() =>
      expect(daemon.client.cloud.setServerConfig).toHaveBeenCalledWith(
        'https://api.agentgo.club',
        { savePreference: false },
      ),
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    await waitFor(() =>
      expect((screen.getByTestId('server-url-input') as HTMLInputElement).value).toBe(
        'https://api.agentgo.club',
      ),
    );
    expect(daemon.client.cloud.setServerConfig).not.toHaveBeenCalledWith(
      'https://api.example.com',
      expect.anything(),
    );
  });
});

describe('[desktop-management/settings-server-daemon-unreachable] Daemon 不可达', () => {
  it('启动展示构建默认地址，保存报错且不写本地存储', async () => {
    vi.stubGlobal('__AGENTGO_DEFAULT_SERVER_URL__', 'https://api.agentgo.club');
    const daemon = createFakeDaemon();
    vi.mocked(daemon.client.cloud.getCloudSession).mockRejectedValue(
      new Error('daemon down'),
    );
    vi.mocked(daemon.client.cloud.setServerConfig).mockRejectedValue(
      new Error('daemon down'),
    );
    const storage = new MemoryStorage();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    expect((screen.getByTestId('server-url-input') as HTMLInputElement).value).toBe(
      'https://api.agentgo.club',
    );
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'http://192.168.10.20:8080' },
    });
    fireEvent.click(screen.getByTestId('save-server-url'));
    await waitFor(() =>
      expect(screen.getByTestId('server-url-error').textContent).toBe('操作失败，请重试'),
    );
    fireEvent.click(screen.getByTestId('server-url-error-details'));
    expect(screen.getByTestId('server-url-error-detail').textContent).toContain('daemon down');
    expect(storage.getItem('agentgo.desktop.settings')).toBeNull();
  });
});

describe('[desktop-management/settings-server-reconcile-race] 保存优先于启动对账', () => {
  it('用户保存在启动对账完成后执行并最终生效', async () => {
    const daemon = createFakeDaemon({
      cloudSession: {
        loggedIn: false,
        serverUrl: 'http://127.0.0.1:1',
        hasServerUrlPreference: true,
        preferenceServerUrl: 'http://10.0.0.5:9090',
      },
    });
    const pending = deferred<DaemonCloudSession>();
    vi.mocked(daemon.client.cloud.getCloudSession).mockReturnValueOnce(
      pending.promise as never,
    );
    const storage = new MemoryStorage();
    render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} storage={storage} />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-server'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'http://192.168.10.20:8080' },
    });
    fireEvent.click(screen.getByTestId('save-server-url'));
    pending.resolve({
      loggedIn: false,
      serverUrl: 'http://127.0.0.1:1',
      offline: false,
      hasServerUrlPreference: true,
      preferenceServerUrl: 'http://10.0.0.5:9090',
    });
    await waitFor(() =>
      expect(daemon.client.cloud.setServerConfig).toHaveBeenLastCalledWith(
        'http://192.168.10.20:8080',
        { savePreference: true },
      ),
    );
    await waitFor(() =>
      expect((screen.getByTestId('server-url-input') as HTMLInputElement).value).toBe(
        'http://192.168.10.20:8080',
      ),
    );
    expect(storage.getItem('agentgo.desktop.settings')).toBeNull();
  });
});

describe('[desktop-management/default-agent-clear] 清除默认 Agent', () => {
  it('选择自动调用 ClearDefaultAgent 且不写本地', async () => {
    const daemon = createFakeDaemon({
      agents: [{ ...fakeAgent, isDefault: true }],
    });
    const storage = new MemoryStorage();
    render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} storage={storage} />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    const select = (await screen.findByTestId(
      'default-agent-select',
    )) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('fake-agent'));
    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() => expect(daemon.calls.clearDefaultAgent).toHaveBeenCalled());
    await waitFor(() => expect(select.value).toBe(''));
    expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).not.toHaveProperty(
      'defaultAgentId',
    );
  });
});

describe('[desktop-management/default-model-clear] 清除默认模型', () => {
  it('选择未设置调用 ClearDefaultModel 且不写本地', async () => {
    const daemon = createFakeDaemon({
      defaultModel: {
        model: { providerId: 'fake', modelId: 'two' },
        effort: 3,
      },
    });
    const storage = new MemoryStorage();
    render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} storage={storage} />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    const select = (await screen.findByTestId(
      'default-model-select',
    )) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('fake/two'));
    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() => expect(daemon.calls.clearDefaultModel).toHaveBeenCalled());
    await waitFor(() => expect(select.value).toBe(''));
    expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).not.toHaveProperty(
      'defaultModel',
    );
  });
});

describe('[desktop-management/defaults-daemon-unavailable] 默认项读取失败', () => {
  it('不展示本地旧默认值并提示错误', async () => {
    const daemon = createFakeDaemon();
    vi.mocked(daemon.client.getDefaultModel).mockRejectedValue(
      new Error('defaults unavailable'),
    );
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    const select = (await screen.findByTestId(
      'default-model-select',
    )) as HTMLSelectElement;
    expect(select.value).toBe('');
    await waitFor(() =>
      expect(screen.getByTestId('toast-error').textContent).toContain('读取默认模型失败'),
    );
  });
});

describe('[desktop-management/settings-about-build-info] 关于页构建信息', () => {
  it('展示构建时注入的 Git 版本与构建时间', async () => {
    vi.stubGlobal('__AGENTGO_BUILD_INFO__', {
      schemaVersion: 1,
      version: '0.1.0',
      commit: '32f5491d3e4a5b6c7d8e9f0a1b2c3d4e5f607182',
      commitShort: '32f5491d3e4a',
      branch: 'dev',
      buildTime: '2026-11-30T16:45:12+08:00',
      dirty: false,
    });
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(await screen.findByTestId('settings-nav-about'));
    expect(screen.getByTestId('settings-about-version').textContent).toContain('v0.1.0');
    expect(screen.getByTestId('settings-about-commit').textContent).toContain(
      'dev @ 32f5491d3e4a',
    );
    expect(screen.getByTestId('settings-about-build-time').textContent).toContain(
      '2026-11-30T16:45:12+08:00',
    );
  });

  it('开发运行显示开发环境', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(await screen.findByTestId('settings-nav-about'));
    expect(screen.getByTestId('settings-about-commit').textContent).toContain('开发环境');
    expect(screen.getByTestId('settings-about-build-time').textContent).toContain('开发环境');
  });
});


describe('[desktop-management/settings-storage] 存储分组', () => {
  it('从 Daemon 读取并更新两项保留时间，不写本地', async () => {
    const daemon = createFakeDaemon({
      usageRetentionMonths: 6,
      sessionRetentionMonths: 1,
    });
    const storage = new MemoryStorage();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-storage'));
    const usageSelect = (await screen.findByTestId(
      'usage-retention-select',
    )) as HTMLSelectElement;
    const sessionSelect = (await screen.findByTestId(
      'session-retention-select',
    )) as HTMLSelectElement;
    await waitFor(() => expect(usageSelect.value).toBe('6'));
    expect(sessionSelect.value).toBe('1');
    expect(Array.from(usageSelect.options).map((option) => option.textContent)).toEqual([
      '1 个月',
      '3 个月',
      '6 个月',
      '12 个月',
      '永久',
    ]);

    fireEvent.change(usageSelect, { target: { value: '12' } });
    await waitFor(() =>
      expect(daemon.calls.updateStorageSettings).toHaveBeenCalledWith({
        usageRetentionMonths: 12,
      }),
    );
    await waitFor(() => expect(usageSelect.value).toBe('12'));
    expect(sessionSelect.value).toBe('1');

    fireEvent.change(sessionSelect, { target: { value: '0' } });
    await waitFor(() =>
      expect(daemon.calls.updateStorageSettings).toHaveBeenCalledWith({
        sessionRetentionMonths: 0,
      }),
    );
    await waitFor(() => expect(sessionSelect.value).toBe('0'));
    expect(usageSelect.value).toBe('12');

    const stored = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}');
    expect(stored).not.toHaveProperty('usageRetentionMonths');
    expect(stored).not.toHaveProperty('sessionRetentionMonths');
  });

  it('未配置时两项默认永久', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-storage'));
    const usageSelect = (await screen.findByTestId(
      'usage-retention-select',
    )) as HTMLSelectElement;
    const sessionSelect = (await screen.findByTestId(
      'session-retention-select',
    )) as HTMLSelectElement;
    await waitFor(() => expect(usageSelect.value).toBe('0'));
    expect(sessionSelect.value).toBe('0');
  });
});

describe('[desktop-management/settings-storage-unreachable] 存储设置读写失败', () => {
  it('读取失败显示错误并禁用控件', async () => {
    const daemon = createFakeDaemon();
    vi.mocked(daemon.client.getStorageSettings).mockRejectedValue(
      new Error('offline'),
    );
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-storage'));
    await waitFor(() =>
      expect(screen.getByTestId('storage-error').textContent).toContain(
        '读取存储设置失败',
      ),
    );
    expect(
      (screen.getByTestId('usage-retention-select') as HTMLSelectElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('session-retention-select') as HTMLSelectElement).disabled,
    ).toBe(true);
  });

  it('保存失败保留原值并提示', async () => {
    const daemon = createFakeDaemon({ usageRetentionMonths: 3 });
    vi.mocked(daemon.client.updateStorageSettings).mockRejectedValue(
      new Error('write failed'),
    );
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-storage'));
    const select = (await screen.findByTestId(
      'usage-retention-select',
    )) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('3'));

    fireEvent.change(select, { target: { value: '6' } });
    await waitFor(() =>
      expect(screen.getByTestId('storage-error').textContent).toContain(
        '已保留原值',
      ),
    );
    expect(select.value).toBe('3');
  });
});

describe('[desktop-management/mobile-sleep] 电脑休眠状态', () => {
  it('[desktop-management/mobile-sleep-warning] 会休眠时提示手机无法访问', async () => {
    const bridge = stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    vi.mocked(daemon.client.getPowerStatus).mockResolvedValue({
      platform: 'darwin',
      policy: HostSleepPolicy.IDLE,
      idleSleepSeconds: 600,
      inhibited: false,
      onBattery: false,
      portable: false,
    } as never);
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    expect(await screen.findByTestId('host-sleep-warning')).toBeTruthy();
    expect(screen.getByTestId('host-sleep-status').textContent).toContain('空闲后休眠');
    expect(screen.getByTestId('host-sleep-desc').textContent).toContain('10 分钟');
    fireEvent.click(screen.getByTestId('open-power-settings'));
    expect(bridge.openPowerSettings).toHaveBeenCalledTimes(1);
  });

  it('[desktop-management/mobile-sleep-safe] 不会休眠或被阻止时不误报', async () => {
    stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    vi.mocked(daemon.client.getPowerStatus).mockResolvedValue({
      platform: 'darwin',
      policy: HostSleepPolicy.NEVER,
      idleSleepSeconds: 0,
      inhibited: false,
      onBattery: false,
      portable: false,
    } as never);
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    await waitFor(() =>
      expect(screen.getByTestId('host-sleep-status').textContent).toContain(
        '不会自动休眠',
      ),
    );
    expect(screen.queryByTestId('host-sleep-warning')).toBeNull();
  });

  it('[desktop-management/mobile-sleep-unknown] 无法检测时如实展示', async () => {
    stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    vi.mocked(daemon.client.getPowerStatus).mockResolvedValue({
      platform: 'linux',
      policy: HostSleepPolicy.UNSPECIFIED,
      idleSleepSeconds: 0,
      inhibited: false,
      onBattery: false,
      portable: false,
    } as never);
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    await waitFor(() =>
      expect(screen.getByTestId('host-sleep-status').textContent).toContain('无法检测'),
    );
    expect(screen.queryByTestId('host-sleep-warning')).toBeNull();
    expect(screen.queryByTestId('open-power-settings')).toBeNull();
  });

  it('[desktop-management/keep-awake-switch] 保持唤醒开关默认关闭并持久化', async () => {
    const bridge = stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    const storage = new MemoryStorage();
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings({ keepAwake: false })}
        storage={storage}
      />,
    );
    await waitFor(() => expect(bridge.setKeepAwake).toHaveBeenCalledWith(false));
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    const toggle = (await screen.findByTestId('keep-awake-toggle')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(bridge.setKeepAwake).toHaveBeenCalledWith(true));
    const persisted = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}') as {
      keepAwake?: boolean;
    };
    expect(persisted.keepAwake).toBe(true);
  });

  it('[desktop-management/keep-awake-switch] 启动时恢复保持唤醒', async () => {
    const bridge = stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings({ keepAwake: true })}
        storage={new MemoryStorage()}
      />,
    );
    await waitFor(() => expect(bridge.setKeepAwake).toHaveBeenCalledWith(true));
  });
  it('[desktop-management/power-settings-open] 打开系统电源设置', async () => {
    const bridge = stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    vi.mocked(daemon.client.getPowerStatus).mockResolvedValue({
      platform: 'darwin',
      policy: HostSleepPolicy.NEVER,
      idleSleepSeconds: 0,
      inhibited: false,
      onBattery: false,
      portable: false,
    } as never);
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    fireEvent.click(await screen.findByTestId('open-power-settings'));
    expect(bridge.openPowerSettings).toHaveBeenCalledTimes(1);
  });

  it('[desktop-management/mobile-sleep-safe] 当前被阻止时不展示休眠警告', async () => {
    stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    vi.mocked(daemon.client.getPowerStatus).mockResolvedValue({
      platform: 'darwin',
      policy: HostSleepPolicy.IDLE,
      idleSleepSeconds: 600,
      inhibited: true,
      onBattery: false,
      portable: false,
    } as never);
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    await waitFor(() =>
      expect(screen.getByTestId('host-sleep-status').textContent).toContain('当前被阻止'),
    );
    expect(screen.queryByTestId('host-sleep-warning')).toBeNull();
  });

  it('[desktop-management/mobile-sleep-unknown] Daemon 失败时显示无法检测', async () => {
    stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    daemon.setMobileRelayState({ enabled: true, connected: true });
    vi.mocked(daemon.client.getPowerStatus).mockRejectedValue(new Error('daemon down'));
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    await waitFor(() =>
      expect(screen.getByTestId('host-sleep-status').textContent).toContain('无法检测'),
    );
    expect(screen.queryByTestId('host-sleep-warning')).toBeNull();
  });

  it('[desktop-management/mobile-sleep-access-off] 手机接入关闭时不展示电脑休眠', async () => {
    stubAgentgoBridge();
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake, cloudSession: loggedInCloudSession() });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    fireEvent.click(await screen.findByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-mobile'));
    expect(await screen.findByTestId('mobile-access-toggle')).toBeTruthy();
    expect(screen.queryByTestId('host-sleep-status')).toBeNull();
    expect(screen.queryByTestId('host-sleep-warning')).toBeNull();
    expect(vi.mocked(daemon.client.getPowerStatus)).not.toHaveBeenCalled();
  });

});
