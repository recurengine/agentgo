import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repoRoot, runCommand, type CommandResult } from './process.js';

export const packagingSeedDir = join(repoRoot, 'apps', 'daemon', 'dist', 'seed');
export const packagingBuildScript = join(repoRoot, 'scripts', 'build-cli.mjs');
export const packagingDesktopScript = join(repoRoot, 'scripts', 'package-desktop.mjs');

export async function buildFatCli(options: {
  outfile: string;
  version?: string;
}): Promise<CommandResult> {
  await access(join(packagingSeedDir, 'main.js'));
  return runCommand(process.execPath, [packagingBuildScript], {
    env: {
      ...process.env,
      AGENTGO_CLI_OUTFILE: options.outfile,
      ...(options.version === undefined ? {} : { AGENTGO_CLI_VERSION: options.version }),
    },
    timeout: 120_000,
  });
}

export async function sha256File(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

export async function packageDesktopCli(options: {
  source: string;
  resources: string;
}): Promise<{ source: string; target: string; sha256: string }> {
  const result = await runCommand(process.execPath, [packagingDesktopScript], {
    env: {
      ...process.env,
      AGENTGO_CLI_SOURCE: options.source,
      AGENTGO_DESKTOP_RESOURCES: options.resources,
    },
    timeout: 30_000,
  });
  if (result.code !== 0) {
    throw new Error(`desktop packaging failed: ${result.stderr || result.stdout}`);
  }
  return JSON.parse(result.stdout.trim()) as { source: string; target: string; sha256: string };
}

export async function runFatCli(
  cliPath: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
): Promise<CommandResult> {
  return runCommand(process.execPath, [cliPath, ...args], {
    env: { ...process.env, ...env },
    timeout: 60_000,
  });
}
