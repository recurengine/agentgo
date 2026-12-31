import { normalizeServerUrl } from '@agentgo/core/server-url';
import {
  aboutVersion,
  formatBuildTime,
  formatGitVersion,
  parseBuildInfo,
  type BuildInfo,
} from '@agentgo/core/build-info';

export type { BuildInfo };
export { aboutVersion, formatBuildTime, formatGitVersion, parseBuildInfo };

/** Build metadata injected by electron-vite; null in development/tests. */
export function getDesktopBuildInfo(): BuildInfo | null {
  return typeof __AGENTGO_BUILD_INFO__ === 'undefined'
    ? null
    : parseBuildInfo(__AGENTGO_BUILD_INFO__);
}

/** Normalized build-time default server URL, or null when not injected. */
export function resolveDesktopDefaultServerUrl(): string | null {
  if (typeof __AGENTGO_DEFAULT_SERVER_URL__ === 'undefined') return null;
  return normalizeServerUrl(__AGENTGO_DEFAULT_SERVER_URL__);
}
