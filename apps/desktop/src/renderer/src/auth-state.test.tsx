import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import {
  LoginProvider,
  LoginStatus,
  ServerErrorCode,
  ServerErrorDetailSchema,
} from '@agentgo/proto/server';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createFakeServer,
  desktopSettings,
  loggedInCloudSession,
} from './test-utils.js';

function startReply() {
  return {
    loginSessionId: 'login-session-1',
    userCode: 'ABCD-EFGH',
    verificationUri: 'https://github.com/login/device',
    expiresAt: BigInt(Date.now() + 900_000),
    intervalSeconds: 60,
  };
}

function authorizedReply(email = 'me@example.com') {
  return {
    status: LoginStatus.AUTHORIZED,
    token: 'token-1',
    user: { id: 'user-1', email, name: 'Me' },
    intervalSeconds: 0,
  };
}

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
}

afterEach(() => {
  if (clipboardDescriptor === undefined) {
    delete (navigator as { clipboard?: unknown }).clipboard;
  } else {
    Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  }
  vi.restoreAllMocks();
});

describe('[desktop-shell/login-boundary] 登录状态与边界', () => {
  it('未登录时只展示本地导航，不请求服务端', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    expect(screen.queryByTestId('nav-environments')).toBeNull();
    expect(screen.queryByTestId('nav-organizations')).toBeNull();
  });

  it('登录状态加载账号，登出后回到未登录边界', async () => {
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
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    expect((await screen.findByTestId('user-email')).textContent).toBe('me@example.com');
    expect(screen.getByTestId('user-name').textContent).toBe('Me');
    expect(screen.getByTestId('user-status').textContent).toContain('已登录');
    expect(screen.getByTestId('user-id').textContent).toBe('user-1');
    fireEvent.click(await screen.findByText('登出'));
    await waitFor(() => expect(daemon.client.cloud.logout).toHaveBeenCalled());
    await waitFor(() =>
      expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).not.toHaveProperty(
        'token',
      ),
    );
  });

  it('[desktop-management/github-sign-in] 发起 GitHub 登录并展示设备码，授权后只保存云会话', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    const storage = new MemoryStorage();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    let resolvePoll: (value: unknown) => void = () => undefined;
    fake.calls.pollLogin.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePoll = resolve;
      }),
    );
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    fireEvent.click(await screen.findByTestId('github-login'));

    await waitFor(() =>
      expect(fake.calls.login).toHaveBeenCalledWith({
        provider: LoginProvider.GITHUB,
      }),
    );
    expect((await screen.findByTestId('github-login-code')).textContent).toBe('ABCD-EFGH');
    expect(open).toHaveBeenCalledWith(
      'https://github.com/login/device',
      '_blank',
      'noopener,noreferrer',
    );

    daemon.setCloudSession({ loggedIn: true, user: { id: 'user-1', email: 'me@example.com', name: 'Me' } });
    resolvePoll(authorizedReply());
    expect((await screen.findByTestId('user-email')).textContent).toBe('me@example.com');
    expect(screen.getByTestId('user-name').textContent).toBe('Me');
    expect(screen.getByTestId('user-status').textContent).toContain('已登录');
    const stored = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}');
    expect(stored).not.toHaveProperty('token');
    expect(storage.getItem('agentgo.desktop.settings') ?? '').not.toContain('token-1');
  });

  it('[desktop-management/github-sign-in-auto-copy] 取得设备码后自动写入剪贴板并标记已复制', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    const writeText = vi.fn(async (_text: string) => undefined);
    stubClipboard(writeText);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    fake.calls.pollLogin.mockReturnValueOnce(
      new Promise(() => {
        // 保持登录等待状态，便于检查复制状态。
      }),
    );
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    fireEvent.click(await screen.findByTestId('github-login'));

    expect((await screen.findByTestId('github-login-code')).textContent).toBe('ABCD-EFGH');
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('ABCD-EFGH');
    expect(screen.getByTestId('github-login-copy').textContent).toBe('已复制');
    expect(open).toHaveBeenCalledWith(
      'https://github.com/login/device',
      '_blank',
      'noopener,noreferrer',
    );

    fireEvent.click(screen.getByTestId('github-login-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  });

  it('[desktop-management/github-sign-in-auto-copy-failed] 自动复制失败不阻断登录并可手动复制', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    const writeText = vi.fn(async (_text: string): Promise<void> => {
      throw new Error('clipboard unavailable');
    });
    stubClipboard(writeText);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    fake.calls.pollLogin.mockReturnValueOnce(
      new Promise(() => {
        // 保持登录等待状态。
      }),
    );
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    fireEvent.click(await screen.findByTestId('github-login'));

    expect((await screen.findByTestId('github-login-code')).textContent).toBe('ABCD-EFGH');
    expect(screen.getByTestId('github-login-copy').textContent).toBe('复制验证码');
    expect(open).toHaveBeenCalledWith(
      'https://github.com/login/device',
      '_blank',
      'noopener,noreferrer',
    );

    writeText.mockImplementationOnce(async () => undefined);
    fireEvent.click(screen.getByTestId('github-login-copy'));
    await waitFor(() =>
      expect(screen.getByTestId('github-login-copy').textContent).toBe('已复制'),
    );
  });

  it('[desktop-management/github-sign-in-cancel] 等待授权时可取消，不保存令牌', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    const storage = new MemoryStorage();
    vi.spyOn(window, 'open').mockReturnValue(null);
    fake.calls.login.mockResolvedValueOnce(startReply());
    fake.calls.pollLogin.mockResolvedValueOnce({
      status: LoginStatus.PENDING,
      intervalSeconds: 60,
    });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={storage}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    fireEvent.click(await screen.findByTestId('github-login'));
    await screen.findByTestId('github-login-code');
    fireEvent.click(screen.getByTestId('github-login-cancel'));
    await waitFor(() => expect(screen.queryByTestId('github-login-code')).toBeNull());
    expect(JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}')).not.toHaveProperty(
      'token',
    );
  });

  it('[desktop-management/github-sign-in-errors] 授权被拒绝时显示可诊断错误', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    vi.spyOn(window, 'open').mockReturnValue(null);
    fake.calls.login.mockResolvedValueOnce(startReply());
    fake.calls.pollLogin.mockResolvedValueOnce({
      status: LoginStatus.DENIED,
      intervalSeconds: 0,
    });
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    fireEvent.click(await screen.findByTestId('github-login'));
    expect((await screen.findByTestId('login-error')).textContent).toBe(
      'GitHub 授权被拒绝',
    );
  });

  it('[desktop-management/github-sign-in-errors] 内部错误显示可读摘要并可展开诊断', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    fake.calls.login.mockRejectedValueOnce(
      new ConnectError('internal error', Code.Internal),
    );
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    fireEvent.click(await screen.findByTestId('github-login'));
    const error = await screen.findByTestId('login-error');
    expect(error.textContent).toBe('服务器处理失败');
    expect(error.textContent).not.toContain('internal');
    expect(screen.queryByText(/internal error/i)).toBeNull();
    fireEvent.click(screen.getByTestId('login-error-details'));
    expect(screen.getByTestId('login-error-detail').textContent).toContain('internal');
  });

  it('[desktop-management/github-sign-in-errors] 服务端未配置 GitHub 登录时显示错误', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    fake.calls.login.mockRejectedValueOnce(
      new ConnectError('login provider is not configured', Code.Unknown, undefined, [
        {
          desc: ServerErrorDetailSchema,
          value: create(ServerErrorDetailSchema, {
            code: ServerErrorCode.PROVIDER_NOT_CONFIGURED,
            message: 'login provider is not configured',
          }),
        },
      ]),
    );
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    fireEvent.click(await screen.findByTestId('github-login'));
    expect((await screen.findByTestId('login-error')).textContent).toBe(
      '服务端未配置 GitHub 登录',
    );
  });

  it('[desktop-management/github-sign-in-no-email] 无邮箱用户的邮箱显示为空占位', async () => {
    const fake = createFakeServer();
    const daemon = createFakeDaemon({ server: fake });
    vi.spyOn(window, 'open').mockReturnValue(null);
    let resolvePoll: (value: unknown) => void = () => undefined;
    fake.calls.pollLogin.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePoll = resolve;
      }),
    );
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    fireEvent.click(screen.getByTestId('settings-nav-user'));
    fireEvent.click(await screen.findByTestId('github-login'));
    await screen.findByTestId('github-login-code');
    daemon.setCloudSession({ loggedIn: true, user: { id: 'user-1', email: '', name: 'Me' } });
    resolvePoll(authorizedReply(''));
    expect((await screen.findByTestId('user-email')).textContent).toBe('—');
    expect(screen.getByTestId('user-name').textContent).toBe('Me');
  });
});
