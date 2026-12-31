import { execFile } from 'node:child_process';
import { delimiter } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const marker = '__AGENTGO_PATH__';

export type ShellOutput = (file: string, args: string[]) => Promise<string>;

async function runLoginShell(file: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, args, {
    timeout: 3_000,
    maxBuffer: 1024 * 1024,
    env: process.env,
  });
  return stdout;
}

export function mergePathValues(...values: Array<string | undefined>): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const value of values) {
    for (const entry of (value ?? '').split(delimiter)) {
      const trimmed = entry.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) continue;
      seen.add(trimmed);
      parts.push(trimmed);
    }
  }
  return parts.join(delimiter);
}

/**
 * Finder-launched apps inherit launchd's minimal PATH, so user-installed Agent
 * CLIs in ~/.local/bin, Homebrew or npm prefixes are invisible. Merge in the
 * login shell PATH so Daemon and its Agent workers can find them.
 */
export async function resolveUserPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  run: ShellOutput = runLoginShell,
): Promise<string> {
  const current = env.PATH ?? '';
  if (platform === 'win32') return current;
  const shell = env.SHELL ?? '/bin/zsh';
  try {
    const output = await run(shell, ['-ilc', `printf '${marker}%s' "$PATH"`]);
    const index = output.lastIndexOf(marker);
    if (index < 0) return current;
    return mergePathValues(current, output.slice(index + marker.length).trim());
  } catch {
    return current;
  }
}
