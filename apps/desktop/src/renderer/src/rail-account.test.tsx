import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import {
  MemoryStorage,
  createFakeDaemon,
  createFakeServer,
  desktopSettings,
  loggedInCloudSession,
} from './test-utils.js';

describe('[desktop-shell/rail-account-entry] 导航栏账户入口', () => {
  it('登录后显示账号名称首字母而不是账号 ID 首字母', async () => {
    const daemon = createFakeDaemon({ cloudSession: loggedInCloudSession() });
    const fake = createFakeServer();
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    const avatar = screen.getByTestId('rail-avatar');
    await waitFor(() => expect(avatar.textContent).toBe('M'));
    expect(avatar.tagName).toBe('BUTTON');
    expect(avatar.getAttribute('aria-label')).toBe('账户');
    expect(avatar.getAttribute('title')).toBe('Me');
  });

  it('未登录显示通用用户图标且没有伪造的 A', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    const avatar = screen.getByTestId('rail-avatar');
    expect(avatar.tagName).toBe('BUTTON');
    expect(avatar.textContent).toBe('');
    expect(avatar.querySelector('svg.ic')).not.toBeNull();
    expect(avatar.getAttribute('aria-label')).toBe('登录');
    expect(avatar.getAttribute('title')).toBe('登录');
  });
});

describe('[desktop-shell/rail-account-navigate] 点击账户入口进入账户设置', () => {
  it('已登录点击后显示账户分组与账号信息', async () => {
    const daemon = createFakeDaemon({ cloudSession: loggedInCloudSession() });
    const fake = createFakeServer();
    render(
      <App
        daemonClient={daemon.client}
        createServer={() => fake.server}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('rail-avatar'));
    expect(await screen.findByTestId('settings-page')).toBeTruthy();
    expect(screen.getByTestId('settings-nav-user').className).toContain('is-active');
    expect((await screen.findByTestId('user-email')).textContent).toBe('me@example.com');
    expect(screen.getByTestId('user-name').textContent).toBe('Me');
    expect(screen.getByTestId('user-status').textContent).toContain('已登录');
    expect(screen.getByTestId('user-id').textContent).toBe('user-1');
    expect(screen.getByText('登出')).toBeTruthy();
  });

  it('未登录点击后显示账户分组登录表单', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings()}
        storage={new MemoryStorage()}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-settings'));
    expect(await screen.findByTestId('settings-page')).toBeTruthy();
    expect(screen.queryByTestId('github-login')).toBeNull();
    fireEvent.click(screen.getByTestId('rail-avatar'));
    expect(await screen.findByTestId('github-login')).toBeTruthy();
    expect(screen.getByTestId('settings-nav-user').className).toContain('is-active');
    expect(screen.queryByTestId('user-email')).toBeNull();
  });
});
