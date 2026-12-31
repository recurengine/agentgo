import { describe, expect, it } from 'vitest';
import {
  androidArtifactName,
  buildArtifactStem,
  buildInfoFromParts,
  buildInfoShell,
  desktopArtifactName,
  desktopArtifactTemplate,
  formatBuildTime,
  iosArtifactName,
  releaseTag,
  shellQuote,
  standaloneArtifactName,
} from './build-info.mjs';

const commit = '32f5491d3e4a5b6c7d8e9f0a1b2c3d4e5f607182';

function sample(overrides = {}) {
  return buildInfoFromParts({
    version: '0.1.0',
    commit,
    branch: 'dev',
    dirty: false,
    now: new Date('2026-11-30T08:45:12Z'),
    ...overrides,
  });
}

describe('[release-distribution/build-metadata] 构建元数据', () => {
  it('生成完整字段与 12 位短提交', () => {
    const info = sample();
    expect(info.schemaVersion).toBe(1);
    expect(info.version).toBe('0.1.0');
    expect(info.commit).toBe(commit);
    expect(info.commitShort).toBe('32f5491d3e4a');
    expect(info.branch).toBe('dev');
    expect(info.dirty).toBe(false);
    expect(info.buildTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  });

  it('按指定时区偏移格式化构建时间', () => {
    const date = new Date('2026-11-30T08:45:12Z');
    expect(formatBuildTime(date, -480)).toBe('2026-11-30T16:45:12+08:00');
    expect(formatBuildTime(date, 300)).toBe('2026-11-30T03:45:12-05:00');
  });

  it('拒绝缺失版本或非法提交', () => {
    expect(() => buildInfoFromParts({ version: '', commit, branch: 'dev', dirty: false })).toThrow();
    expect(() =>
      buildInfoFromParts({ version: '0.1.0', commit: 'abc', branch: 'dev', dirty: false }),
    ).toThrow();
  });

  it('空分支回退 detached', () => {
    expect(sample({ branch: '' }).branch).toBe('detached');
  });

});

describe('[release-distribution/dirty-build-guard] 未提交标记', () => {
  it('dirty 时 tag 与 APK 名带 -dirty', () => {
    const info = sample({ dirty: true });
    expect(releaseTag(info)).toBe('v0.1.0-32f5491d3e4a-dirty');
    expect(androidArtifactName(info)).toBe('agentgo-0.1.0-32f5491d3e4a-dirty-android.apk');
    expect(iosArtifactName(info)).toBe('agentgo-0.1.0-32f5491d3e4a-dirty-ios.ipa');
  });

  it('clean 时不带后缀', () => {
    const info = sample();
    expect(releaseTag(info)).toBe('v0.1.0-32f5491d3e4a');
    expect(androidArtifactName(info)).toBe('agentgo-0.1.0-32f5491d3e4a-android.apk');
    expect(iosArtifactName(info)).toBe('agentgo-0.1.0-32f5491d3e4a-ios.ipa');
  });
});

describe('[release-distribution/local-release-pipeline] 桌面端与 standalone 产物名', () => {
  it('桌面端产物名沿用版本与短提交', () => {
    const info = sample({ dirty: true });
    expect(buildArtifactStem(info)).toBe('agentgo-0.1.0-32f5491d3e4a-dirty');
    expect(desktopArtifactName(info, 'mac', 'arm64', 'dmg')).toBe(
      'agentgo-0.1.0-32f5491d3e4a-dirty-mac-arm64.dmg',
    );
    expect(desktopArtifactName(info, 'win', 'x64', 'exe')).toBe(
      'agentgo-0.1.0-32f5491d3e4a-dirty-win-x64.exe',
    );
    expect(desktopArtifactName(info, 'linux', 'x64', 'AppImage')).toBe(
      'agentgo-0.1.0-32f5491d3e4a-dirty-linux-x64.AppImage',
    );
    expect(desktopArtifactName(info, 'linux', 'x64', 'deb')).toBe(
      'agentgo-0.1.0-32f5491d3e4a-dirty-linux-x64.deb',
    );
  });

  it('桌面端模板保留 electron-builder 宏', () => {
    expect(desktopArtifactTemplate(sample())).toBe(
      'agentgo-0.1.0-32f5491d3e4a-${os}-${arch}.${ext}',
    );
  });

  it('standalone 产物名包含平台与架构', () => {
    const info = sample();
    expect(standaloneArtifactName(info, 'darwin', 'arm64')).toBe(
      'agentgo-0.1.0-32f5491d3e4a-darwin-arm64-standalone.tar.gz',
    );
    expect(standaloneArtifactName(sample({ dirty: true }), 'linux', 'x64')).toBe(
      'agentgo-0.1.0-32f5491d3e4a-dirty-linux-x64-standalone.tar.gz',
    );
  });
});

describe('[release-distribution/local-release-pipeline] 构建元数据 shell 输出', () => {
  it('安全转义单引号与特殊字符', () => {
    expect(shellQuote("it's $HOME")).toBe("'it'\\''s $HOME'");
    expect(shellQuote('line1\nline2')).toBe("'line1\nline2'");
  });

  it('导出构建元数据与产物名', () => {
    const output = buildInfoShell(sample({ dirty: true }));
    expect(output).toContain('AGENTGO_BUILD_VERSION=\'0.1.0\'');
    expect(output).toContain('AGENTGO_BUILD_DIRTY=\'true\'');
    expect(output).toContain('AGENTGO_RELEASE_TAG=\'v0.1.0-32f5491d3e4a-dirty\'');
    expect(output).toContain(
      'AGENTGO_ANDROID_ARTIFACT_NAME=\'agentgo-0.1.0-32f5491d3e4a-dirty-android.apk\'',
    );
    expect(output).toContain(
      'AGENTGO_IOS_ARTIFACT_NAME=\'agentgo-0.1.0-32f5491d3e4a-dirty-ios.ipa\'',
    );
    expect(output).toContain(
      'AGENTGO_ARTIFACT_STEM=\'agentgo-0.1.0-32f5491d3e4a-dirty\'',
    );
    expect(output).toContain(
      'AGENTGO_DESKTOP_ARTIFACT_TEMPLATE=\'agentgo-0.1.0-32f5491d3e4a-dirty-${os}-${arch}.${ext}\'',
    );
    expect(output).toContain('AGENTGO_BUILD_INFO_JSON=\'{');
  });
});
