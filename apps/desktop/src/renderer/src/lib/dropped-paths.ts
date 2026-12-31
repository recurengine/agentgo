import { formatComposerFilePath } from '@agentgo/core/files';

export const WORKSPACE_PATH_DRAG = 'application/x-agentgo-workspace-path';

export function formatDroppedFilePath(path: string): string {
  return formatComposerFilePath(path.trim());
}

/** Join multiple dropped paths in drop order, one per line. */
export function formatDroppedPaths(paths: readonly string[]): string {
  return paths
    .map(formatDroppedFilePath)
    .filter((value) => value.length > 0)
    .join('\n');
}
