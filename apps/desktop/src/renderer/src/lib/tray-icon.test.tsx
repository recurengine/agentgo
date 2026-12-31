import { afterEach, describe, expect, it, vi } from 'vitest';
import logoSource from '../../../../../../logo.svg?raw';
import type { TrayIconVisual } from '../../../shared/tray-visual.js';
import {
  createTrayIconCache,
  paintTrayIcon,
  type TrayIconPainter,
} from './tray-icon.js';

function fakePainter(): {
  painter: TrayIconPainter;
  calls: Array<{ visual: TrayIconVisual; size: number; scale: number }>;
} {
  const calls: Array<{ visual: TrayIconVisual; size: number; scale: number }> = [];
  return {
    calls,
    painter: {
      paint(visual, size, scale) {
        calls.push({ visual, size, scale });
        return `data:image/png;base64,${String(size)}-${String(scale)}`;
      },
    },
  };
}

describe('[desktop-shell/tray-status] 托盘图标绘制', () => {
  it('Windows / Linux 按平台尺寸画 1x 与 2x 两张，同一描述命中缓存', () => {
    const { painter, calls } = fakePainter();
    const cache = createTrayIconCache(painter);
    const visual: TrayIconVisual = {
      kind: 'colored',
      base: 'brand',
      badge: { tone: 'yellow', label: '12' },
    };
    const first = cache.get(visual, 'win32');
    const second = cache.get(visual, 'win32');
    expect(first).toBe(second);
    expect(calls.length).toBe(2);
    expect(calls.map((call) => `${String(call.size)}@${String(call.scale)}`)).toEqual([
      '18@1',
      '18@2',
    ]);
    expect(first?.key).toBe('colored:brand:yellow:12');
    expect(first?.representations[0]).toEqual({
      size: 18,
      scale: 1,
      dataUrl: 'data:image/png;base64,18-1',
    });
  });

  it('macOS 只画 18 逻辑像素的正常或离线模板图，计数不触发重画', () => {
    const { painter, calls } = fakePainter();
    const cache = createTrayIconCache(painter);
    const visual: TrayIconVisual = { kind: 'mac', tone: 'normal' };
    expect(
      cache
        .get(visual, 'darwin')
        ?.representations.map((item) => `${String(item.size)}@${String(item.scale)}`),
    ).toEqual(['18@1', '18@2']);
    cache.get(visual, 'darwin');
    expect(calls.length).toBe(2);
    cache.get({ kind: 'mac', tone: 'offline' }, 'darwin');
    expect(calls.length).toBe(4);
  });

  it('无法绘制时不产出残缺图标', () => {
    const cache = createTrayIconCache({ paint: () => null });
    expect(cache.get({ kind: 'mac', tone: 'normal' }, 'darwin')).toBeNull();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface PaintRecord {
  logo: { path: string; rule: CanvasFillRule; style: string; alpha: number } | null;
  shapes: Array<{ style: string; composite: string }>;
  texts: Array<{ text: string; font: string; fill: string }>;
}

function recordPaint(visual: TrayIconVisual): PaintRecord {
  let drawnPath = '';
  vi.stubGlobal(
    'Path2D',
    class Path2DStub {
      constructor(d: string) {
        drawnPath = d;
      }
    },
  );
  const record: PaintRecord = { logo: null, shapes: [], texts: [] };
  const state = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
  };
  const stack: Array<typeof state> = [];
  const context = {
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(value: number) {
      state.globalAlpha = value;
    },
    get globalCompositeOperation() {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(value: string) {
      state.globalCompositeOperation = value;
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(value: string) {
      state.fillStyle = value;
    },
    get font() {
      return state.font;
    },
    set font(value: string) {
      state.font = value;
    },
    get textAlign() {
      return state.textAlign;
    },
    set textAlign(value: string) {
      state.textAlign = value;
    },
    get textBaseline() {
      return state.textBaseline;
    },
    set textBaseline(value: string) {
      state.textBaseline = value;
    },
    save(): void {
      stack.push({ ...state });
    },
    restore(): void {
      const previous = stack.pop();
      if (previous !== undefined) Object.assign(state, previous);
    },
    scale(): void {},
    translate(): void {},
    beginPath(): void {},
    moveTo(): void {},
    arcTo(): void {},
    closePath(): void {},
    fill(path?: unknown, rule?: CanvasFillRule): void {
      if (path !== undefined) {
        record.logo = {
          path: drawnPath,
          rule: rule ?? 'nonzero',
          style: String(state.fillStyle),
          alpha: state.globalAlpha,
        };
      } else {
        record.shapes.push({
          style: String(state.fillStyle),
          composite: state.globalCompositeOperation,
        });
      }
    },
    fillText(text: string): void {
      record.texts.push({ text, font: state.font, fill: String(state.fillStyle) });
    },
  };
  paintTrayIcon(context as unknown as CanvasRenderingContext2D, visual);
  return record;
}

describe('[desktop-shell/tray-status] 托盘图标使用 logo', () => {
  it('在线字标直接使用 logo.svg 的路径与 evenodd 规则，不铺背景块', () => {
    const painted = recordPaint({ kind: 'colored', base: 'brand', badge: null });
    const logoPath = /\bd="([^"]+)"/.exec(logoSource)?.[1]?.trim();
    expect(painted.logo).toMatchObject({
      path: logoPath,
      rule: 'evenodd',
      style: '#0159c3',
      alpha: 1,
    });
    expect(painted.shapes).toEqual([]);
    expect(painted.texts).toEqual([]);
  });

  it('运行中在字标上擦出透明留白后叠加绿色角标', () => {
    const painted = recordPaint({
      kind: 'colored',
      base: 'brand',
      badge: { tone: 'green', label: '7' },
    });
    expect(painted.logo?.style).toBe('#0159c3');
    expect(painted.shapes).toEqual([
      { style: '#000000', composite: 'destination-out' },
      { style: '#4ade80', composite: 'source-over' },
    ]);
    expect(painted.texts).toEqual([
      expect.objectContaining({
        text: '7',
        fill: '#063b24',
        font: expect.stringContaining('800 5.55px'),
      }),
    ]);
  });

  it('两位待确认使用黄色胶囊角标并缩小字号', () => {
    const painted = recordPaint({
      kind: 'colored',
      base: 'brand',
      badge: { tone: 'yellow', label: '12' },
    });
    expect(painted.shapes[1]?.style).toBe('#ffb020');
    expect(painted.texts[0]).toMatchObject({ text: '12', fill: '#092c55' });
    expect(painted.texts[0]?.font).toContain('800 4.95px');
  });

  it('离线字标灰显且无角标，不擦除字标', () => {
    const offline = recordPaint({ kind: 'colored', base: 'offline', badge: null });
    expect(offline.logo?.style).toBe('#808080');
    expect(offline.shapes).toEqual([]);
    expect(offline.texts).toEqual([]);
  });

  it('macOS 单色模板只有黑色字标，离线降低不透明度', () => {
    const normal = recordPaint({ kind: 'mac', tone: 'normal' });
    expect(normal.logo).toMatchObject({ rule: 'evenodd', style: '#000000', alpha: 1 });
    expect(normal.shapes).toEqual([]);
    expect(normal.texts).toEqual([]);
    const offline = recordPaint({ kind: 'mac', tone: 'offline' });
    expect(offline.logo?.alpha).toBe(0.45);
  });
});
