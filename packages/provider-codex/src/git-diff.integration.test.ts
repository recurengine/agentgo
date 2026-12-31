import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectCodexDiff } from './git-diff.js';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    'git',
    ['-c', 'user.name=agentgo', '-c', 'user.email=agentgo@example.com', ...args],
    { cwd, encoding: 'utf8' },
  );
  return String(stdout);
}

describe('[codex-agent-adapter/command-diff] read-only git diff', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'agentgo-codex-diff-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('reports an empty repository without changes', async () => {
    await git(workspace, ['init']);
    const result = await collectCodexDiff({ workspace });
    expect(result).toEqual({ text: 'No changes.' });
  });

  it('includes tracked worktree modifications', async () => {
    await git(workspace, ['init']);
    await writeFile(join(workspace, 'a.txt'), 'one\n');
    await git(workspace, ['add', 'a.txt']);
    await git(workspace, ['commit', '-m', 'init']);
    await writeFile(join(workspace, 'a.txt'), 'one\ntwo\n');
    const result = await collectCodexDiff({ workspace });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain('+two');
  });

  it('includes staged changes and lists untracked files', async () => {
    await git(workspace, ['init']);
    await writeFile(join(workspace, 'a.txt'), 'one\n');
    await git(workspace, ['add', 'a.txt']);
    await git(workspace, ['commit', '-m', 'init']);
    await writeFile(join(workspace, 'a.txt'), 'one\ntwo\n');
    await git(workspace, ['add', 'a.txt']);
    await writeFile(join(workspace, 'new.txt'), 'new\n');
    const result = await collectCodexDiff({ workspace });
    expect(result.text).toContain('+two');
    expect(result.text).toContain('Untracked files (not included in diff):');
    expect(result.text).toContain('- new.txt');
  });

  it('falls back when the repository has no commit yet', async () => {
    await git(workspace, ['init']);
    await writeFile(join(workspace, 'a.txt'), 'one\n');
    await git(workspace, ['add', 'a.txt']);
    const result = await collectCodexDiff({ workspace });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain('+one');
  });

  it('reports a non-git directory', async () => {
    const result = await collectCodexDiff({ workspace });
    expect(result).toMatchObject({ isError: true, code: 'not_a_git_repository' });
  });
});
