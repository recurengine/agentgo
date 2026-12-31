import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const CLAUDE_NPM_BIN = join('node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');

function searchDirectories(env: NodeJS.ProcessEnv): string[] {
  return [env.AGENTGO_AGENT_BIN_DIR, ...(env.PATH ?? '').split(delimiter)].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 在本机查找 Agent CLI 可执行文件。
 *
 * 查找顺序：`AGENTGO_AGENT_BIN_DIR`，然后是 `PATH` 中的各目录；Windows 额外尝试
 * `.cmd` / `.exe` 后缀。返回第一个可执行且为普通文件的路径，找不到返回 `null`。
 */
export function findAgentBinary(
  binary: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const extensions = platform === 'win32' ? ['', '.cmd', '.exe'] : [''];
  for (const directory of searchDirectories(env)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${binary}${extension}`);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * 返回 Claude Agent SDK 可以直接 spawn 的 `claude` 路径。
 *
 * SDK 用 `child_process.spawn` 执行该路径；Windows 的 CreateProcess 不能直接执行
 * `.cmd` shim，因此跳过它，改为解析 npm 全局安装的
 * `@anthropic-ai/claude-code/bin/claude.exe`（postinstall 会把原生二进制复制到这里）。
 * 找不到时返回 `null`，由 SDK 使用其受管二进制兜底。
 */
export function findSpawnableClaudeBinary(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== 'win32') return findAgentBinary('claude', env, platform);
  for (const directory of searchDirectories(env)) {
    const executable = join(directory, 'claude.exe');
    if (isExecutableFile(executable)) return executable;
    if (!isExecutableFile(join(directory, 'claude.cmd'))) continue;
    const npmBinary = join(directory, CLAUDE_NPM_BIN);
    if (isExecutableFile(npmBinary)) return npmBinary;
  }
  return null;
}
