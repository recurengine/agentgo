import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, realpath, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { DaemonError } from '../errors.js';
import { ProjectRepository } from '../projects/project-repository.js';
import { SessionRepository, type DaemonDatabase } from '../store/index.js';

async function ensureDirectory(path: string, exclusive = false): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (!exclusive && (error as NodeJS.ErrnoException).code === 'EEXIST') {
      // Never follow a pre-existing symlink (including a Windows junction).
      if ((await lstat(path)).isDirectory()) return;
    }
    throw new DaemonError('failed_precondition', 'file task directory is unavailable');
  }
}

/** The client supplies an opaque idempotency key, never a filesystem path. */
export async function fileTaskPath(osHome: string, requestId: string): Promise<string> {
  if (requestId.length > 128 || requestId.trim().length === 0) {
    throw new DaemonError('invalid_argument', 'invalid file task request ID');
  }
  const key = createHash('sha256').update(requestId).digest('hex').slice(0, 32);
  const root = join(await realpath(osHome), 'AgentGo');
  const inbox = join(root, 'Inbox');
  await ensureDirectory(root);
  await ensureDirectory(inbox);
  return join(inbox, key);
}

async function assertDirectories(...paths: string[]): Promise<void> {
  for (const directory of paths) {
    const info = await lstat(directory).catch(() => undefined);
    if (!info?.isDirectory()) {
      throw new DaemonError('failed_precondition', 'file task directory is unavailable');
    }
  }
}

export function assertFileTaskPath(path: string): Promise<void> {
  return assertDirectories(path, join(path, 'output'));
}

export async function manualFileTaskPath(inbox: string): Promise<string> {
  await assertDirectories(dirname(inbox), inbox);
  return join(inbox, randomBytes(16).toString('hex'));
}

export function isFileTaskPath(path: string): boolean {
  return /^[a-f0-9]{32}$/.test(basename(path)) &&
    basename(dirname(path)) === 'Inbox' && basename(dirname(dirname(path))) === 'AgentGo';
}

/** Attach only workspaces created by the earlier, projectless inbox. Never move files. */
export async function attachLegacyFileSessions(db: DaemonDatabase, osHome: string): Promise<void> {
  const rows = db.prepare(
    'SELECT id, project_path FROM session WHERE project_id IS NULL AND project_path IS NOT NULL',
  ).all() as unknown as Array<{ id: number; project_path: string }>;
  const candidates = rows.filter((row) => isFileTaskPath(row.project_path));
  if (candidates.length === 0) return;
  const home = await realpath(osHome).catch(() => undefined);
  if (home === undefined) return;
  const inbox = join(home, 'AgentGo', 'Inbox');
  try {
    await assertDirectories(dirname(inbox), inbox);
  } catch {
    return;
  }
  const sessions = new SessionRepository(db);
  let updatedAt = Math.max(Date.now(), sessions.maxUpdatedAt() + 1, sessions.maxTombstoneAt() + 1);
  const attach = db.prepare(
    'UPDATE session SET project_id = ?, updated_at = ? WHERE id = ? AND project_id IS NULL',
  );
  let projectId: string | undefined;
  for (const row of candidates) {
    if (row.project_path !== join(inbox, basename(row.project_path))) continue;
    try {
      await assertFileTaskPath(row.project_path);
    } catch {
      continue;
    }
    projectId ??= new ProjectRepository(db).ensureFileInbox(inbox, updatedAt);
    attach.run(projectId, updatedAt++, row.id);
  }
}

/** Only remove empty directories created by this attempt if the worker fails. */
export async function createFileWorkspace<T>(path: string, start: () => Promise<T>): Promise<T> {
  const created: string[] = [];
  try {
    for (const directory of [path, join(path, 'output')]) {
      await ensureDirectory(directory, true);
      created.push(directory);
    }
    return await start();
  } catch (error) {
    for (const directory of created.reverse()) {
      await rmdir(directory).catch(() => undefined);
    }
    throw error;
  }
}
