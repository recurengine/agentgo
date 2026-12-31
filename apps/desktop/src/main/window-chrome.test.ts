import { describe, expect, it } from 'vitest';
import { windowChromeForPlatform } from './window-chrome.js';

describe('[desktop-shell/windows-titlebar] Windows 窗口外壳选项', () => {
  it('Windows 隐藏原生标题栏与菜单栏且保留窗口边框', () => {
    const chrome = windowChromeForPlatform('win32');
    expect(chrome.titleBarStyle).toBe('hidden');
    expect(chrome.hideMenuBar).toBe(true);
    expect(chrome.autoHideMenuBar).toBe(false);
    expect(chrome.hideNativeWindowButtons).toBe(false);
  });

  it('macOS 保持 hiddenInset 并隐藏原生按钮', () => {
    const chrome = windowChromeForPlatform('darwin');
    expect(chrome.titleBarStyle).toBe('hiddenInset');
    expect(chrome.hideMenuBar).toBe(false);
    expect(chrome.hideNativeWindowButtons).toBe(true);
  });

  it('Linux 保持默认窗口与菜单栏', () => {
    const chrome = windowChromeForPlatform('linux');
    expect(chrome.titleBarStyle).toBe('default');
    expect(chrome.hideMenuBar).toBe(false);
    expect(chrome.hideNativeWindowButtons).toBe(false);
  });
});

describe('[desktop-shell/windows-menu-shortcuts] Windows 隐藏菜单栏', () => {
  it('Windows 不使用自动隐藏，避免 Alt 唤出菜单栏', () => {
    const chrome = windowChromeForPlatform('win32');
    expect(chrome.autoHideMenuBar).toBe(false);
    expect(chrome.hideMenuBar).toBe(true);
  });
});
