import { describe, expect, it, vi } from 'vitest';
import type {
  TrayIconAsset,
  TrayIconRepresentation,
  TrayStatus,
} from '../shared/tray-status.js';
import {
  trayIconKey,
  trayIconTargets,
  trayIconVisual,
  type TrayIconVisual,
} from '../shared/tray-visual.js';
import {
  createTray,
  type TrayBackend,
  type TrayImageLike,
  type TrayLike,
  type TrayMenuTemplateItem,
} from './tray.js';

class FakeImage implements TrayImageLike {
  template = false;
  constructor(
    readonly source: string,
    readonly representations: readonly TrayIconRepresentation[] = [],
  ) {}
  setTemplateImage(value: boolean): void {
    this.template = value;
  }
}

class FakeTray implements TrayLike {
  image: FakeImage;
  title = '';
  tooltip = '';
  menu: TrayMenuTemplateItem[] | null = null;
  destroyed = false;
  clickHandler: (() => void) | null = null;
  imageUpdates = 0;
  constructor(image: TrayImageLike) {
    this.image = image as FakeImage;
  }
  setImage(image: TrayImageLike): void {
    this.image = image as FakeImage;
    this.imageUpdates += 1;
  }
  setTitle(title: string): void {
    this.title = title;
  }
  setToolTip(tooltip: string): void {
    this.tooltip = tooltip;
  }
  setContextMenu(menu: unknown): void {
    this.menu = menu as TrayMenuTemplateItem[];
  }
  on(event: 'click', listener: () => void): void {
    if (event === 'click') this.clickHandler = listener;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

function fakeBackend(): { backend: TrayBackend; trays: FakeTray[] } {
  const trays: FakeTray[] = [];
  return {
    trays,
    backend: {
      loadImage: (path) => new FakeImage(path),
      loadIcon: (representations) => new FakeImage('generated', representations),
      createTray: (image) => {
        const tray = new FakeTray(image);
        trays.push(tray);
        return tray;
      },
      buildMenu: (template) => template,
    },
  };
}

function status(overrides: Partial<TrayStatus> = {}): TrayStatus {
  return { state: 'idle', running: 0, blocked: 0, language: 'zh-CN', ...overrides };
}

function iconFor(current: TrayStatus, platform: NodeJS.Platform): TrayIconAsset {
  const visual: TrayIconVisual = trayIconVisual(current, platform);
  return {
    key: trayIconKey(visual),
    representations: trayIconTargets(visual, platform).map((target) => ({
      ...target,
      dataUrl: 'data:image/png;base64,AA==',
    })),
  };
}

describe('[desktop-shell/tray-status] createTray', () => {
  it('macOS 初始为 offline 模板图，标题为空', () => {
    const { backend, trays } = fakeBackend();
    const handle = createTray({
      assetsDir: '/app/resources/brand/tray',
      backend,
      onShow: vi.fn(),
      onQuit: vi.fn(),
      platform: 'darwin',
    });
    const tray = trays[0];
    expect(tray?.tooltip).toBe('agentgo · Daemon 未连接');
    expect(tray?.image.source).toBe('/app/resources/brand/tray/trayOfflineTemplate.png');
    expect(tray?.image.template).toBe(true);
    expect(tray?.title).toBe('');
    expect(tray?.clickHandler).toBeNull();
    expect(handle.snapshot()).toEqual({
      status: { state: 'offline', running: 0, blocked: 0, language: 'zh-CN' },
      tooltip: 'agentgo · Daemon 未连接',
      iconKey: 'mac:offline',
      title: '',
    });
  });

  it('macOS 用标题显示数量，图标只区分正常与离线', () => {
    const { backend, trays } = fakeBackend();
    const handle = createTray({
      assetsDir: '/brand/tray',
      backend,
      onShow: vi.fn(),
      onQuit: vi.fn(),
      platform: 'darwin',
    });
    const tray = trays[0];
    if (tray === undefined) throw new Error('tray not created');

    const running = status({ state: 'running', running: 5 });
    handle.setStatus(running, iconFor(running, 'darwin'));
    expect(tray.title).toBe('5');
    expect(tray.image.source).toBe('generated');
    expect(tray.image.template).toBe(true);
    expect(tray.tooltip).toBe('agentgo · 运行中（5）');
    const imageUpdates = tray.imageUpdates;

    const more = status({ state: 'running', running: 6 });
    handle.setStatus(more, iconFor(more, 'darwin'));
    expect(tray.title).toBe('6');
    expect(tray.imageUpdates).toBe(imageUpdates);

    const mixed = status({ state: 'blocked', running: 5, blocked: 12 });
    handle.setStatus(mixed, iconFor(mixed, 'darwin'));
    expect(tray.title).toBe('12·17');
    expect(tray.imageUpdates).toBe(imageUpdates);
    expect(tray.tooltip).toBe('agentgo · 待确认（12） · 运行中（5）');

    const idle = status();
    handle.setStatus(idle, iconFor(idle, 'darwin'));
    expect(tray.title).toBe('');

    const offline = status({ state: 'offline' });
    handle.setStatus(offline, iconFor(offline, 'darwin'));
    expect(tray.title).toBe('');
    expect(tray.imageUpdates).toBe(imageUpdates + 1);
    expect(tray.image.template).toBe(true);
  });

  it('Windows / Linux 保留底图并用角标显示数量，忽略不匹配或残缺的图', () => {
    const { backend, trays } = fakeBackend();
    const handle = createTray({
      assetsDir: '/brand/tray',
      backend,
      onShow: vi.fn(),
      onQuit: vi.fn(),
      platform: 'win32',
    });
    const tray = trays[0];
    if (tray === undefined) throw new Error('tray not created');

    const mixed = status({ state: 'blocked', running: 5, blocked: 12 });
    handle.setStatus(mixed, iconFor(mixed, 'win32'));
    expect(tray.image.representations.length).toBe(2);
    expect(tray.image.template).toBe(false);
    expect(tray.image.representations[0]).toMatchObject({ size: 18, scale: 1 });
    expect(tray.tooltip).toBe('agentgo · 待确认（12） · 运行中（5）');

    const updates = tray.imageUpdates;
    const running = status({ state: 'running', running: 120 });
    handle.setStatus(running, {
      key: 'colored:brand:green:120',
      representations: iconFor(running, 'win32').representations,
    });
    expect(tray.imageUpdates).toBe(updates);

    const wrong = iconFor(status({ state: 'running', running: 1 }), 'win32');
    handle.setStatus(running, wrong);
    expect(tray.tooltip).toBe('agentgo · 运行中（120）');
    expect(tray.imageUpdates).toBe(updates);

    const expected = iconFor(running, 'win32');
    const incomplete = {
      key: expected.key,
      representations: expected.representations.slice(0, 1),
    };
    handle.setStatus(running, incomplete);
    expect(tray.imageUpdates).toBe(updates);

    handle.setStatus(running, expected);
    expect(tray.imageUpdates).toBe(updates + 1);
    expect(expected.key).toBe('colored:brand:green:99+');
  });

  it('菜单提供显示与退出，并接受语言切换', () => {
    const onShow = vi.fn();
    const onQuit = vi.fn();
    const { backend, trays } = fakeBackend();
    const handle = createTray({
      assetsDir: '/brand/tray',
      backend,
      onShow,
      onQuit,
      platform: 'linux',
    });
    const tray = trays[0];
    if (tray === undefined) throw new Error('tray not created');

    handle.setStatus(status({ state: 'blocked', blocked: 1 }));
    expect(tray.menu?.map((item) => item.label)).toEqual([
      '状态：待确认（1）',
      undefined,
      '显示主窗口',
      '退出 agentgo',
    ]);
    tray.menu?.[2]?.click?.();
    expect(onShow).toHaveBeenCalledOnce();
    tray.menu?.[3]?.click?.();
    expect(onQuit).toHaveBeenCalledOnce();

    handle.setStatus(status({ state: 'blocked', blocked: 1, language: 'en' }));
    expect(tray.tooltip).toBe('agentgo · Waiting for approval (1)');
  });
});
