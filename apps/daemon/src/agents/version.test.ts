import { describe, expect, it } from 'vitest';
import { extractVersion, isNewerVersion, parseSemver } from './version.js';

describe('[agents-management/detect-version-format] Agent 版本格式', () => {
  it('只保留语义化版本号，去掉 CLI 名称与横幅文本', () => {
    expect(extractVersion('2.1.332 (Claude Code)')).toBe('2.1.332');
    expect(extractVersion('codex-cli 0.172.0')).toBe('0.172.0');
    expect(extractVersion('v1.2.3')).toBe('1.2.3');
    expect(extractVersion('no version here')).toBeNull();
  });

  it('保留 prerelease/build 后缀', () => {
    expect(extractVersion('0.2.2-rc.5')).toBe('0.2.2-rc.5');
    expect(extractVersion('dsh 1.0.0-beta.2+build.7')).toBe('1.0.0-beta.2+build.7');
  });

  it('版本比较仍按三段数值进行', () => {
    expect(parseSemver('codex-cli 0.172.0')).toEqual([0, 172, 0]);
    expect(isNewerVersion('0.172.0', '2.1.332')).toBe(false);
    expect(isNewerVersion('2.1.332', '0.172.0')).toBe(true);
  });
});
