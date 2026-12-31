import { describe, expect, it } from 'vitest';
import {
  applyCheckFailure,
  buildForcedUpdateHeaders,
  buildForcedUpdateRequest,
  applyForcedCheckResult,
  applyUpdateCheckResult,
  failUpdate,
  initialUpdateState,
  isHttpsUrl,
  isUpdateRequired,
  isValidDownloadTarget,
  mapForcedCheckResponse,
  mapUpdateCheckResponse,
  startDownload,
  updateDownloadProgress,
  type UpdateTarget,
} from './index.js';

const target: UpdateTarget = {
  version: '0.2.0',
  tag: 'v0.2.0-abc',
  arch: 'arm64',
  format: 'apk',
  fileName: 'agentgo.apk',
  sizeBytes: 100,
  sha256: 'a'.repeat(64),
  downloadUrl: 'https://downloads.example.com/agentgo.apk?q-signature=x',
  installUrl: '',
};

describe('update state', () => {
  it('强制升级检查要求升级时进入门禁，且升级失败不会解除', () => {
    const state = applyForcedCheckResult(initialUpdateState('0.1.0'), {
      required: true,
      latest: target,
    });
    expect(state.status).toBe('available');
    expect(isUpdateRequired(state)).toBe(true);
    expect(isUpdateRequired(failUpdate(startDownload(state), 'download failed'))).toBe(true);
  });

  it('强制升级检查不要求升级时解除门禁', () => {
    const required = applyForcedCheckResult(initialUpdateState('0.1.0'), {
      required: true,
      latest: target,
    });
    const checked = applyForcedCheckResult(required, { required: false, latest: null });
    expect(checked.status).toBe('up-to-date');
    expect(isUpdateRequired(checked)).toBe(false);
    expect(checked.latest).toBeNull();
  });

  it('检查更新发现新版本时展示最新目标', () => {
    const checked = applyUpdateCheckResult(initialUpdateState('0.1.0'), {
      updateAvailable: true,
      latest: target,
    });
    expect(checked.status).toBe('available');
    expect(checked.latest).toEqual(target);
  });

  it('手动检查失败保留已有结果', () => {
    const state = applyCheckFailure(initialUpdateState('0.1.0'), 'offline');
    expect(state.status).toBe('error');
    expect(state.error).toBe('offline');
  });

  it('下载进度被限制在 0 到 1', () => {
    const state = updateDownloadProgress(applyUpdateCheckResult(initialUpdateState('0.1.0'), {
      updateAvailable: true, latest: target,
    }), 2);
    expect(state.progress).toBe(1);
    expect(updateDownloadProgress(state, -1).progress).toBe(0);
  });
});

describe('update target validation', () => {
  it('只接受 HTTPS 下载地址和完整摘要', () => {
    expect(isValidDownloadTarget(target, 'android')).toBe(true);
    expect(isValidDownloadTarget({ ...target, downloadUrl: 'http://example.com/a' }, 'android')).toBe(false);
    expect(isValidDownloadTarget({ ...target, sha256: 'abc' }, 'android')).toBe(false);
    expect(isHttpsUrl('https://apps.apple.com/app/id1')).toBe(true);
  });

  it('iOS 使用 App Store 地址', () => {
    expect(isValidDownloadTarget({ ...target, downloadUrl: '', installUrl: 'https://apps.apple.com/app/id1' }, 'ios')).toBe(true);
    expect(isValidDownloadTarget({ ...target, downloadUrl: '', installUrl: '' }, 'ios')).toBe(false);
  });

  it('解析强制升级和检查更新响应', () => {
    expect(mapForcedCheckResponse({ required: true, latest: {
      $typeName: 'server.AppUpdateTarget',
      version: '0.2.0', tag: 'v0.2.0', arch: 'arm64', format: 'apk',
      fileName: 'a.apk', sizeBytes: 2n, sha256: 'b'.repeat(64), downloadUrl: target.downloadUrl, installUrl: '',
    } } as never)).toMatchObject({ required: true, latest: { sizeBytes: 2, version: '0.2.0' } });
    expect(mapUpdateCheckResponse({ updateAvailable: true, latest: {
      $typeName: 'server.AppUpdateTarget',
      version: '0.2.0', tag: 'v0.2.0', arch: 'arm64', format: 'apk',
      fileName: 'a.apk', sizeBytes: 2n, sha256: 'b'.repeat(64), downloadUrl: target.downloadUrl, installUrl: '',
    } } as never)).toMatchObject({ updateAvailable: true, latest: { sizeBytes: 2, version: '0.2.0' } });
  });
});

describe('update client profile headers', () => {
  it('桌面端请求头包含安装标识、系统与版本，不含电脑列表', () => {
    expect(
      buildForcedUpdateHeaders({ installId: ' device-1 ', os: ' darwin ', osVersion: ' 25.0 ' }),
    ).toEqual({
      'x-device-id': 'device-1',
      'x-os': 'darwin',
      'x-os-version': '25.0',
    });
  });

  it('移动端携带电脑列表，空数组发送空值', () => {
    expect(
      buildForcedUpdateHeaders({
        installId: 'device-2',
        os: 'ios',
        osVersion: '26.0',
        computerIds: ['11', '22'],
      }),
    ).toEqual({
      'x-device-id': 'device-2',
      'x-os': 'ios',
      'x-os-version': '26.0',
      'x-computer-ids': '11,22',
    });
    expect(
      buildForcedUpdateHeaders({
        installId: 'device-2',
        os: 'android',
        osVersion: '16',
        computerIds: [],
      }),
    ).toMatchObject({ 'x-computer-ids': '' });
  });

  it('缺少安装标识时不下发请求头', () => {
    expect(buildForcedUpdateHeaders(undefined)).toBeUndefined();
    expect(buildForcedUpdateHeaders({ installId: '', os: 'darwin', osVersion: '25.0' })).toBeUndefined();
  });

  it('构造强制升级请求消息', () => {
    const request = buildForcedUpdateRequest({
      platform: 'macos',
      arch: 'arm64',
      format: 'zip',
      currentVersion: '0.1.0',
    });
    expect(request.arch).toBe('arm64');
    expect(request.currentVersion).toBe('0.1.0');
  });
});
