import { stat } from 'node:fs/promises';

export type PathUnavailableReason =
  | 'not_found'
  | 'not_directory'
  | 'permission_denied'
  | 'unavailable';

export type PathAvailability =
  | { available: true; reason: '' }
  | { available: false; reason: PathUnavailableReason };

/** 判断本地路径当前是否仍是可访问目录，并给出稳定的不可用原因。 */
export async function pathAvailability(projectPath: string): Promise<PathAvailability> {
  try {
    const info = await stat(projectPath);
    if (!info.isDirectory()) {
      return { available: false, reason: 'not_directory' };
    }
    return { available: true, reason: '' };
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code === 'ENOENT') return { available: false, reason: 'not_found' };
    if (code === 'ENOTDIR') return { available: false, reason: 'not_directory' };
    if (code === 'EACCES' || code === 'EPERM') {
      return { available: false, reason: 'permission_denied' };
    }
    return { available: false, reason: 'unavailable' };
  }
}
