import {
  aboutVersion,
  formatBuildTime,
  formatGitVersion,
  parseBuildInfo,
  type BuildInfo,
} from '@agentgo/core/build-info';

export type { BuildInfo };
export { aboutVersion, formatBuildTime, formatGitVersion, parseBuildInfo };

function parseEnvJson(raw: string | undefined): unknown {
  if (raw === undefined || raw.trim().length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Read build metadata inlined by Metro from
 * `EXPO_PUBLIC_AGENTGO_BUILD_INFO_JSON`. The static member expression is
 * required so Expo can inline the value at bundle time.
 */
export function getBuildInfo(): BuildInfo | null {
  return parseBuildInfo(parseEnvJson(process.env.EXPO_PUBLIC_AGENTGO_BUILD_INFO_JSON));
}
