import { rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isFileInboxProject } from '@agentgo/core/projects';
import { DaemonError } from '../errors.js';
import type { SessionDeletionHandle, SessionManager } from '../sessions/index.js';
import type { ProjectService } from './index.js';
import {
  assertSafeProjectLocation,
  inspectDeletableProjectDirectory,
  ownedWorktreeRoot,
  safeRemoveWithin,
} from './path-safety.js';

export interface ProjectDeletionOptions {
  projects: ProjectService;
  sessions: SessionManager;
  home: string;
  userHome?: string;
}

export interface DeleteProjectOptions {
  deleteDirectory: boolean;
  deleteResources: boolean;
}

export interface ProjectDeletionResult {
  projectId: string;
  unlinkedSessionCount: number;
  deletedSessionCount: number;
  localDirectoryRemoved: boolean;
  worktreesRemoved: boolean;
  warnings: string[];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ProjectDeletionService {
  private readonly inFlight = new Set<string>();
  private readonly userHome: string;

  constructor(private readonly options: ProjectDeletionOptions) {
    this.userHome = options.userHome ?? homedir();
  }

  async deleteProject(
    projectId: string,
    request: DeleteProjectOptions,
  ): Promise<ProjectDeletionResult> {
    if (this.inFlight.has(projectId)) {
      throw new DaemonError(
        'failed_precondition',
        `project deletion already in progress: ${projectId}`,
      );
    }
    const project = this.options.projects.getRecord(projectId);
    if (isFileInboxProject(project)) {
      throw new DaemonError('failed_precondition', 'the built-in file inbox cannot be deleted');
    }
    const projectSessions = this.options.sessions.listProjectSessions(projectId);
    this.inFlight.add(projectId);
    const warnings: string[] = [];
    let unlinkedSessionCount = 0;
    let deletedSessionCount = 0;
    let localDirectoryRemoved = false;
    let worktreesRemoved = false;
    let handle: SessionDeletionHandle | undefined;
    try {
      handle = this.options.sessions.beginSessionDeletion(
        projectSessions.map((session) => session.id),
      );
      if (request.deleteDirectory) {
        await assertSafeProjectLocation({
          storedPath: project.path,
          home: this.options.home,
          worktreesRoot: this.options.projects.worktreesRootPath,
          userHome: this.userHome,
          otherProjectPaths: this.options.projects
            .listRecords()
            .filter((record) => record.id !== projectId)
            .map((record) => record.path),
        });
      }

      if (request.deleteResources) {
        warnings.push(...(await handle.releaseLiveResources()));
      } else if (request.deleteDirectory) {
        warnings.push(...(await handle.closeWorkers()));
      }

      if (request.deleteDirectory) {
        const directory = await inspectDeletableProjectDirectory(project.path);
        if (directory.state === 'missing') {
          warnings.push(`project directory is already missing: ${project.path}`);
        } else {
          try {
            await rm(directory.path, { recursive: true, force: true });
            localDirectoryRemoved = true;
          } catch (error) {
            throw new DaemonError(
              'failed_precondition',
              `failed to delete project directory ${project.path}: ${messageOf(error)}`,
            );
          }
        }
      }

      if (request.deleteResources) {
        const worktreesRoot = this.options.projects.worktreesRootPath;
        const worktreeRoot = ownedWorktreeRoot(worktreesRoot, project.id);
        try {
          worktreesRemoved = await safeRemoveWithin(worktreesRoot, worktreeRoot);
        } catch (error) {
          throw new DaemonError(
            'failed_precondition',
            `failed to delete project worktrees: ${messageOf(error)}`,
          );
        }
        if (!request.deleteDirectory) {
          try {
            const info = await stat(project.path);
            if (info.isDirectory()) await this.options.projects.pruneWorktrees(project.id);
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
              warnings.push(`failed to prune git worktrees: ${messageOf(error)}`);
            }
          }
        }
        const purged = await handle.purge();
        deletedSessionCount = purged.deletedSessionIds.length;
        warnings.push(...purged.warnings);
      } else {
        unlinkedSessionCount = this.options.sessions.unlinkProjectSessions(projectId);
        handle.cancel();
      }

      this.options.projects.deleteRecord(projectId);
      return {
        projectId,
        unlinkedSessionCount,
        deletedSessionCount,
        localDirectoryRemoved,
        worktreesRemoved,
        warnings,
      };
    } catch (error) {
      handle?.cancel();
      throw error;
    } finally {
      this.inFlight.delete(projectId);
    }
  }
}
