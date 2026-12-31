import { describe, expect, it } from 'vitest';
import { DEFAULT_SERVER_URL } from '@agentgo/core/server-url';
import {
  defaultSettings,
  normalizeServerUrl,
  readSettings,
  resolveDevServerUrlOverride,
  resolveInitialServerUrl,
  resolveTheme,
  writeSettings,
} from './settings.js';
import { resolveServerStartup } from './server-config.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    dump: () => values,
  };
}

describe('[desktop-shell/theme-language] 主题与语言持久化', () => {
  it('默认跟随系统与简体中文', () => {
    const storage = memoryStorage();
    expect(readSettings(storage)).toEqual(defaultSettings);
  });

  it('写入后可读回', () => {
    const storage = memoryStorage();
    writeSettings(storage, { ...defaultSettings, theme: 'dark', language: 'en' });
    expect(readSettings(storage)).toMatchObject({ theme: 'dark', language: 'en' });
  });

  it('系统主题解析', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
  });
});

describe('[desktop-management/settings-tool-blocks] 显示工具调用块偏好', () => {
  it('默认关闭并从持久化值读取', () => {
    expect(readSettings(memoryStorage()).showToolCallBlocks).toBe(false);
    const storage = memoryStorage({
      'agentgo.desktop.settings': JSON.stringify({
        ...defaultSettings,
        showToolCallBlocks: true,
      }),
    });
    expect(readSettings(storage).showToolCallBlocks).toBe(true);
  });

  it('旧设置缺少字段时保持关闭', () => {
    const legacy: Record<string, unknown> = { ...defaultSettings };
    delete legacy.showToolCallBlocks;
    const storage = memoryStorage({
      'agentgo.desktop.settings': JSON.stringify(legacy),
    });
    expect(readSettings(storage).showToolCallBlocks).toBe(false);
  });
});

describe('[desktop-management/settings-server-normalize] 服务器地址规范化', () => {
  it('去除首尾空白与尾部斜杠并保留路径、端口与 IPv6', () => {
    expect(normalizeServerUrl('  http://127.0.0.1:8080/  ')).toBe('http://127.0.0.1:8080');
    expect(normalizeServerUrl('https://agentgo.example.com/base///')).toBe(
      'https://agentgo.example.com/base',
    );
    expect(normalizeServerUrl('HTTP://Example.COM:8080/')).toBe('http://example.com:8080');
    expect(normalizeServerUrl('http://[::1]:8080/')).toBe('http://[::1]:8080');
    expect(normalizeServerUrl('http://localhost')).toBe('http://localhost');
  });

  it('拒绝空值与非 http(s)、无主机、含空白/查询/片段/凭据的地址', () => {
    for (const raw of [
      '',
      '   ',
      null,
      undefined,
      'ftp://example.com',
      'http://',
      'http:///path',
      'http://exa mple.com',
      'http://example.com/?x=1',
      'http://example.com/#frag',
      'http://user:pass@example.com',
    ]) {
      expect(normalizeServerUrl(raw), String(raw)).toBeNull();
    }
  });
});

describe('[desktop-management/settings-server-no-local-storage] 服务器地址不写本地存储', () => {
  it('旧版本残留的地址字段与令牌字段被忽略并在写回时移除', () => {
    const storage = memoryStorage({
      'agentgo.desktop.settings': JSON.stringify({
        ...defaultSettings,
        serverUrl: 'https://api.example.com',
        serverUrlCustom: true,
        token: 'token-1',
      }),
    });
    const settings = readSettings(storage);
    expect(settings).toEqual(defaultSettings);
    expect('serverUrl' in settings).toBe(false);
    expect('serverUrlCustom' in settings).toBe(false);
    expect('token' in settings).toBe(false);

    writeSettings(storage, settings);
    const stored = JSON.parse(storage.getItem('agentgo.desktop.settings') ?? '{}');
    expect(stored).not.toHaveProperty('serverUrl');
    expect(stored).not.toHaveProperty('serverUrlCustom');
    expect(stored).not.toHaveProperty('token');
  });
});

describe('[desktop-management/settings-server-initial] 首屏初始地址', () => {
  it('开发覆盖优先于构建默认地址并规范化', () => {
    expect(
      resolveInitialServerUrl({
        devOverride: '  http://192.168.10.20:8080/  ',
        buildDefaultUrl: 'https://api.agentgo.club',
      }),
    ).toBe('http://192.168.10.20:8080');
  });

  it('无开发覆盖时使用构建默认地址', () => {
    expect(
      resolveInitialServerUrl({
        devOverride: null,
        buildDefaultUrl: 'https://api.agentgo.club/',
      }),
    ).toBe('https://api.agentgo.club');
  });

  it('都未提供或非法时回退开发默认地址', () => {
    expect(resolveInitialServerUrl()).toBe(DEFAULT_SERVER_URL);
    expect(
      resolveInitialServerUrl({ devOverride: 'ftp://example.com', buildDefaultUrl: '' }),
    ).toBe(DEFAULT_SERVER_URL);
  });

  it('只在 DEV 下读取 Vite env', () => {
    expect(
      resolveDevServerUrlOverride({
        DEV: true,
        VITE_AGENTGO_SERVER_URL: 'http://192.168.10.20:8080/',
      }),
    ).toBe('http://192.168.10.20:8080');
    expect(
      resolveDevServerUrlOverride({
        DEV: false,
        VITE_AGENTGO_SERVER_URL: 'http://192.168.10.20:8080',
      }),
    ).toBeNull();
    expect(resolveDevServerUrlOverride({})).toBeNull();
  });
});

describe('[desktop-management/settings-server-preference-startup] 启动对账', () => {
  it('Daemon 偏好优先于开发覆盖与构建默认地址', () => {
    expect(
      resolveServerStartup({
        daemonPreference: 'http://daemon-pref',
        daemonRuntime: 'http://daemon-runtime',
        devOverride: 'http://dev',
        buildDefaultUrl: 'https://api.agentgo.club',
      }),
    ).toEqual({
      effectiveUrl: 'http://daemon-pref',
      push: true,
    });
  });

  it('运行时已等于偏好时不推送', () => {
    expect(
      resolveServerStartup({
        daemonPreference: 'http://daemon-pref',
        daemonRuntime: 'http://daemon-pref',
        devOverride: null,
        buildDefaultUrl: 'https://api.agentgo.club',
      }),
    ).toEqual({
      effectiveUrl: 'http://daemon-pref',
      push: false,
    });
  });
});

describe('[desktop-management/settings-server-no-preference] 无偏好时的有效地址', () => {
  it('开发覆盖优先于构建默认地址与运行时', () => {
    expect(
      resolveServerStartup({
        daemonPreference: null,
        daemonRuntime: 'http://old',
        devOverride: 'http://dev',
        buildDefaultUrl: 'https://api.agentgo.club',
      }),
    ).toEqual({
      effectiveUrl: 'http://dev',
      push: true,
    });
  });

  it('发布构建默认地址覆盖旧版本留下的运行时地址', () => {
    expect(
      resolveServerStartup({
        daemonPreference: null,
        daemonRuntime: 'https://api.example.com',
        devOverride: null,
        buildDefaultUrl: 'https://api.agentgo.club',
      }),
    ).toEqual({
      effectiveUrl: 'https://api.agentgo.club',
      push: true,
    });
  });

  it('无构建默认地址时沿用 Daemon 运行时地址', () => {
    expect(
      resolveServerStartup({
        daemonPreference: null,
        daemonRuntime: 'http://127.0.0.1:10000',
        devOverride: null,
        buildDefaultUrl: null,
      }),
    ).toEqual({
      effectiveUrl: 'http://127.0.0.1:10000',
      push: false,
    });
  });

  it('运行时地址未知时回退开发默认地址', () => {
    expect(
      resolveServerStartup({
        daemonPreference: null,
        daemonRuntime: null,
        devOverride: null,
        buildDefaultUrl: null,
      }),
    ).toEqual({
      effectiveUrl: DEFAULT_SERVER_URL,
      push: true,
    });
  });
});

describe('[desktop-management/settings-server-stored-invalid] 非法持久化地址回退', () => {
  it('旧版本存储中的非法地址被忽略', () => {
    const storage = memoryStorage({
      'agentgo.desktop.settings': JSON.stringify({
        ...defaultSettings,
        serverUrl: 'ftp://example.com',
        serverUrlCustom: true,
      }),
    });
    expect(readSettings(storage)).toEqual(defaultSettings);
  });
});

describe('[desktop-management/settings-server-preference-seed] 本地自定义缓存写回偏好', () => {
  it('无偏好时本地自定义标记不再触发写回偏好', () => {
    const plan = resolveServerStartup({
      daemonPreference: null,
      daemonRuntime: 'http://127.0.0.1:10000',
      devOverride: null,
      buildDefaultUrl: 'https://api.agentgo.club',
    });
    expect(plan).toEqual({ effectiveUrl: 'https://api.agentgo.club', push: true });
    expect('savePreference' in plan).toBe(false);
  });
});
