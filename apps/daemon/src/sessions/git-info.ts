import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInflightCache, mapLimit } from '@agentgo/core/async';
import type { WorkspaceGitStatus } from '@agentgo/core/projects';
import type { SessionRecord } from '../store/index.js';
import { isInternalPath } from './inspect.js';
import { isFileTaskPath } from './file-inbox.js';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER = 1024 * 1024;
const DEFAULT_TTL_MS = 15_000;
const DEFAULT_CONCURRENCY = 8;
const MAX_CACHE_ENTRIES = 256;
const OID_PATTERN = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;

/** Git 基线：分支与创建时 HEAD。 */
export interface GitStatusBaseline {
  branch: string;
  oid: string;
}

/** 工作区 Git 信息：当前分支与需要展示的状态。 */
export interface WorkspaceGitInfo {
  /** 当前分支；detached HEAD 时为空。 */
  branch: string;
  /** 需要用户关注的展示状态；干净、已合并或无基线时为 null。 */
  status: WorkspaceGitStatus | null;
}

export type GitInfoProbe = (
  workspace: string,
  baseline: GitStatusBaseline,
) => Promise<WorkspaceGitInfo | null>;

export interface SessionGitInfoServiceOptions {
  probe?: GitInfoProbe;
  now?: () => number;
  ttl?: number;
  concurrency?: number;
}

async function runGit(workspace: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', workspace, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  return stdout;
}

/** 统计 porcelain 状态条目，忽略 Daemon 内部路径。 */
export function countStatusEntries(raw: string): number {
  const tokens = raw.split('\0');
  let count = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (token.length < 4) continue;
    const entryPath = token.slice(3);
    const kind = token.slice(0, 2);
    if (kind[0] === 'R' || kind[0] === 'C' || kind[1] === 'R' || kind[1] === 'C') {
      index += 1;
    }
    if (entryPath.length === 0 || isInternalPath(entryPath)) continue;
    count += 1;
  }
  return count;
}

function sameBranchRemoteRef(ref: string, branch: string): boolean {
  if (!ref.startsWith('refs/remotes/')) return false;
  const rest = ref.slice('refs/remotes/'.length);
  const separator = rest.indexOf('/');
  if (separator < 0) return false;
  return rest.slice(separator + 1) === branch;
}

/**
 * 返回第一个「包含 HEAD 且不属于当前分支」的 ref；没有则返回 null。
 * 排除同名远程跟踪分支与 refs/remotes/<remote>/HEAD。
 */
export function firstOtherContainingRef(
  currentBranch: string,
  refs: readonly string[],
): string | null {
  for (const ref of refs) {
    if (ref.length === 0) continue;
    if (ref.endsWith('/HEAD')) continue;
    if (ref === `refs/heads/${currentBranch}`) continue;
    if (sameBranchRemoteRef(ref, currentBranch)) continue;
    return ref;
  }
  return null;
}

async function countNewCommits(
  workspace: string,
  baseline: GitStatusBaseline,
): Promise<number | null> {
  try {
    if (baseline.oid.length === 0) {
      if (baseline.branch.length === 0) return null;
      // 创建时是 unborn HEAD：之后的所有提交都是会话新增的。
      const count = Number((await runGit(workspace, ['rev-list', '--count', 'HEAD'])).trim());
      return Number.isFinite(count) ? count : null;
    }
    if (!OID_PATTERN.test(baseline.oid)) return null;
    const count = Number(
      (await runGit(workspace, ['rev-list', '--count', `${baseline.oid}..HEAD`])).trim(),
    );
    return Number.isFinite(count) ? count : null;
  } catch {
    return null;
  }
}

/**
 * 探测单个工作区的 Git 信息；分支在可解析时始终返回，
 * 仅工作区不可读或非 Git 时返回 null。
 */
export const probeWorkspaceGitInfo: GitInfoProbe = async (workspace, baseline) => {
  let statusRaw: string;
  let branchRaw: string;
  try {
    [statusRaw, branchRaw] = await Promise.all([
      runGit(workspace, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']),
      // symbolic-ref 在 detached HEAD 时失败（视为无分支），在 unborn HEAD 时仍能解析分支名。
      runGit(workspace, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => ''),
    ]);
  } catch {
    return null;
  }
  const branch = branchRaw.trim();
  const changeCount = countStatusEntries(statusRaw);
  if (changeCount > 0) {
    return {
      branch,
      status: { state: 'uncommitted', branch, changeCount, commitCount: 0 },
    };
  }
  if (branch.length === 0) return { branch, status: null };
  const commitCount = await countNewCommits(workspace, baseline);
  if (commitCount === null || commitCount === 0) return { branch, status: null };
  let refsRaw: string;
  try {
    refsRaw = await runGit(workspace, [
      'for-each-ref',
      '--contains=HEAD',
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes',
    ]);
  } catch {
    return { branch, status: null };
  }
  const containing = refsRaw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (firstOtherContainingRef(branch, containing) !== null) {
    // 已合入其他分支，不展示状态。
    return { branch, status: null };
  }
  return { branch, status: { state: 'unmerged', branch, changeCount: 0, commitCount } };
};

interface CacheEntry {
  baselineKey: string;
  value: WorkspaceGitInfo | null;
  expiresAt: number;
}

function baselineKey(baseline: GitStatusBaseline): string {
  return `${baseline.branch}\0${baseline.oid}`;
}

/**
 * 工作区共用的基线来自该工作区最早的会话；后来的会话直接继承工作区已有状态。
 * 没有基线的会话仍参与分支与未提交状态判定。
 */
function workspaceBaseline(
  sessions: readonly SessionRecord[],
  workspace: string,
): GitStatusBaseline {
  let oldest: SessionRecord | undefined;
  for (const session of sessions) {
    if (session.projectPath !== workspace) continue;
    if (oldest === undefined || session.createdAt < oldest.createdAt) oldest = session;
    else if (session.createdAt === oldest.createdAt && session.id < oldest.id) oldest = session;
  }
  return {
    branch: oldest?.gitBaseBranch ?? '',
    oid: oldest?.gitBaseOid ?? '',
  };
}

/**
 * 会话列表的 Git 信息服务：状态按工作区共享、单飞、短 TTL 缓存。
 * 任何探测失败都只让该工作区缺少 Git 信息，不向调用方抛错。
 */
export class SessionGitInfoService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly versions = new Map<string, number>();
  private readonly inflight = createInflightCache<string, WorkspaceGitInfo | null>();
  private readonly probe: GitInfoProbe;
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly concurrency: number;

  constructor(options: SessionGitInfoServiceOptions = {}) {
    this.probe = options.probe ?? probeWorkspaceGitInfo;
    this.now = options.now ?? Date.now;
    this.ttl = options.ttl ?? DEFAULT_TTL_MS;
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  }

  /** 同一工作区只探测一次，结果写给该工作区的所有会话。 */
  async infosFor(
    sessions: readonly SessionRecord[],
    workspaceSessions: readonly SessionRecord[] = sessions,
  ): Promise<Map<string, WorkspaceGitInfo>> {
    const byWorkspace = new Map<string, string[]>();
    for (const session of sessions) {
      if (session.projectId === undefined || session.projectPath === undefined) continue;
      if (isFileTaskPath(session.projectPath)) continue;
      const ids = byWorkspace.get(session.projectPath);
      if (ids === undefined) byWorkspace.set(session.projectPath, [session.id]);
      else ids.push(session.id);
    }
    const entries = [...byWorkspace.entries()];
    const values = await mapLimit(entries, this.concurrency, ([workspace]) =>
      this.valueFor(workspace, workspaceBaseline(workspaceSessions, workspace)),
    );
    const result = new Map<string, WorkspaceGitInfo>();
    entries.forEach(([, sessionIds], index) => {
      const value = values[index];
      if (value === null || value === undefined) return;
      for (const sessionId of sessionIds) result.set(sessionId, value);
    });
    return result;
  }

  async infoFor(session: SessionRecord): Promise<WorkspaceGitInfo | undefined> {
    return (await this.infosFor([session])).get(session.id);
  }

  /** 工作区发生变化后让该工作区的所有会话一起重新探测。 */
  invalidateWorkspace(workspace: string): void {
    this.cache.delete(workspace);
    this.versions.set(workspace, (this.versions.get(workspace) ?? 0) + 1);
  }

  clear(): void {
    this.cache.clear();
    this.inflight.clear();
    this.versions.clear();
  }

  private async valueFor(
    workspace: string,
    baseline: GitStatusBaseline,
  ): Promise<WorkspaceGitInfo | null> {
    const key = baselineKey(baseline);
    const cached = this.cache.get(workspace);
    if (
      cached !== undefined &&
      cached.baselineKey === key &&
      cached.expiresAt > this.now()
    ) {
      return cached.value;
    }
    const version = this.versions.get(workspace) ?? 0;
    const inflightKey = `${workspace}\0${version}\0${key}`;
    try {
      return await this.inflight.run(inflightKey, async () => {
        let value: WorkspaceGitInfo | null;
        try {
          value = await this.probe(workspace, baseline);
        } catch {
          value = null;
        }
        // 探测期间发生失效时不能把旧结果写回缓存。
        if ((this.versions.get(workspace) ?? 0) === version) {
          this.cache.set(workspace, {
            baselineKey: key,
            value,
            expiresAt: this.now() + this.ttl,
          });
          this.pruneCache();
        }
        return value;
      });
    } catch {
      return null;
    }
  }

  private pruneCache(): void {
    if (this.cache.size <= MAX_CACHE_ENTRIES) return;
    const now = this.now();
    for (const [workspace, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(workspace);
    }
    if (this.cache.size > MAX_CACHE_ENTRIES) this.cache.clear();
  }
}
