import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { BuildInfo } from '@agentgo/core/build-info';
import type { ForcedUpdateCheck, UpdateRequestOptions, UpdateTarget } from '@agentgo/client/updates';
import { createDesktopUpdater, resolveDesktopUpdateConfig } from './updater.js';
import type { InstallUpdateOptions } from './updater-install.js';

const buildInfo: BuildInfo = {
  schemaVersion: 1,
  version: '0.1.0',
  commit: 'a'.repeat(40),
  commitShort: 'aaaaaaaaaaaa',
  branch: 'dev',
  buildTime: '2026-01-01T00:00:00+08:00',
  dirty: false,
};

function target(content: Uint8Array): UpdateTarget {
  return {
    version: '0.2.0',
    tag: 'v0.2.0',
    arch: 'arm64',
    format: 'zip',
    fileName: 'agentgo.zip',
    sizeBytes: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
    downloadUrl: 'https://downloads.example.com/agentgo.zip',
    installUrl: '',
  };
}

function response(content: Uint8Array): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(content);
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

describe('desktop update configuration', () => {
  it('按平台选择安装格式，开发构建使用默认版本', () => {
    expect(resolveDesktopUpdateConfig(buildInfo, 'darwin', 'arm64', '')?.format).toBe('zip');
    expect(resolveDesktopUpdateConfig(buildInfo, 'win32', 'x64', '')?.format).toBe('exe');
    expect(resolveDesktopUpdateConfig(buildInfo, 'linux', 'x64', '')?.format).toBe('deb');
    expect(resolveDesktopUpdateConfig(buildInfo, 'linux', 'x64', '/opt/agentgo.AppImage')?.format).toBe('appimage');
    expect(resolveDesktopUpdateConfig(null, 'darwin', 'arm64')).toMatchObject({
      platform: 'macos',
      currentVersion: '1.0.0',
    });
    expect(resolveDesktopUpdateConfig(buildInfo, 'freebsd', 'x64')).toBeNull();
  });
});

describe('desktop updater', () => {
  it('启动检查失败时放行，并保留可重试状态', async () => {
    const updater = createDesktopUpdater({
      buildInfo,
      platform: 'darwin',
      arch: 'arm64',
      checkForced: async () => {
        throw new Error('offline');
      },
      checkUpdate: async () => ({ updateAvailable: false, latest: null }),
      quit: () => {},
      relaunch: () => {},
      onSnapshot: () => {},
    });
    updater.start();
    await vi.waitFor(() => expect(updater.snapshot().state.status).toBe('error'));
    expect(updater.snapshot().state.required).toBe(false);
  });

  it('启动后在后台异步检查，不阻塞应用启动', async () => {
    let resolveCheck!: (value: ForcedUpdateCheck) => void;
    const checkForced = vi.fn(
      () =>
        new Promise<ForcedUpdateCheck>((resolve) => {
          resolveCheck = resolve;
        }),
    );
    const updater = createDesktopUpdater({
      buildInfo,
      platform: 'darwin',
      arch: 'arm64',
      checkForced,
      checkUpdate: async () => ({ updateAvailable: false, latest: null }),
      quit: () => {},
      relaunch: () => {},
      onSnapshot: () => {},
    });
    updater.start();
    expect(checkForced).not.toHaveBeenCalled();
    expect(updater.snapshot().state.status).toBe('idle');
    await vi.waitFor(() => expect(checkForced).toHaveBeenCalledTimes(1));
    expect(updater.snapshot().state.status).toBe('checking');
    resolveCheck({ required: true, latest: target(new Uint8Array()) });
    await vi.waitFor(() => expect(updater.snapshot().state.required).toBe(true));
  });

  it('开发构建缺少 buildInfo 时仍按默认版本调用强制升级接口', async () => {
    let currentVersion = '';
    const updater = createDesktopUpdater({
      buildInfo: null,
      platform: 'darwin',
      arch: 'arm64',
      checkForced: async (options) => {
        currentVersion = options.currentVersion;
        return { required: false, latest: null };
      },
      checkUpdate: async () => ({ updateAvailable: false, latest: null }),
      quit: () => {},
      relaunch: () => {},
      onSnapshot: () => {},
    });
    updater.start();
    await vi.waitFor(() => expect(currentVersion).toBe('1.0.0'));
  });

  it('启动时调用强制升级接口，下载校验通过后交给安装器', async () => {
    const content = new TextEncoder().encode('verified installer bytes');
    const expected = target(content);
    let downloaded: InstallUpdateOptions | null = null;
    const checks: ForcedUpdateCheck = { required: true, latest: expected };
    const checkForced = async (_options: UpdateRequestOptions): Promise<ForcedUpdateCheck> => checks;
    const updater = createDesktopUpdater({
      buildInfo,
      platform: 'darwin',
      arch: 'arm64',
      checkForced,
      checkUpdate: async () => ({ updateAvailable: false, latest: null }),
      fetchImpl: async () => response(content),
      install: async (options) => {
        downloaded = options;
        expect(await readFile(options.filePath)).toEqual(Buffer.from(content));
        await rm(dirname(options.filePath), { recursive: true, force: true });
      },
      quit: () => {},
      relaunch: () => {},
      onSnapshot: () => {},
    });
    updater.start();
    await vi.waitFor(() => expect(updater.snapshot().state.required).toBe(true));
    await updater.startUpdate();
    expect(downloaded).not.toBeNull();
    expect(updater.snapshot().state.status).toBe('installing');

    const broken = createDesktopUpdater({
      buildInfo,
      platform: 'darwin',
      arch: 'arm64',
      checkForced,
      checkUpdate: async () => ({ updateAvailable: false, latest: null }),
      fetchImpl: async () => response(new TextEncoder().encode('tampered bytes!!!!')),
      install: async () => {
        throw new Error('installer must not run');
      },
      quit: () => {},
      relaunch: () => {},
      onSnapshot: () => {},
    });
    broken.start();
    await vi.waitFor(() => expect(broken.snapshot().state.required).toBe(true));
    await broken.startUpdate();
    expect(broken.snapshot().state.status).toBe('error');
    expect(broken.snapshot().state.required).toBe(true);
  });

  it('打开设置检查更新时调用检查更新接口并展示最新版本', async () => {
    const expected = target(new Uint8Array());
    let forcedCalled = false;
    let updateCalled = false;
    const updater = createDesktopUpdater({
      buildInfo,
      platform: 'darwin',
      arch: 'arm64',
      checkForced: async () => {
        forcedCalled = true;
        return { required: false, latest: null };
      },
      checkUpdate: async () => {
        updateCalled = true;
        return { updateAvailable: true, latest: expected };
      },
      quit: () => {},
      relaunch: () => {},
      onSnapshot: () => {},
    });
    await updater.checkNow();
    expect(updateCalled).toBe(true);
    expect(forcedCalled).toBe(false);
    expect(updater.snapshot().state.latest?.version).toBe('0.2.0');
  });
});

describe('[app-updates/stop-daemon-before-install] 安装前停止本机 Daemon', () => {
  it('校验通过后按 stop → install 顺序执行，停止失败不阻断安装', async () => {
    const content = new TextEncoder().encode('verified installer bytes');
    const expected = target(content);
    const calls: string[] = [];
    const updater = createDesktopUpdater({
      buildInfo,
      platform: 'darwin',
      arch: 'arm64',
      checkForced: async () => ({ required: true, latest: expected }),
      checkUpdate: async () => ({ updateAvailable: false, latest: null }),
      fetchImpl: async () => response(content),
      stopDaemon: async () => {
        calls.push('stop');
        throw new Error('daemon is not running');
      },
      install: async (options) => {
        calls.push('install');
        await rm(dirname(options.filePath), { recursive: true, force: true });
      },
      quit: () => {},
      relaunch: () => {},
      onSnapshot: () => {},
    });
    updater.start();
    await vi.waitFor(() => expect(updater.snapshot().state.required).toBe(true));
    await updater.startUpdate();
    expect(calls).toEqual(['stop', 'install']);
    expect(updater.snapshot().state.status).toBe('installing');
  });

  it('下载校验失败时不停止 Daemon', async () => {
    const stopDaemon = vi.fn(async () => undefined);
    const broken = createDesktopUpdater({
      buildInfo,
      platform: 'darwin',
      arch: 'arm64',
      checkForced: async () => ({
        required: true,
        latest: target(new TextEncoder().encode('verified installer bytes')),
      }),
      checkUpdate: async () => ({ updateAvailable: false, latest: null }),
      fetchImpl: async () => response(new TextEncoder().encode('tampered bytes!!!!')),
      stopDaemon,
      install: async () => {
        throw new Error('installer must not run');
      },
      quit: () => {},
      relaunch: () => {},
      onSnapshot: () => {},
    });
    broken.start();
    await vi.waitFor(() => expect(broken.snapshot().state.required).toBe(true));
    await broken.startUpdate();
    expect(stopDaemon).not.toHaveBeenCalled();
    expect(broken.snapshot().state.status).toBe('error');
  });
});
