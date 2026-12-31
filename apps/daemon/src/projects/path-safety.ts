import { lstat, realpath, rm, unlink } from 'node:fs/promises';
import { parse, resolve, sep } from 'node:path';
import { DaemonError } from '../errors.js';

export interface ProjectLocationInput {
  storedPath: string;
  home: string;
  worktreesRoot: string;
  userHome: string;
  otherProjectPaths: readonly string[];
}

export type ProjectDirectoryState =
  | { state: 'missing' }
  | { state: 'present'; path: string };

function isSameOrInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}${sep}`);
}

function isSameOrAncestor(first: string, second: string): boolean {
  return isSameOrInside(second, first);
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ((error as { code?: unknown }).code === 'ENOENT' ||
      (error as { code?: unknown }).code === 'ENOTDIR')
  );
}

async function realOrResolve(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

function assertSafeLocation(
  storedPath: string,
  home: string,
  worktreesRoot: string,
  userHome: string,
  otherProjectPaths: readonly string[],
): void {
  const target = resolve(storedPath);
  if (target === parse(target).root) {
    throw new DaemonError(
      'failed_precondition',
      `refusing to delete filesystem root as a project: ${target}`,
    );
  }
  if (isSameOrAncestor(target, userHome)) {
    throw new DaemonError(
      'failed_precondition',
      `refusing to delete the user home or its ancestor as a project: ${target}`,
    );
  }
  for (const protectedPath of [home, worktreesRoot]) {
    if (isSameOrInside(target, protectedPath) || isSameOrInside(protectedPath, target)) {
      throw new DaemonError(
        'failed_precondition',
        `refusing to delete a project path overlapping AgentGo home: ${target}`,
      );
    }
  }
  for (const other of otherProjectPaths) {
    const otherPath = resolve(other);
    if (
      otherPath !== target &&
      (isSameOrInside(target, otherPath) || isSameOrInside(otherPath, target))
    ) {
      throw new DaemonError(
        'failed_precondition',
        `refusing to delete a project nested with another registered project: ${target}`,
      );
    }
  }
}

export async function assertSafeProjectLocation(input: ProjectLocationInput): Promise<void> {
  const [home, worktreesRoot, userHome] = await Promise.all([
    realOrResolve(input.home),
    realOrResolve(input.worktreesRoot),
    realOrResolve(input.userHome),
  ]);
  assertSafeLocation(
    input.storedPath,
    home,
    worktreesRoot,
    userHome,
    input.otherProjectPaths.map((path) => resolve(path)),
  );
}

export async function inspectDeletableProjectDirectory(
  storedPath: string,
): Promise<ProjectDirectoryState> {
  let info;
  try {
    info = await lstat(storedPath);
  } catch (error) {
    if (isNotFound(error)) return { state: 'missing' };
    throw new DaemonError(
      'failed_precondition',
      `project path is not accessible: ${storedPath}`,
    );
  }
  if (info.isSymbolicLink()) {
    throw new DaemonError(
      'failed_precondition',
      `refusing to delete a symlinked project path: ${storedPath}`,
    );
  }
  if (!info.isDirectory()) {
    throw new DaemonError(
      'failed_precondition',
      `refusing to delete a non-directory project path: ${storedPath}`,
    );
  }
  const real = await realpath(storedPath);
  if (real !== resolve(storedPath)) {
    throw new DaemonError(
      'failed_precondition',
      `refusing to delete a project whose real path changed: ${storedPath}`,
    );
  }
  return { state: 'present', path: real };
}

export function ownedWorktreeRoot(worktreesRoot: string, projectId: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(projectId)) {
    throw new DaemonError('invalid_argument', `invalid project id: ${projectId}`);
  }
  const root = resolve(worktreesRoot);
  const target = resolve(root, projectId);
  if (target === root || !target.startsWith(`${root}${sep}`)) {
    throw new DaemonError(
      'failed_precondition',
      `refusing to remove worktrees outside the daemon root: ${target}`,
    );
  }
  return target;
}

export async function safeRemoveWithin(root: string, target: string): Promise<boolean> {
  const rootResolved = resolve(root);
  const targetResolved = resolve(target);
  if (targetResolved === rootResolved || !targetResolved.startsWith(`${rootResolved}${sep}`)) {
    throw new DaemonError(
      'failed_precondition',
      `refusing to remove a path outside ${rootResolved}: ${targetResolved}`,
    );
  }
  try {
    const info = await lstat(targetResolved);
    if (info.isSymbolicLink()) {
      await unlink(targetResolved);
      return true;
    }
    await rm(targetResolved, { recursive: true, force: true });
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}
