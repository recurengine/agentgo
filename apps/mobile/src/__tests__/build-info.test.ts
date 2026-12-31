import { getBuildInfo } from '../build-info';

const sample = JSON.stringify({
  schemaVersion: 1,
  version: '0.1.0',
  commit: '32f5491d3e4a5b6c7d8e9f0a1b2c3d4e5f607182',
  commitShort: '32f5491d3e4a',
  branch: 'dev',
  buildTime: '2026-11-30T16:45:12+08:00',
  dirty: false,
});

describe('[mobile-workspace/settings-about-build-info] 构建信息读取', () => {
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_AGENTGO_BUILD_INFO_JSON;
  });

  it('读取 Metro 内联的 JSON', () => {
    process.env.EXPO_PUBLIC_AGENTGO_BUILD_INFO_JSON = sample;
    expect(getBuildInfo()).toMatchObject({
      version: '0.1.0',
      commitShort: '32f5491d3e4a',
      branch: 'dev',
      dirty: false,
    });
  });

  it('缺失或非法 JSON 回退 null', () => {
    expect(getBuildInfo()).toBeNull();
    process.env.EXPO_PUBLIC_AGENTGO_BUILD_INFO_JSON = '{not json';
    expect(getBuildInfo()).toBeNull();
  });
});
