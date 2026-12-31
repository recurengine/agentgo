import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  Branch,
  CreateWorktreeInput,
  VcsClient,
  Worktree,
} from '@agentgo/core/projects';

const execFileAsync = promisify(execFile);

export class GitVcs implements VcsClient {
  async run(projectPath: string, args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', ['-C', projectPath, ...args], {
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return stdout;
  }

  async isRepository(projectPath: string): Promise<boolean> {
    try {
      const output = await this.run(projectPath, ['rev-parse', '--is-inside-work-tree']);
      return output.trim() === 'true';
    } catch {
      return false;
    }
  }

  async currentBranch(projectPath: string): Promise<string> {
    return (await this.run(projectPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  }

  async resolveCommit(projectPath: string, rev: string): Promise<string> {
    return (await this.run(projectPath, ['rev-parse', '--verify', '-q', rev])).trim();
  }

  async listBranches(projectPath: string): Promise<Branch[]> {
    const output = await this.run(projectPath, [
      'branch',
      '--format=%(HEAD)%09%(refname:short)',
    ]);
    return output
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => {
        const [head, name] = line.split('\t');
        return { name: name ?? head ?? '', current: head === '*' };
      })
      .filter((branch) => branch.name.length > 0);
  }

  async listWorktrees(projectPath: string): Promise<Worktree[]> {
    const output = await this.run(projectPath, ['worktree', 'list', '--porcelain']);
    const worktrees: Worktree[] = [];
    let path = '';
    let branch = '';
    let current = false;
    const flush = (): void => {
      if (path.length > 0) {
        worktrees.push({ path, branch, current });
      }
      path = '';
      branch = '';
      current = false;
    };
    for (const line of output.split('\n')) {
      if (line.startsWith('worktree ')) {
        flush();
        path = line.slice('worktree '.length);
      } else if (line.startsWith('branch ')) {
        branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
      } else if (line.startsWith('HEAD ')) {
        current = true;
      }
    }
    flush();
    return worktrees;
  }

  async createWorktree(projectPath: string, input: CreateWorktreeInput): Promise<void> {
    const args = ['worktree', 'add'];
    if (input.baseBranch !== undefined && input.baseBranch.length > 0) {
      args.push('-b', input.branch, input.path, input.baseBranch);
    } else {
      args.push(input.path, input.branch);
    }
    await this.run(projectPath, args);
  }

  async pruneWorktrees(projectPath: string): Promise<void> {
    await this.run(projectPath, ['worktree', 'prune']);
  }
}

export const defaultVcs = new GitVcs();
