export interface BuildInfo {
  schemaVersion: number;
  version: string;
  commit: string;
  commitShort: string;
  branch: string;
  buildTime: string;
  dirty: boolean;
}

export const DEFAULT_BUILD_VERSION = '1.0.0';

/**
 * Validate build metadata injected by a release build. Returns null for
 * missing or malformed values so dev/test runs never show fabricated data.
 */
export function parseBuildInfo(raw: unknown): BuildInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  for (const field of ['version', 'commit', 'commitShort', 'branch', 'buildTime']) {
    if (typeof record[field] !== 'string' || (record[field] as string).length === 0) return null;
  }
  const info: BuildInfo = {
    schemaVersion: typeof record.schemaVersion === 'number' ? record.schemaVersion : 1,
    version: record.version as string,
    commit: record.commit as string,
    commitShort: record.commitShort as string,
    branch: record.branch as string,
    buildTime: record.buildTime as string,
    dirty: record.dirty === true,
  };
  return info;
}

export function aboutVersion(info: BuildInfo | null): string {
  return info?.version ?? DEFAULT_BUILD_VERSION;
}

export interface BuildInfoLabels {
  dev: string;
  dirtySuffix: string;
}

export function formatGitVersion(info: BuildInfo | null, labels: BuildInfoLabels): string {
  if (info === null) return labels.dev;
  return `${info.branch} @ ${info.commitShort}${info.dirty ? labels.dirtySuffix : ''}`;
}

export function formatBuildTime(info: BuildInfo | null, labels: BuildInfoLabels): string {
  return info === null ? labels.dev : info.buildTime;
}
