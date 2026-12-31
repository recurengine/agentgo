import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { capLocalCommandOutput } from './commands.js';

const execFileAsync = promisify(execFile);
const MAX_GIT_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_UNTRACKED_FILES = 100;

export interface CodexDiffResult {
  text: string;
  isError?: boolean;
  code?: string;
}

export interface CodexDiffOptions {
  workspace: string;
  timeout?: number;
  env?: NodeJS.ProcessEnv;
}

function isMissingExecutable(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

function isTimeout(error: unknown): boolean {
  const value = error as { killed?: boolean; signal?: string } | null;
  return value?.killed === true || value?.signal === 'SIGTERM';
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return String(error);
}

/**
 * Read-only git diff used by `/diff`. Uses execFile (no shell), disables
 * optional locks and interactive prompts, and never writes to the repository.
 */
export async function collectCodexDiff(
  options: CodexDiffOptions,
): Promise<CodexDiffResult> {
  const timeout = options.timeout ?? 10_000;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...options.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    GIT_TERMINAL_PROMPT: '0',
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const run = async (args: readonly string[]): Promise<string> => {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-optional-locks', '-C', options.workspace, ...args],
      {
        timeout: timeout,
        env,
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
        encoding: 'utf8',
      },
    );
    return String(stdout);
  };
  try {
    await run(['rev-parse', '--is-inside-work-tree']);
  } catch (error) {
    if (isMissingExecutable(error)) {
      return { text: 'git is not available.', isError: true, code: 'git_unavailable' };
    }
    if (isTimeout(error)) {
      return { text: 'git diff timed out.', isError: true, code: 'diff_timeout' };
    }
    return {
      text: 'Not a git repository.',
      isError: true,
      code: 'not_a_git_repository',
    };
  }

  let diff: string;
  try {
    diff = await run(['diff', '--no-ext-diff', '--no-color', '--find-renames', 'HEAD', '--']);
  } catch (error) {
    if (isTimeout(error)) {
      return { text: 'git diff timed out.', isError: true, code: 'diff_timeout' };
    }
    // A repository without any commit has no HEAD; compare the worktree and
    // the index instead of failing the command.
    try {
      const worktree = await run(['diff', '--no-ext-diff', '--no-color', '--']);
      const staged = await run(['diff', '--cached', '--no-ext-diff', '--no-color', '--']);
      diff = [worktree, staged].filter((part) => part.length > 0).join('\n');
    } catch (fallbackError) {
      if (isTimeout(fallbackError)) {
        return { text: 'git diff timed out.', isError: true, code: 'diff_timeout' };
      }
      return {
        text: `git diff failed: ${errorMessage(fallbackError)}`,
        isError: true,
        code: 'diff_failed',
      };
    }
  }

  let untracked: string[] = [];
  try {
    const raw = await run(['ls-files', '-z', '--others', '--exclude-standard']);
    untracked = raw
      .split('\0')
      .filter((path) => path.length > 0)
      .slice(0, MAX_UNTRACKED_FILES);
  } catch (error) {
    if (isTimeout(error)) {
      return { text: 'git diff timed out.', isError: true, code: 'diff_timeout' };
    }
    // The tracked diff is still useful when the untracked listing fails.
  }

  const sections: string[] = [];
  if (diff.trim().length > 0) sections.push(diff.trimEnd());
  if (untracked.length > 0) {
    sections.push(
      [
        'Untracked files (not included in diff):',
        ...untracked.map((path) => `- ${path}`),
      ].join('\n'),
    );
  }
  if (sections.length === 0) return { text: 'No changes.' };
  return { text: capLocalCommandOutput(sections.join('\n\n')) };
}
