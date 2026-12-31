import { join } from 'node:path';

export interface DesktopPathEnvironment {
  AGENTGO_HOME?: string | undefined;
  AGENTGO_E2E?: string | undefined;
}

export interface DesktopPathOptions {
  isPackaged: boolean;
  /** OS user home directory; injected so tests stay deterministic. */
  homeDir: string;
}

export interface IsolatedDesktopPaths {
  userData: string;
  logs: string;
}

export const RELEASE_HOME_DIR_NAME = '.agentgo';
export const DEV_HOME_DIR_NAME = '.agentgo-dev';

function configuredHome(env: DesktopPathEnvironment): string | null {
  const home = env.AGENTGO_HOME;
  return home !== undefined && home.length > 0 ? home : null;
}

/**
 * AGENTGO_HOME resolution for the desktop main process. An explicit value wins
 * (scripts, E2E); otherwise packaged builds use the release home and dev runs
 * use their own home so the two never share a daemon.
 */
export function resolveDesktopHome(
  env: DesktopPathEnvironment,
  options: DesktopPathOptions,
): string {
  return (
    configuredHome(env) ??
    join(options.homeDir, options.isPackaged ? RELEASE_HOME_DIR_NAME : DEV_HOME_DIR_NAME)
  );
}

/**
 * Chromium profile and log directories for runs that must not touch the
 * packaged app's state. Dev runs are always isolated (they have no reason to
 * use the release profile); packaged runs only under E2E with an explicit
 * temporary AGENTGO_HOME. Packaged normal runs return null and keep defaults.
 */
export function isolatedDesktopPaths(
  env: DesktopPathEnvironment,
  options: DesktopPathOptions,
): IsolatedDesktopPaths | null {
  const e2eIsolated = env.AGENTGO_E2E === '1' && configuredHome(env) !== null;
  if (options.isPackaged && !e2eIsolated) return null;
  const home = resolveDesktopHome(env, options);
  return {
    userData: join(home, 'desktop-user-data'),
    logs: join(home, 'desktop-logs'),
  };
}
