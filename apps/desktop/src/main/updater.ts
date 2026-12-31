import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { aboutVersion, type BuildInfo } from '@agentgo/core/build-info';
import {
  applyCheckFailure,
  applyForcedCheckResult,
  applyUpdateCheckResult,
  beginCheck,
  failUpdate,
  initialUpdateState,
  isValidDownloadTarget,
  startDownload,
  startInstalling,
  startVerifying,
  updateDownloadProgress,
  type ForcedUpdateCheck,
  type UpdateCheck,
  type UpdatePlatform,
  type UpdateRequestOptions,
  type UpdateState,
  type UpdateTarget,
} from '@agentgo/client/updates';
import type { DesktopUpdateSnapshot } from '../shared/updates.js';
import { installDesktopUpdate, type InstallUpdateOptions } from './updater-install.js';

export interface DesktopUpdaterConfig {
  platform: UpdatePlatform;
  arch: string;
  format: string;
  currentVersion: string;
}

export interface DesktopUpdaterOptions {
  buildInfo: BuildInfo | null;
  platform?: NodeJS.Platform;
  arch?: string;
  appImagePath?: string;
  appBundlePath?: string;
  fetchImpl?: typeof fetch;
  checkForced: (options: UpdateRequestOptions) => Promise<ForcedUpdateCheck>;
  checkUpdate: (options: UpdateRequestOptions) => Promise<UpdateCheck>;
  install?: (options: InstallUpdateOptions) => Promise<void>;
  quit(): void;
  relaunch(): void;
  /** Best-effort local daemon stop before the platform installer replaces the app. */
  stopDaemon?: () => Promise<void>;
  onSnapshot(snapshot: DesktopUpdateSnapshot): void;
}

export interface DesktopUpdater {
  snapshot(): DesktopUpdateSnapshot;
  start(): void;
  checkNow(): Promise<void>;
  startUpdate(): Promise<void>;
}

function desktopPlatform(platform: NodeJS.Platform): UpdatePlatform | null {
  switch (platform) {
    case 'darwin':
      return 'macos';
    case 'win32':
      return 'windows';
    case 'linux':
      return 'linux';
    default:
      return null;
  }
}

export function resolveDesktopUpdateConfig(
  buildInfo: BuildInfo | null,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  appImagePath = '',
): DesktopUpdaterConfig | null {
  const currentVersion = aboutVersion(buildInfo).trim();
  if (currentVersion === '') return null;
  const updatePlatform = desktopPlatform(platform);
  if (updatePlatform === null) return null;
  const normalizedArch = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : null;
  if (normalizedArch === null) return null;
  const format =
    updatePlatform === 'macos'
      ? 'zip'
      : updatePlatform === 'windows'
        ? 'exe'
        : appImagePath !== ''
          ? 'appimage'
          : 'deb';
  return {
    platform: updatePlatform,
    arch: normalizedArch,
    format,
    currentVersion,
  };
}

function macBundlePath(execPath: string): string {
  const marker = execPath.indexOf('.app/');
  return marker < 0 ? '' : execPath.slice(0, marker + 4);
}

function errorMessage(caught: unknown): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : 'unknown error';
}

async function downloadUpdate(
  config: DesktopUpdaterConfig,
  target: UpdateTarget,
  fetchImpl: typeof fetch,
  onProgress: (progress: number) => void,
  onVerifying: () => void,
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'agentgo-update-'));
  const fileName = basename(target.fileName) || 'agentgo-update.bin';
  const filePath = join(directory, fileName);
  const response = await fetchImpl(target.downloadUrl);
  if (!response.ok) throw new Error(`download failed with HTTP ${response.status}`);
  if (response.url !== '' && !response.url.startsWith('https://')) {
    throw new Error('download was redirected away from HTTPS');
  }
  if (response.body === null) throw new Error('download response was empty');
  const reader = response.body.getReader();
  const output = createWriteStream(filePath);
  const hash = createHash('sha256');
  let received = 0;
  let lastPercent = -1;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      received += chunk.length;
      if (received > target.sizeBytes) throw new Error('downloaded package is larger than expected');
      hash.update(chunk);
      if (!output.write(chunk)) await once(output, 'drain');
      const percent = Math.floor((received * 100) / target.sizeBytes);
      if (percent !== lastPercent) {
        lastPercent = percent;
        onProgress(target.sizeBytes === 0 ? 0 : received / target.sizeBytes);
      }
    }
    onVerifying();
    await new Promise<void>((resolve, reject) => {
      output.end(() => resolve());
      output.once('error', reject);
    });
    if (received !== target.sizeBytes) throw new Error('downloaded package size does not match');
    if (hash.digest('hex') !== target.sha256) throw new Error('downloaded package checksum does not match');
    return filePath;
  } catch (error) {
    output.destroy();
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export function createDesktopUpdater(options: DesktopUpdaterOptions): DesktopUpdater {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const config = resolveDesktopUpdateConfig(
    options.buildInfo,
    platform,
    arch,
    options.appImagePath ?? process.env.APPIMAGE ?? '',
  );
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const checkForced = options.checkForced;
  const checkUpdateFn = options.checkUpdate;
  let state: UpdateState = initialUpdateState(config?.currentVersion ?? options.buildInfo?.version ?? '');
  let started = false;
  let checking = false;
  let updating = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTask: (() => Promise<void>) | null = null;

  const clearRetry = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    retryTask = null;
  };
  const scheduleRetry = (task: () => Promise<void>): void => {
    if (retryTimer !== null || config === null) return;
    retryTask = task;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      const next = retryTask;
      retryTask = null;
      void next?.();
    }, 30_000);
    retryTimer.unref?.();
  };

  const snapshot = (): DesktopUpdateSnapshot => ({
    supported: config !== null,
    canQuit: true,
    state,
  });
  const publish = (): void => {
    options.onSnapshot(snapshot());
  };
  const setState = (next: UpdateState): void => {
    state = next;
    publish();
  };
  const requestOptions = (): UpdateRequestOptions => {
    if (config === null) throw new Error('update is not configured');
    return {
      platform: config.platform,
      arch: config.arch,
      format: config.format,
      currentVersion: config.currentVersion,
    };
  };

  const runForcedCheck = async (): Promise<void> => {
    if (config === null || checking || updating) return;
    checking = true;
    setState(beginCheck(state));
    try {
      const result = await checkForced(requestOptions());
      clearRetry();
      setState(applyForcedCheckResult(state, result));
    } catch (caught) {
      setState(applyCheckFailure(state, errorMessage(caught)));
      scheduleRetry(runForcedCheck);
    } finally {
      checking = false;
    }
  };

  const runUpdateCheck = async (): Promise<void> => {
    if (config === null || checking || updating) return;
    checking = true;
    setState(beginCheck(state));
    try {
      const result = await checkUpdateFn(requestOptions());
      clearRetry();
      setState(applyUpdateCheckResult(state, result));
    } catch (caught) {
      setState(applyCheckFailure(state, errorMessage(caught)));
      scheduleRetry(runUpdateCheck);
    } finally {
      checking = false;
    }
  };

  const startUpdate = async (): Promise<void> => {
    if (config === null || updating) return;
    const forced = state.required;
    updating = true;
    try {
      let checked: UpdateState;
      let freshTarget: UpdateTarget | null;
      if (forced) {
        const result = await checkForced(requestOptions());
        checked = applyForcedCheckResult(state, result);
        freshTarget = result.required ? result.latest : null;
      } else {
        const result = await checkUpdateFn(requestOptions());
        checked = applyUpdateCheckResult(state, result);
        freshTarget = result.updateAvailable ? result.latest : null;
      }
      if (freshTarget === null) {
        setState(checked);
        return;
      }
      if (
        freshTarget.arch !== config.arch ||
        freshTarget.format !== config.format ||
        !isValidDownloadTarget(freshTarget, config.platform)
      ) {
        setState(failUpdate(checked, 'update target is not verifiable'));
        return;
      }
      setState(startDownload(checked));
      const filePath = await downloadUpdate(
        config,
        freshTarget,
        fetchImpl,
        (progress) => setState(updateDownloadProgress(state, progress)),
        () => setState(startVerifying(state)),
      );
      setState(startInstalling(state));
      if (options.stopDaemon !== undefined) {
        try {
          await options.stopDaemon();
        } catch {
          // Stopping the daemon is best-effort; the next desktop launch ensures it.
        }
      }
      const installer = options.install ?? installDesktopUpdate;
      const appImagePath = options.appImagePath ?? process.env.APPIMAGE;
      await installer({
        filePath,
        format: freshTarget.format,
        execPath: process.execPath,
        ...(appImagePath === undefined || appImagePath === '' ? {} : { appImagePath }),
        pid: process.pid,
        appBundlePath: options.appBundlePath ?? macBundlePath(process.execPath),
        quit: options.quit,
        relaunch: options.relaunch,
      });
    } catch (caught) {
      setState(failUpdate(state, errorMessage(caught)));
      scheduleRetry(forced ? runForcedCheck : runUpdateCheck);
    } finally {
      updating = false;
    }
  };

  return {
    snapshot,
    start: () => {
      if (started) return;
      started = true;
      // 启动后后台检查，不阻塞主窗口进入正常界面。
      const timer = setTimeout(() => {
        void runForcedCheck();
      }, 0);
      timer.unref?.();
    },
    checkNow: runUpdateCheck,
    startUpdate,
  };
}
