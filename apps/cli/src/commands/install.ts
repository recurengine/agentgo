import { installInfoPath } from '@agentgo/config/paths';
import {
  readInstallInfo,
  writeInstallInfo,
  type InstallInfo,
  type InstallOwner,
} from '@agentgo/config/install';
import { CLI_VERSION } from '../version.js';

export class CliCommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CliCommandError';
  }
}

export interface InstallCommandOptions {
  home: string;
  owner: string | undefined;
  desktopVersion?: string | undefined;
  desktopApp?: string | undefined;
  cliPath?: string | undefined;
  cliVersion?: string | undefined;
  standalone: boolean;
}

export interface InstallCommandResult {
  owner: InstallOwner;
  path: string;
}

export async function installCommand(options: InstallCommandOptions): Promise<InstallCommandResult> {
  const path = installInfoPath(options.home);
  const existing = await readInstallInfo(path);
  const owner = options.owner;
  if (owner !== 'desktop' && owner !== 'standalone') {
    throw new CliCommandError('invalid_owner', 'owner must be desktop or standalone');
  }
  if (
    existing?.owner === 'desktop' &&
    owner === 'standalone' &&
    !options.standalone
  ) {
    throw new CliCommandError(
      'desktop_managed',
      'CLI is managed by the desktop app; pass --standalone to take over',
    );
  }
  let info: InstallInfo;
  if (owner === 'desktop') {
    const version = options.desktopVersion?.trim() ?? '';
    const appPath = options.desktopApp?.trim() ?? '';
    if (version.length === 0 || appPath.length === 0) {
      throw new CliCommandError(
        'invalid_marker',
        'desktop install requires --desktop-version and --desktop-app',
      );
    }
    info = {
      owner: 'desktop',
      desktop: { version, appPath },
      cli: {
        path: options.cliPath ?? process.argv[1] ?? 'agentgo',
        version: options.cliVersion ?? CLI_VERSION,
      },
    };
  } else {
    info = {
      owner: 'standalone',
      cli: {
        path: options.cliPath ?? process.argv[1] ?? 'agentgo',
        version: options.cliVersion ?? CLI_VERSION,
      },
    };
  }
  await writeInstallInfo(path, info);
  return { owner: info.owner, path };
}
