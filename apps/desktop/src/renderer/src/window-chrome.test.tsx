import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { MessagesProvider } from './lib/i18n.js';
import { WindowChrome } from './shell/WindowChrome.js';
import { MemoryStorage, desktopSettings } from './test-utils.js';

const originalAgentgo = window.agentgo;
const originalPlatform = document.documentElement.dataset.platform;

interface ControlMock {
  maximizeListener: ((maximized: boolean) => void) | undefined;
  minimize: ReturnType<typeof vi.fn>;
  toggleMaximize: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  isMaximized: ReturnType<typeof vi.fn>;
  onMaximizedChange: ReturnType<typeof vi.fn>;
}

function installWindowControl(initialMaximized = false): ControlMock {
  const mock: ControlMock = {
    maximizeListener: undefined,
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    isMaximized: vi.fn().mockResolvedValue(initialMaximized),
    onMaximizedChange: vi.fn((callback: (maximized: boolean) => void) => {
      mock.maximizeListener = callback;
      return () => {
        mock.maximizeListener = undefined;
      };
    }),
  };
  window.agentgo = {
    ...(originalAgentgo ?? {}),
    windowControl: mock,
  } as unknown as typeof window.agentgo;
  return mock;
}

function renderChrome(language: 'zh-CN' | 'en' = 'zh-CN'): void {
  render(
    <MessagesProvider language={language}>
      <WindowChrome>
        <div data-testid="content">body</div>
      </WindowChrome>
    </MessagesProvider>,
  );
}

beforeEach(() => {
  document.documentElement.dataset.platform = 'windows';
});

afterEach(() => {
  if (originalPlatform === undefined) delete document.documentElement.dataset.platform;
  else document.documentElement.dataset.platform = originalPlatform;
  window.agentgo = originalAgentgo;
});

describe('[desktop-shell/windows-titlebar] Windows 自绘顶栏', () => {
  it('顶部通栏展示最小化、最大化与关闭按钮并包裹界面内容', async () => {
    installWindowControl();
    renderChrome();
    await waitFor(() => expect(screen.getByTestId('window-titlebar')).toBeTruthy());
    const controls = screen.getByTestId('window-controls');
    expect(controls.parentElement?.classList.contains('window-titlebar')).toBe(true);
    const buttons = Array.from(controls.querySelectorAll('button'));
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      '最小化窗口',
      '最大化窗口',
      '关闭窗口',
    ]);
    const body = screen.getByTestId('content');
    expect(body.closest('.window-body')).not.toBeNull();
  });

  it('非 Windows 平台不渲染 Windows 顶栏', () => {
    document.documentElement.dataset.platform = 'mac';
    installWindowControl();
    renderChrome();
    expect(screen.queryByTestId('window-titlebar')).toBeNull();
    expect(screen.getByTestId('content')).toBeTruthy();
  });

  it('Daemon 启动失败页同样保留顶栏', async () => {
    const mock = installWindowControl();
    window.agentgo = {
      ...window.agentgo,
      getDaemonEndpoint: () => Promise.reject(new Error('daemon failed')),
    } as unknown as typeof window.agentgo;
    render(
      <App initialSettings={desktopSettings()} storage={new MemoryStorage()} />,
    );
    await screen.findByTestId('daemon-error');
    expect(screen.getByTestId('window-titlebar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭窗口' }));
    expect(mock.close).toHaveBeenCalledTimes(1);
  });
});

describe('[desktop-shell/windows-window-controls] 顶栏按钮执行窗口操作', () => {
  it('三个按钮分别调用最小化、最大化与关闭并随语言显示名称', async () => {
    const mock = installWindowControl();
    renderChrome('en');
    await waitFor(() =>
      expect(mock.isMaximized).toHaveBeenCalled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize window' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }));
    expect(mock.minimize).toHaveBeenCalledTimes(1);
    expect(mock.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(mock.close).toHaveBeenCalledTimes(1);
  });
});

describe('[desktop-shell/windows-maximize-state] 最大化状态同步还原按钮', () => {
  it('挂载时按窗口状态显示还原按钮并在状态变化后切换', async () => {
    const mock = installWindowControl(true);
    renderChrome('en');
    const restore = await screen.findByRole('button', { name: 'Restore window' });
    expect(restore).toBeTruthy();
    act(() => {
      mock.maximizeListener?.(false);
    });
    expect(screen.getByRole('button', { name: 'Maximize window' })).toBeTruthy();
    act(() => {
      mock.maximizeListener?.(true);
    });
    expect(screen.getByRole('button', { name: 'Restore window' })).toBeTruthy();
  });
});
