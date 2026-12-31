import { describe, expect, it } from 'vitest';
import manifest from '../../package.json';
import {
  aboutVersion,
  formatBuildTime,
  formatGitVersion,
  parseBuildInfo,
} from './index.js';

const info = {
  schemaVersion: 1,
  version: '0.1.0',
  commit: '32f5491d3e4a5b6c7d8e9f0a1b2c3d4e5f607182',
  commitShort: '32f5491d3e4a',
  branch: 'dev',
  buildTime: '2026-11-30T16:45:12+08:00',
  dirty: false,
};

describe('[release-distribution/build-metadata] 构建信息解析', () => {
  it('解析合法元数据并补默认 schemaVersion', () => {
    expect(parseBuildInfo(info)).toEqual(info);
    expect(parseBuildInfo({ ...info, schemaVersion: undefined })).toEqual({
      ...info,
      schemaVersion: 1,
    });
  });

  it('缺失或非法字段回退 null', () => {
    expect(parseBuildInfo(null)).toBeNull();
    expect(parseBuildInfo('x')).toBeNull();
    expect(parseBuildInfo({ version: '0.1.0' })).toBeNull();
    expect(parseBuildInfo({ ...info, buildTime: '' })).toBeNull();
  });

  it('格式化版本、Git 与构建时间', () => {
    expect(aboutVersion(info)).toBe('0.1.0');
    expect(aboutVersion(null)).toBe(manifest.version);
    const labels = { dev: '开发环境', dirtySuffix: '（有未提交修改）' };
    expect(formatGitVersion(info, labels)).toBe('dev @ 32f5491d3e4a');
    expect(formatGitVersion({ ...info, dirty: true }, labels)).toBe(
      'dev @ 32f5491d3e4a（有未提交修改）',
    );
    expect(formatGitVersion(null, labels)).toBe('开发环境');
    expect(formatBuildTime(info, labels)).toBe('2026-11-30T16:45:12+08:00');
    expect(formatBuildTime(null, labels)).toBe('开发环境');
    expect(formatGitVersion(null, { dev: 'Development build', dirtySuffix: ' (dirty)' })).toBe(
      'Development build',
    );
  });
});
