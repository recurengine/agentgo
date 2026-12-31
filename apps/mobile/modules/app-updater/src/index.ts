import { requireOptionalNativeModule } from 'expo';

interface DownloadProgressEvent {
  progress: number;
}

interface AppUpdaterNativeModule {
  downloadApk(url: string, sha256: string, size: number): Promise<string>;
  installApk(path: string): Promise<boolean>;
  addListener?(
    event: 'onDownloadProgress',
    listener: (event: DownloadProgressEvent) => void,
  ): { remove(): void };
}

function loadModule(): AppUpdaterNativeModule | null {
  try {
    const module = requireOptionalNativeModule<AppUpdaterNativeModule>('AppUpdater');
    return module !== null && typeof module.downloadApk === 'function' ? module : null;
  } catch {
    return null;
  }
}

export const appUpdater = loadModule();

export async function downloadApk(
  url: string,
  sha256: string,
  size: number,
  onProgress: (progress: number) => void,
): Promise<string> {
  if (appUpdater === null) throw new Error('AppUpdater is unavailable');
  const subscription = appUpdater.addListener?.('onDownloadProgress', (event) => {
    if (typeof event.progress === 'number') onProgress(event.progress);
  });
  try {
    return await appUpdater.downloadApk(url, sha256, size);
  } finally {
    subscription?.remove();
  }
}

export async function installApk(path: string): Promise<boolean> {
  if (appUpdater === null) throw new Error('AppUpdater is unavailable');
  return appUpdater.installApk(path);
}
