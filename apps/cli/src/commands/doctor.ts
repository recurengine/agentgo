import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  daemonCurrentLink,
  daemonVersionDir,
  installInfoPath,
} from '@agentgo/config/paths';
import {
  readInstallInfo,
  toStandalone,
  validateDesktopMarker,
  writeInstallInfo,
} from '@agentgo/config/install';
import { statusDaemon } from './daemon.js';
import { CLI_VERSION } from '../version.js';

export interface DoctorCommandOptions {
  home: string;
  fix: boolean;
  standalone: boolean;
  cliPath?: string | undefined;
}

export interface DoctorResult {
  owner: string | null;
  desktopMarkerValid: boolean;
  cliVersion: string;
  daemonVersion: string | null;
  current: string | null;
  daemonRunning: boolean;
  problems: string[];
  fixed: boolean;
  installPath: string;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function doctorCommand(options: DoctorCommandOptions): Promise<DoctorResult> {
  const installPath = installInfoPath(options.home);
  let info = await readInstallInfo(installPath);
  const marker = await validateDesktopMarker(info);
  const problems: string[] = [];
  if (info === null) problems.push('install marker is missing');
  if (!marker.valid) problems.push(marker.reason ?? 'desktop marker is invalid');

  let current: string | null = null;
  let daemonVersion: string | null = null;
  try {
    current = (await readFile(daemonCurrentLink(options.home), 'utf8')).trim();
    if (!(await exists(join(daemonVersionDir(options.home, current), 'main.js')))) {
      problems.push(`daemon current version directory is missing: ${current}`);
    } else {
      daemonVersion = current;
    }
  } catch {
    problems.push('daemon current pointer is missing');
  }
  const status = await statusDaemon({ home: options.home }).catch(() => null);
  const daemonRunning = status?.status === 'running';

  const shouldFix =
    options.fix || options.standalone
      ? options.standalone ||
        info === null ||
        (info.owner === 'desktop' && !marker.valid)
      : false;
  let fixed = false;
  if (shouldFix) {
    info = toStandalone(info, {
      path: options.cliPath ?? process.argv[1] ?? 'agentgo',
      version: CLI_VERSION,
    });
    await writeInstallInfo(installPath, info);
    fixed = true;
  }
  return {
    owner: info?.owner ?? null,
    desktopMarkerValid: marker.valid,
    cliVersion: CLI_VERSION,
    daemonVersion,
    current,
    daemonRunning,
    problems,
    fixed,
    installPath,
  };
}
