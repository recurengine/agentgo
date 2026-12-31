import { access, mkdir, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  defaultWorktreeName,
  isFileInboxProject,
  sanitizeWorktreeName,
  type Branch,
  type Project,
  type VcsClient,
  type Worktree,
} from '@agentgo/core/projects';
import type { DaemonDatabase } from '../store/index.js';
import { DaemonError } from '../errors.js';
import { ProjectRepository, type ProjectRecord } from './project-repository.js';
import { defaultVcs } from './vcs.js';
import { ProjectSessionPreferenceRepository } from './project-session-preferences.js';
import { pathAvailability } from './availability.js';
import { manualFileTaskPath } from '../sessions/file-inbox.js';

export { ProjectRepository } from './project-repository.js';
export type { ProjectRecord } from './project-repository.js';
export { defaultVcs, GitVcs } from './vcs.js';

export interface ProjectView extends Project {
  sessionCount: number;
  branchCount: number;
  worktreeCount: number;
}

export interface ProjectServiceOptions {
  db: DaemonDatabase;
  home: string;
  sessionCount: (projectId: string) => number;
  /** Batch counts for list views; falls back to `sessionCount` when omitted. */
  sessionCounts?: () => Map<string, number>;
  vcs?: VcsClient;
  worktreesRoot?: string;
}

export interface CreateWorktreeRequest {
  baseBranch: string;
  newBranch?: string;
  worktreeName?: string;
}

export interface ProjectSessionWorkspace {
  projectId: string;
  projectPath: string;
  worktree?: Worktree;
}

/** 会话工作区创建时的 Git 基线。 */
export interface WorkspaceBaseline {
  /** 当前分支；detached HEAD 时为空。 */
  branch: string;
  /** HEAD commit；unborn HEAD 时为空。 */
  oid: string;
}

function validBranchName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.startsWith('-') &&
    !name.includes('..') &&
    /^[A-Za-z0-9._/-]+$/.test(name)
  );
}

export class ProjectService {
  private readonly projects: ProjectRepository;
  private readonly vcs: VcsClient;
  private readonly worktreesRoot: string;
  private readonly now: () => number;
  private readonly preferences: ProjectSessionPreferenceRepository;

  constructor(private readonly options: ProjectServiceOptions) {
    this.projects = new ProjectRepository(options.db);
    this.preferences = new ProjectSessionPreferenceRepository(options.db);
    this.vcs = options.vcs ?? defaultVcs;
    this.worktreesRoot = options.worktreesRoot ?? join(options.home, 'worktrees');
    this.now = Date.now;
  }

  async addProject(inputPath: string): Promise<ProjectView> {
    const trimmed = inputPath.trim();
    if (trimmed.length === 0) {
      throw new DaemonError('invalid_argument', 'project path is required');
    }
    let path: string;
    try {
      path = await realpath(trimmed);
      const info = await stat(path);
      if (!info.isDirectory()) throw new Error('not a directory');
    } catch {
      throw new DaemonError('invalid_argument', `project path is not a directory: ${trimmed}`);
    }
    const existing = this.projects.getByPath(path);
    if (existing !== null) return this.view(existing);
    const now = this.now();
    const record: ProjectRecord = {
      id: '',
      name: basename(path),
      path,
      createdAt: now,
      updatedAt: now,
    };
    record.id = this.projects.create(record);
    return this.view(record);
  }

  getRecord(projectId: string): ProjectRecord {
    const record = this.projects.get(projectId);
    if (record === null) throw new DaemonError('not_found', `project not found: ${projectId}`);
    return record;
  }

  async getProject(projectId: string): Promise<ProjectView> {
    return this.view(this.getRecord(projectId));
  }

  recordProjectSelection(projectId: string): number {
    const selectedAt = this.projects.recordSelection(projectId, this.now());
    if (selectedAt === null) {
      throw new DaemonError('not_found', `project not found: ${projectId}`);
    }
    return selectedAt;
  }

  async listProjects(): Promise<ProjectView[]> {
    const counts = this.options.sessionCounts?.();
    return Promise.all(this.projects.list().map((record) => this.view(record, counts)));
  }

  listRecords(): ProjectRecord[] {
    return this.projects.list();
  }

  deleteRecord(projectId: string): void {
    if (!this.projects.delete(projectId)) {
      throw new DaemonError('not_found', `project not found: ${projectId}`);
    }
    this.preferences.deleteProject(projectId);
  }

  get worktreesRootPath(): string {
    return this.worktreesRoot;
  }

  async pruneWorktrees(projectId: string): Promise<void> {
    const project = this.getRecord(projectId);
    await this.vcs.pruneWorktrees(project.path);
  }

  async listBranches(projectId: string): Promise<Branch[]> {
    const project = this.getRecord(projectId);
    if (isFileInboxProject(project) || !(await this.isGitRepo(project.path))) return [];
    return this.vcs.listBranches(project.path);
  }

  async listWorktrees(projectId: string): Promise<Worktree[]> {
    const project = this.getRecord(projectId);
    if (isFileInboxProject(project) || !(await this.isGitRepo(project.path))) return [];
    return this.vcs.listWorktrees(project.path);
  }

  private async createWorktreeFor(
    project: ProjectRecord,
    request: CreateWorktreeRequest,
  ): Promise<Worktree> {
    const baseBranch = request.baseBranch.trim();
    if (!validBranchName(baseBranch)) {
      throw new DaemonError('invalid_argument', `invalid base branch: ${baseBranch}`);
    }
    const newBranch = request.newBranch?.trim() ?? '';
    if (newBranch.length > 0 && !validBranchName(newBranch)) {
      throw new DaemonError('invalid_argument', `invalid new branch: ${newBranch}`);
    }
    const branch = newBranch.length > 0 ? newBranch : baseBranch;
    const rawName =
      request.worktreeName !== undefined && request.worktreeName.trim().length > 0
        ? request.worktreeName
        : defaultWorktreeName(branch);
    let name: string;
    try {
      name = sanitizeWorktreeName(rawName);
    } catch {
      throw new DaemonError('invalid_argument', `invalid worktree name: ${rawName}`);
    }
    const path = join(this.worktreesRoot, project.id, name);
    try {
      await access(path);
      throw new DaemonError('failed_precondition', `worktree path already exists: ${path}`);
    } catch (error) {
      if (error instanceof DaemonError) throw error;
    }
    await mkdir(join(this.worktreesRoot, project.id), { recursive: true, mode: 0o700 });
    try {
      await this.vcs.createWorktree(project.path, {
        branch,
        path,
        ...(newBranch.length > 0 ? { baseBranch } : {}),
      });
    } catch (error) {
      throw new DaemonError(
        'failed_precondition',
        `git worktree failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { path, branch, current: false };
  }

  async prepareSessionWorkspace(
    projectId: string,
    request: CreateWorktreeRequest,
  ): Promise<ProjectSessionWorkspace> {
    const project = this.getRecord(projectId);
    const availability = await pathAvailability(project.path);
    if (!availability.available) {
      throw new DaemonError(
        'failed_precondition',
        `project path is unavailable (${availability.reason}): ${project.path}`,
      );
    }
    const newBranch = request.newBranch?.trim() ?? '';
    const worktreeName = request.worktreeName?.trim() ?? '';
    if (isFileInboxProject(project)) {
      if (newBranch || worktreeName || request.baseBranch.trim()) {
        throw new DaemonError('failed_precondition', 'file tasks do not support Git worktrees');
      }
      return { projectId: project.id, projectPath: await manualFileTaskPath(project.path) };
    }
    if (newBranch.length === 0 && worktreeName.length === 0) {
      return { projectId: project.id, projectPath: project.path };
    }
    if (newBranch.length === 0) {
      throw new DaemonError('invalid_argument', 'new branch is required to create a worktree');
    }
    if (!(await this.isGitRepo(project.path))) {
      throw new DaemonError(
        'failed_precondition',
        `project is not a git repository: ${project.path}`,
      );
    }
    const worktree = await this.createWorktreeFor(project, request);
    return { projectId: project.id, projectPath: worktree.path, worktree };
  }

  /** 记录会话工作区创建时的分支与 HEAD；非 Git 或失败返回 null。 */
  async resolveWorkspaceBaseline(workspacePath: string): Promise<WorkspaceBaseline | null> {
    if (!(await this.isGitRepo(workspacePath))) return null;
    try {
      const branch = (await this.vcs.currentBranch(workspacePath)).trim();
      const oid = await this.vcs.resolveCommit(workspacePath, 'HEAD').catch(() => '');
      return { branch: branch === 'HEAD' ? '' : branch, oid };
    } catch {
      return null;
    }
  }

  private async isGitRepo(projectPath: string): Promise<boolean> {
    return this.vcs.isRepository(projectPath).catch(() => false);
  }

  private async view(record: ProjectRecord, counts?: Map<string, number>): Promise<ProjectView> {
    const sessionCount =
      counts !== undefined ? (counts.get(record.id) ?? 0) : this.options.sessionCount(record.id);
    const availability = await pathAvailability(record.path);
    if (!availability.available) {
      return {
        id: record.id,
        ...(record.lastSelectedAt === undefined
          ? {}
          : { lastSelectedAt: record.lastSelectedAt }),
        name: record.name,
        path: record.path,
        currentBranch: '',
        isGit: false,
        available: false,
        unavailableReason: availability.reason,
        sessionCount,
        branchCount: 0,
        worktreeCount: 0,
      };
    }
    if (isFileInboxProject(record) || !(await this.isGitRepo(record.path))) {
      return {
        id: record.id,
        ...(record.lastSelectedAt === undefined
          ? {}
          : { lastSelectedAt: record.lastSelectedAt }),
        name: record.name,
        path: record.path,
        currentBranch: '',
        isGit: false,
        available: true,
        unavailableReason: '',
        sessionCount,
        branchCount: 0,
        worktreeCount: 0,
      };
    }
    const [currentBranch, branches, worktrees] = await Promise.all([
      this.vcs.currentBranch(record.path).catch(() => ''),
      this.vcs.listBranches(record.path).catch(() => []),
      this.vcs.listWorktrees(record.path).catch(() => []),
    ]);
    return {
      id: record.id,
      ...(record.lastSelectedAt === undefined
        ? {}
        : { lastSelectedAt: record.lastSelectedAt }),
      name: record.name,
      path: record.path,
      currentBranch,
      isGit: true,
      available: true,
      unavailableReason: '',
      sessionCount,
      branchCount: branches.length,
      worktreeCount: worktrees.length,
    };
  }
}
