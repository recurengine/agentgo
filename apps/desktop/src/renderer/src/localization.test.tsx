import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { createFakeDaemon, desktopSettings } from './test-utils.js';

describe('[localization/desktop-copy-switch] 桌面端切换语言', () => {
  it('设置导航与正文、文档语言立即切换为英文', async () => {
    const daemon = createFakeDaemon();
    const view = render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings({ language: 'en' })}
      />,
    );
    await screen.findByTestId('app');
    expect(document.documentElement.lang).toBe('en');
    expect(screen.getByTestId('nav-sessions').textContent).toBe('Sessions');
    expect(screen.getByTestId('nav-settings').textContent).toBe('Settings');

    fireEvent.click(screen.getByTestId('nav-settings'));
    await screen.findByTestId('settings-page');
    expect(screen.getByTestId('settings-nav-general').textContent).toContain('General');
    expect(screen.getByTestId('settings-nav-general').textContent).toContain(
      'Appearance, language',
    );
    expect(screen.getByTestId('language-select')).toBeTruthy();
    expect(view.getByText('Appearance')).toBeTruthy();
    expect(view.getByText('Theme')).toBeTruthy();
    expect(view.getByText('Follows the system by default; changes apply immediately')).toBeTruthy();
    // Language names stay in their own language.
    expect(view.getAllByText('简体中文').length).toBeGreaterThan(0);
  });

  it('切换语言后立即更新已渲染界面并保留设置', async () => {
    const daemon = createFakeDaemon();
    const view = render(
      <App daemonClient={daemon.client} initialSettings={desktopSettings()} />,
    );
    await screen.findByTestId('app');
    expect(document.documentElement.lang).toBe('zh-CN');

    fireEvent.click(screen.getByTestId('nav-settings'));
    await screen.findByTestId('settings-page');
    expect(view.getByText('外观')).toBeTruthy();
    fireEvent.change(screen.getByTestId('language-select'), { target: { value: 'en' } });
    await waitFor(() => expect(document.documentElement.lang).toBe('en'));
    expect(view.getByText('Appearance')).toBeTruthy();
    expect(view.queryByText('外观')).toBeNull();
    expect(view.getByTestId('nav-sessions').textContent).toBe('Sessions');
  });

  it('统计页标签使用当前语言', async () => {
    const daemon = createFakeDaemon();
    render(
      <App
        daemonClient={daemon.client}
        initialSettings={desktopSettings({ language: 'en' })}
      />,
    );
    await screen.findByTestId('app');
    fireEvent.click(screen.getByTestId('nav-statistics'));
    await screen.findByTestId('statistics-page');
    expect(screen.getByText('Time range')).toBeTruthy();
    expect(screen.getByText('Granularity')).toBeTruthy();
    expect(screen.getByText('No usage data')).toBeTruthy();
  });
});

describe('[desktop-shell/app-menu-settings] 应用菜单进入设置', () => {
  it('主进程发送设置导航后显示设置页', async () => {
    const daemon = createFakeDaemon();
    const original = window.agentgo;
    let navigate: ((target: 'settings') => void) | null = null;
    window.agentgo = {
      setLanguage: vi.fn(),
      onNavigate: (callback: (target: 'settings') => void) => {
        navigate = callback;
        return () => undefined;
      },
    } as unknown as typeof window.agentgo;
    try {
      render(
        <App
          daemonClient={daemon.client}
          initialSettings={desktopSettings({ language: 'en' })}
        />,
      );
      await screen.findByTestId('app');
      act(() => {
        navigate?.('settings');
      });
      await screen.findByTestId('settings-page');
      expect(screen.getByTestId('settings-nav-general').textContent).toContain('General');
    } finally {
      window.agentgo = original;
    }
  });
});
