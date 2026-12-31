export interface Project {
  id: string;
  name: string;
  path: string;
  currentBranch: string;
  isGit: boolean;
  available: boolean;
  unavailableReason: string;
  /** 用户最近在新建会话中选择该项目的时间；从未选择时缺失。 */
  lastSelectedAt?: number;
}

export const FILE_INBOX_PROJECT_NAME = '文件处理';

export function isFileInboxProject(project: Pick<Project, 'name' | 'path'>): boolean {
  return project.name === FILE_INBOX_PROJECT_NAME && /(?:^|[\\/])AgentGo[\\/]Inbox$/.test(project.path);
}

export interface Branch {
  name: string;
  current: boolean;
}

export interface Worktree {
  path: string;
  branch: string;
  current: boolean;
}

export interface Workspace {
  id: string;
  projectId: string;
  path: string;
}

export interface CreateWorktreeInput {
  branch: string;
  path: string;
  baseBranch?: string;
}

/** 会话工作区需要用户关注的 Git 状态；已合并与干净状态不在其中。 */
export type WorkspaceGitState = 'uncommitted' | 'unmerged';

/** 会话工作区 Git 状态摘要。 */
export interface WorkspaceGitStatus {
  state: WorkspaceGitState;
  /** 当前分支；detached HEAD 时为空。 */
  branch: string;
  /** 未提交变更条目数；非 uncommitted 时为 0。 */
  changeCount: number;
  /** 会话基线以来的提交数；非 unmerged 时为 0。 */
  commitCount: number;
}

export interface VcsClient {
  isRepository(projectPath: string): Promise<boolean>;
  currentBranch(projectPath: string): Promise<string>;
  /** 解析一个 ref/commit-ish 为完整 oid；失败抛错。 */
  resolveCommit(projectPath: string, rev: string): Promise<string>;
  listBranches(projectPath: string): Promise<Branch[]>;
  listWorktrees(projectPath: string): Promise<Worktree[]>;
  createWorktree(projectPath: string, input: CreateWorktreeInput): Promise<void>;
  pruneWorktrees(projectPath: string): Promise<void>;
}

/** 新建会话选择器的项目顺序：最近选择在前，其余保持传入顺序。 */
export function sortProjectsForNewSession<
  T extends { lastSelectedAt?: number | bigint | undefined },
>(projects: readonly T[]): T[] {
  return projects
    .map((project, index) => ({ project, index }))
    .sort((left, right) => {
      const leftSelected = left.project.lastSelectedAt;
      const rightSelected = right.project.lastSelectedAt;
      if (leftSelected !== undefined && rightSelected !== undefined) {
        if (leftSelected !== rightSelected) return leftSelected > rightSelected ? -1 : 1;
      } else if (leftSelected !== undefined) {
        return -1;
      } else if (rightSelected !== undefined) {
        return 1;
      }
      return left.index - right.index;
    })
    .map(({ project }) => project);
}

export function defaultWorktreeName(branch: string): string {
  return branch.replaceAll('/', '-');
}

/** Pick the initial base branch: current, then fallback, then the first branch. */
export function defaultBaseBranch(
  branches: readonly { name: string; current: boolean }[],
  fallback: string,
): string {
  const current = branches.find((branch) => branch.current);
  if (current !== undefined) return current.name;
  if (fallback.length > 0 && branches.some((branch) => branch.name === fallback)) {
    return fallback;
  }
  return branches[0]?.name ?? fallback;
}

export function sanitizeWorktreeName(name: string): string {
  const sanitized = name
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (sanitized.length === 0 || sanitized === '.' || sanitized === '..') {
    throw new Error(`invalid worktree name: ${name}`);
  }
  return sanitized;
}

export interface WorkspaceAllocator {
  allocate(input: { sessionId: string; projectPath: string }): Promise<Workspace>;
  release(workspaceId: string): Promise<void>;
}

export interface WorkspaceUnavailable {
  reason: string;
  path: string;
}

const WORKSPACE_UNAVAILABLE_PREFIX = 'workspace directory is unavailable';

/** 工作目录不可用错误消息：客户端按同一格式解析出原因与绝对路径。 */
export function workspaceUnavailableMessage(reason: string, path: string): string {
  return `${WORKSPACE_UNAVAILABLE_PREFIX} (${reason}): ${path}`;
}

export function parseWorkspaceUnavailable(message: string): WorkspaceUnavailable | undefined {
  const prefix = `${WORKSPACE_UNAVAILABLE_PREFIX} (`;
  if (!message.startsWith(prefix)) return undefined;
  const close = message.indexOf('): ', prefix.length);
  if (close < 0) return undefined;
  const reason = message.slice(prefix.length, close);
  const path = message.slice(close + 3);
  if (!/^[a-z_]+$/.test(reason) || path.length === 0) return undefined;
  return { reason, path };
}
