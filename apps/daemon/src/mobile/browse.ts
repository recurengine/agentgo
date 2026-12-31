import { readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { MobileBrowseDir, MobileBrowseDirsResult } from '@agentgo/core/mobile';

const HIDDEN_PREFIX = '.';

function readError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'EACCES' || code === 'EPERM') return 'permission denied';
  if (code === 'ENOENT') return 'directory not found';
  if (code === 'ENOTDIR') return 'not a directory';
  return error instanceof Error ? error.message : 'failed to read directory';
}

/**
 * 读取一台电脑上某个目录的直接子目录，供手机添加项目时逐层浏览。
 * 只返回目录本身（含指向目录的符号链接），不读取文件内容。
 */
export async function browseDirectories(
  inputPath: string | undefined,
  home: string,
): Promise<MobileBrowseDirsResult> {
  const requested =
    inputPath === undefined || inputPath.trim().length === 0 ? home : inputPath.trim();
  if (!isAbsolute(requested)) {
    return {
      path: '',
      parent: '',
      dirs: [],
      error: 'directory path must be absolute',
    };
  }
  let path: string;
  try {
    path = await realpath(requested);
    const info = await stat(path);
    if (!info.isDirectory()) {
      return { path: requested, parent: '', dirs: [], error: 'not a directory' };
    }
  } catch (error) {
    const fallbackParent = dirname(requested);
    return {
      path: requested,
      parent: fallbackParent === requested ? '' : fallbackParent,
      dirs: [],
      error: readError(error),
    };
  }
  try {
    const entries = await readdir(path, { withFileTypes: true });
    const dirs: MobileBrowseDir[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith(HIDDEN_PREFIX)) continue;
      const entryPath = join(path, entry.name);
      if (entry.isDirectory()) {
        dirs.push({ name: entry.name, path: entryPath });
        continue;
      }
      if (!entry.isSymbolicLink()) continue;
      try {
        if ((await stat(entryPath)).isDirectory()) {
          dirs.push({ name: entry.name, path: entryPath });
        }
      } catch {
        // 断链或不可读的符号链接不作为可进入目录。
      }
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    const parent = dirname(path);
    return {
      path,
      parent: parent === path ? '' : parent,
      dirs,
    };
  } catch (error) {
    const parent = dirname(path);
    return {
      path,
      parent: parent === path ? '' : parent,
      dirs: [],
      error: readError(error),
    };
  }
}
