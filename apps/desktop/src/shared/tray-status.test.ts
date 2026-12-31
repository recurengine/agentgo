import { describe, expect, it } from 'vitest';
import {
  isTrayReport,
  isTrayStatus,
  trayStatusFromSummary,
} from './tray-status.js';

describe('[desktop-shell/tray-status] trayStatusFromSummary', () => {
  it('汇总流未连接或断开时上报 offline，且计数归零', () => {
    expect(trayStatusFromSummary(null, 'zh-CN')).toEqual({
      state: 'offline',
      running: 0,
      blocked: 0,
      language: 'zh-CN',
    });
  });

  it('等待确认优先于运行中，并同时保留两类计数', () => {
    expect(trayStatusFromSummary({ running: 2, pending: 1 }, 'en')).toEqual({
      state: 'blocked',
      running: 2,
      blocked: 1,
      language: 'en',
    });
  });

  it('只有运行中时上报 running，没有活跃会话时上报 idle', () => {
    expect(trayStatusFromSummary({ running: 1, pending: 0 }, 'zh-CN')).toMatchObject({
      state: 'running',
      running: 1,
    });
    expect(trayStatusFromSummary({ running: 0, pending: 0 }, 'zh-CN')).toMatchObject({
      state: 'idle',
      running: 0,
      blocked: 0,
    });
  });
});

describe('[desktop-shell/tray-status] isTrayStatus', () => {
  it('接受合法的托盘状态载荷', () => {
    expect(
      isTrayStatus({ state: 'blocked', running: 2, blocked: 1, language: 'zh-CN' }),
    ).toBe(true);
    expect(isTrayStatus({ state: 'idle', running: 0, blocked: 0, language: 'en' })).toBe(
      true,
    );
  });

  it('拒绝未知状态、负数/非整数计数与未知语言', () => {
    expect(isTrayStatus({ state: 'busy', running: 0, blocked: 0, language: 'zh-CN' })).toBe(
      false,
    );
    expect(isTrayStatus({ state: 'idle', running: -1, blocked: 0, language: 'zh-CN' })).toBe(
      false,
    );
    expect(isTrayStatus({ state: 'idle', running: 0.5, blocked: 0, language: 'zh-CN' })).toBe(
      false,
    );
    expect(isTrayStatus({ state: 'idle', running: 0, blocked: 0, language: 'fr' })).toBe(
      false,
    );
    expect(isTrayStatus(null)).toBe(false);
  });
});

describe('[desktop-shell/tray-status] isTrayReport', () => {
  const status = { state: 'running', running: 1, blocked: 0, language: 'zh-CN' };
  const representation = {
    size: 16,
    scale: 1,
    dataUrl: 'data:image/png;base64,AA==',
  };

  it('接受只带状态或带匹配结构图标的载荷', () => {
    expect(isTrayReport({ status })).toBe(true);
    expect(
      isTrayReport({
        status,
        icon: { key: 'colored:brand:green:1', representations: [representation] },
      }),
    ).toBe(true);
  });

  it('拒绝非 PNG、越界尺寸与非法缩放', () => {
    expect(
      isTrayReport({
        status,
        icon: {
          key: 'colored:brand:green:1',
          representations: [{ ...representation, dataUrl: 'data:image/svg+xml;base64,AA==' }],
        },
      }),
    ).toBe(false);
    expect(
      isTrayReport({
        status,
        icon: {
          key: 'colored:brand:green:1',
          representations: [{ ...representation, size: 128 }],
        },
      }),
    ).toBe(false);
    expect(
      isTrayReport({
        status,
        icon: {
          key: 'colored:brand:green:1',
          representations: [{ ...representation, scale: 3 }],
        },
      }),
    ).toBe(false);
  });
});
