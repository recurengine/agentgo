import { describe, expect, it } from 'vitest';
import type { TrayStatus } from '../shared/tray-status.js';
import { trayOfflineIconFileName, trayPresentation } from './tray-presentation.js';

function status(overrides: Partial<TrayStatus> = {}): TrayStatus {
  return { state: 'idle', running: 0, blocked: 0, language: 'zh-CN', ...overrides };
}

describe('[desktop-shell/tray-status] 托盘显示映射', () => {
  it('macOS 图标只区分在线与离线，数量放进标题', () => {
    expect(trayPresentation(status(), 'darwin')).toMatchObject({
      icon: { kind: 'mac', tone: 'normal' },
      iconKey: 'mac:normal',
      title: '',
    });
    expect(trayPresentation(status({ state: 'running', running: 2 }), 'darwin')).toMatchObject({
      icon: { kind: 'mac', tone: 'normal' },
      title: '2',
    });
    expect(
      trayPresentation(status({ state: 'blocked', running: 5, blocked: 12 }), 'darwin'),
    ).toMatchObject({ icon: { kind: 'mac', tone: 'normal' }, title: '12·17' });
    expect(
      trayPresentation(status({ state: 'blocked', blocked: 12 }), 'darwin').title,
    ).toBe('12·12');
    expect(trayPresentation(status({ state: 'offline' }), 'darwin')).toMatchObject({
      icon: { kind: 'mac', tone: 'offline' },
      title: '',
    });
  });

  it('Windows / Linux 有待确认优先使用黄色角标，只有运行中使用绿色', () => {
    expect(trayPresentation(status(), 'win32').icon).toEqual({
      kind: 'colored',
      base: 'brand',
      badge: null,
    });
    expect(trayPresentation(status({ state: 'running', running: 3 }), 'linux').icon).toEqual({
      kind: 'colored',
      base: 'brand',
      badge: { tone: 'green', label: '3' },
    });
    expect(
      trayPresentation(status({ state: 'blocked', running: 5, blocked: 12 }), 'win32').icon,
    ).toEqual({
      kind: 'colored',
      base: 'brand',
      badge: { tone: 'yellow', label: '12' },
    });
    expect(trayPresentation(status({ state: 'offline' }), 'linux').icon).toEqual({
      kind: 'colored',
      base: 'offline',
      badge: null,
    });
    expect(trayPresentation(status({ state: 'running', running: 1 }), 'win32').title).toBeNull();
  });

  it('紧凑数字超过 99 显示 99+，tooltip 与菜单保留完整数量', () => {
    const capped = status({ state: 'blocked', running: 120, blocked: 100 });
    expect(trayPresentation(capped, 'darwin').title).toBe('99+·99+');
    expect(trayPresentation(capped, 'win32').icon).toMatchObject({
      badge: { tone: 'yellow', label: '99+' },
    });
    expect(trayPresentation(capped, 'win32').tooltip).toBe(
      'agentgo · 待确认（100） · 运行中（120）',
    );
    expect(trayPresentation(capped, 'win32').statusLabel).toBe(
      '状态：待确认（100） · 运行中（120）',
    );
  });

  it('中文状态、tooltip 与菜单文案', () => {
    expect(trayPresentation(status(), 'darwin')).toMatchObject({
      tooltip: 'agentgo · 空闲',
      statusLabel: '状态：空闲',
      showLabel: '显示主窗口',
      quitLabel: '退出 agentgo',
    });
    expect(trayPresentation(status({ state: 'running', running: 2 }), 'win32')).toMatchObject({
      tooltip: 'agentgo · 运行中（2）',
      statusLabel: '状态：运行中（2）',
    });
    expect(
      trayPresentation(status({ state: 'blocked', running: 2, blocked: 1 }), 'linux'),
    ).toMatchObject({
      tooltip: 'agentgo · 待确认（1） · 运行中（2）',
      statusLabel: '状态：待确认（1） · 运行中（2）',
    });
    expect(trayPresentation(status({ state: 'offline' }), 'darwin')).toMatchObject({
      tooltip: 'agentgo · Daemon 未连接',
      statusLabel: '状态：Daemon 未连接',
    });
  });

  it('英文状态、tooltip 与菜单文案', () => {
    expect(
      trayPresentation(status({ state: 'blocked', blocked: 1, language: 'en' }), 'darwin'),
    ).toMatchObject({
      tooltip: 'agentgo · Waiting for approval (1)',
      statusLabel: 'Status: Waiting for approval (1)',
      showLabel: 'Show main window',
      quitLabel: 'Quit agentgo',
    });
    expect(
      trayPresentation(status({ state: 'offline', language: 'en' }), 'win32'),
    ).toMatchObject({
      tooltip: 'agentgo · Daemon offline',
      statusLabel: 'Status: Daemon offline',
    });
  });
});

describe('[desktop-shell/tray-language-switch] 托盘文案跟随语言', () => {
  it('同一状态在两种语言下使用共享文案表', () => {
    const current = status({ state: 'blocked', running: 2, blocked: 1 });
    const zhPresentation = trayPresentation(current, 'darwin');
    const enPresentation = trayPresentation({ ...current, language: 'en' }, 'darwin');
    expect(zhPresentation.statusLabel).toBe('状态：待确认（1） · 运行中（2）');
    expect(enPresentation.statusLabel).toBe(
      'Status: Waiting for approval (1) · Running (2)',
    );
    expect(zhPresentation.showLabel).toBe('显示主窗口');
    expect(enPresentation.showLabel).toBe('Show main window');
    expect(zhPresentation.iconKey).toBe(enPresentation.iconKey);
  });

  it('初始缺省图标使用各平台的离线图', () => {
    expect(trayOfflineIconFileName('darwin')).toBe('trayOfflineTemplate.png');
    expect(trayOfflineIconFileName('win32')).toBe('tray-offline.png');
  });
});
