import { afterEach, describe, expect, it, vi } from 'vitest';
import { messages as zh } from '@agentgo/i18n';
import manifest from '../../../../package.json';
import {
  aboutVersion,
  formatBuildTime,
  formatGitVersion,
  getDesktopBuildInfo,
  parseBuildInfo,
  resolveDesktopDefaultServerUrl,
} from './build-info.js';

const info = {
  schemaVersion: 1,
  version: '0.1.0',
  commit: '32f5491d3e4a5b6c7d8e9f0a1b2c3d4e5f607182',
  commitShort: '32f5491d3e4a',
  branch: 'dev',
  buildTime: '2026-11-30T16:45:12+08:00',
  dirty: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[desktop-management/settings-about-build-info] 关于页构建信息', () => {
  it('解析合法构建元数据', () => {
    expect(parseBuildInfo(info)).toEqual(info);
  });

  it('缺失或非法字段回退 null', () => {
    expect(parseBuildInfo(null)).toBeNull();
    expect(parseBuildInfo({ version: '0.1.0' })).toBeNull();
    expect(parseBuildInfo({ ...info, buildTime: '' })).toBeNull();
  });

  it('格式化 Git 版本与构建时间', () => {
    const labels = zh.common.buildInfo;
    expect(formatGitVersion(info, labels)).toBe('dev @ 32f5491d3e4a');
    expect(formatGitVersion({ ...info, dirty: true }, labels)).toBe(
      'dev @ 32f5491d3e4a（有未提交修改）',
    );
    expect(formatGitVersion(null, labels)).toBe('开发环境');
    expect(formatBuildTime(info, labels)).toBe('2026-11-30T16:45:12+08:00');
    expect(formatBuildTime(null, labels)).toBe('开发环境');
    expect(aboutVersion(null)).toBe(manifest.version);
  });

  it('读取构建时注入的全局常量', () => {
    vi.stubGlobal('__AGENTGO_BUILD_INFO__', info);
    expect(getDesktopBuildInfo()).toEqual(info);
    expect(getDesktopBuildInfo()).not.toBe(info);
  });

  it('未注入时返回 null', () => {
    expect(getDesktopBuildInfo()).toBeNull();
  });
});

describe('[desktop-management/settings-server-build-default] 构建默认服务器', () => {
  it('规范化构建时注入的地址', () => {
    vi.stubGlobal('__AGENTGO_DEFAULT_SERVER_URL__', ' http://127.0.0.1:10000/ ');
    expect(resolveDesktopDefaultServerUrl()).toBe('http://127.0.0.1:10000');
  });

  it('非法或缺失时回退 null', () => {
    expect(resolveDesktopDefaultServerUrl()).toBeNull();
    vi.stubGlobal('__AGENTGO_DEFAULT_SERVER_URL__', 'ftp://example.com');
    expect(resolveDesktopDefaultServerUrl()).toBeNull();
  });

});
