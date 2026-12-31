import { access, readFile } from 'node:fs/promises';
import { writeJsonAtomic } from '../atomic/index.js';

export type InstallOwner = 'desktop' | 'standalone';

export interface InstallInfo {
  owner: InstallOwner;
  desktop?: { version: string; appPath: string };
  cli?: { path: string; version: string };
}

export async function readInstallInfo(filePath: string): Promise<InstallInfo | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as InstallInfo;
    if (parsed.owner !== 'desktop' && parsed.owner !== 'standalone') return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function writeInstallInfo(filePath: string, info: InstallInfo): Promise<void> {
  await writeJsonAtomic(filePath, info, { mode: 0o600 });
}

export interface DesktopMarkerValidation {
  valid: boolean;
  reason?: string;
}

export async function validateDesktopMarker(
  info: InstallInfo | null,
  checkPath: (path: string) => Promise<boolean> = async (path) => {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
): Promise<DesktopMarkerValidation> {
  if (info === null) return { valid: false, reason: 'install marker is missing' };
  if (info.owner !== 'desktop') return { valid: true };
  if (info.desktop === undefined) return { valid: false, reason: 'desktop marker is missing' };
  if (info.desktop.appPath.trim().length === 0) {
    return { valid: false, reason: 'desktop app path is empty' };
  }
  if (info.desktop.version.trim().length === 0) {
    return { valid: false, reason: 'desktop version is empty' };
  }
  if (!(await checkPath(info.desktop.appPath))) {
    return { valid: false, reason: `desktop app path does not exist: ${info.desktop.appPath}` };
  }
  return { valid: true };
}

export function toStandalone(
  info: InstallInfo | null,
  cli: { path: string; version: string },
): InstallInfo {
  return { owner: 'standalone', cli: info?.cli ?? cli };
}
