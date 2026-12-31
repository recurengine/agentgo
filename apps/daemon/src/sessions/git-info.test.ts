import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../store/index.js';
import {
  SessionGitInfoService,
  countStatusEntries,
  firstOtherContainingRef,
  type GitStatusBaseline,
} from './git-info.js';

function session(id: string, overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    agentId: 'fake-agent',
    status: 'completed',
    title: '',
    activeTurnId: null,
    createdAt: 1,
    updatedAt: 1,
    lastUserMessageAt: 1,
    endedAt: null,
    ...overrides,
  };
}

const BASELINE: GitStatusBaseline = { branch: 'main', oid: 'a'.repeat(40) };

describe('[session-git-status/internal-paths-ignored] porcelain 条目统计', () => {
  it('统计真实条目并过滤内部路径与 rename 附加 token', () => {
    expect(countStatusEntries(' M file.ts\0?? new.txt\0')).toBe(2);
    expect(countStatusEntries('?? .agentgo/\0')).toBe(0);
    expect(countStatusEntries(' M .agentgo/state.db\0')).toBe(0);
    expect(countStatusEntries('?? .git/worktrees/\0')).toBe(0);
    expect(countStatusEntries('R  new.ts\0old.ts\0')).toBe(1);
    expect(countStatusEntries('')).toBe(0);
  });
});

describe('[session-git-status/merged-excludes-same-branch] ref 过滤', () => {
  it('排除当前分支、同名远程跟踪分支与 remote HEAD', () => {
    expect(
      firstOtherContainingRef('feature/x', [
        'refs/heads/feature/x',
        'refs/remotes/origin/feature/x',
        'refs/remotes/upstream/feature/x',
        'refs/remotes/origin/HEAD',
      ]),
    ).toBeNull();
    expect(
      firstOtherContainingRef('main', ['refs/heads/main', 'refs/remotes/origin/main']),
    ).toBeNull();
  });

  it('返回其他本地或远程跟踪分支', () => {
    expect(
      firstOtherContainingRef('feature/x', [
        'refs/heads/feature/x',
        'refs/heads/main',
      ]),
    ).toBe('refs/heads/main');
    expect(
      firstOtherContainingRef('feature/x', [
        'refs/remotes/origin/feature/x',
        'refs/remotes/origin/release',
      ]),
    ).toBe('refs/remotes/origin/release');
  });
});

describe('[session-git-status/workspace-branch] 分支与状态共用探测', () => {
  it('干净工作区仍返回分支，状态为 null', async () => {
    const service = new SessionGitInfoService({
      probe: async () => ({ branch: 'feature/x', status: null }),
    });
    const infos = await service.infosFor([
      session('s1', { projectId: 'p1', projectPath: '/tmp/w' }),
    ]);
    expect(infos.get('s1')).toEqual({ branch: 'feature/x', status: null });
  });
});

describe('[session-git-status/probe-cache-ttl] Git 信息服务缓存与去重', () => {
  it('共享 workspace+baseline 的会话只探测一次，TTL 内复用结果', async () => {
    let now = 0;
    const calls: Array<{ workspace: string; baseline: GitStatusBaseline }> = [];
    const service = new SessionGitInfoService({
      now: () => now,
      ttl: 100,
      probe: async (workspace, baseline) => {
        calls.push({ workspace, baseline });
        return {
          branch: 'feature/x',
          status: { state: 'unmerged', branch: 'feature/x', changeCount: 0, commitCount: 2 },
        };
      },
    });
    const first = session('s1', {
      projectId: 'p1',
      projectPath: '/tmp/w',
      gitBaseBranch: 'main',
      gitBaseOid: BASELINE.oid,
    });
    const second = session('s2', {
      projectId: 'p1',
      projectPath: '/tmp/w',
      gitBaseBranch: 'main',
      gitBaseOid: BASELINE.oid,
    });
    const infos = await service.infosFor([first, second]);
    expect(calls).toHaveLength(1);
    expect(infos.get('s1')?.branch).toBe('feature/x');
    expect(infos.get('s1')?.status?.state).toBe('unmerged');
    expect(infos.get('s2')?.status?.state).toBe('unmerged');

    await service.infosFor([first]);
    expect(calls).toHaveLength(1);

    now = 101;
    await service.infosFor([first]);
    expect(calls).toHaveLength(2);
  });

  it('同工作区共用最早会话的基线，失效后一起重新探测', async () => {
    let calls = 0;
    const service = new SessionGitInfoService({
      probe: async (_workspace, baseline) => {
        calls += 1;
        expect(baseline.oid).toBe('a'.repeat(40));
        return {
          branch: 'main',
          status: { state: 'uncommitted', branch: 'main', changeCount: 1, commitCount: 0 },
        };
      },
    });
    const oldest = session('old', {
      projectId: 'p',
      projectPath: '/tmp/w',
      createdAt: 1,
      gitBaseBranch: 'main',
      gitBaseOid: 'a'.repeat(40),
    });
    const newer = session('new', {
      projectId: 'p',
      projectPath: '/tmp/w',
      createdAt: 2,
      gitBaseBranch: 'main',
      gitBaseOid: 'b'.repeat(40),
    });
    const sibling = session('sib', {
      projectId: 'p',
      projectPath: '/tmp/w',
      createdAt: 3,
      gitBaseBranch: 'main',
      gitBaseOid: 'c'.repeat(40),
    });
    const infos = await service.infosFor([newer, sibling], [oldest, newer, sibling]);
    expect(calls).toBe(1);
    expect(infos.get('new')?.status?.state).toBe('uncommitted');
    expect(infos.get('sib')?.status?.state).toBe('uncommitted');

    await service.infosFor([newer, sibling], [oldest, newer, sibling]);
    expect(calls).toBe(1);

    service.invalidateWorkspace('/tmp/w');
    await service.infosFor([newer], [oldest, newer, sibling]);
    await service.infosFor([sibling], [oldest, newer, sibling]);
    expect(calls).toBe(2);
    expect((await service.infosFor([session('plain')])).size).toBe(0);
  });
});
