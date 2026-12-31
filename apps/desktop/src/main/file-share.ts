import { realpath, stat } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { daemonBaseUrl } from '@agentgo/config/endpoint';
import { isRecord } from '@agentgo/core/json';
import { readEndpointAt } from './daemon-bootstrap.js';
import { resolveWorkspaceFilePath } from '../shared/file-context-menu.js';
import type { ShareWorkspaceFile, WorkspaceFileTarget } from '../shared/file-share.js';

// Resolve the session independently of the renderer before handing a file to another app.
export async function sessionWorkspace(home: string, sessionId: string): Promise<string | null> {
  const endpoint = await readEndpointAt(home);
  if (endpoint === null) return null;
  const response = await fetch(`${daemonBaseUrl(endpoint.port)}/daemon.SessionService/GetSession`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'connect-protocol-version': '1',
      authorization: `Bearer ${endpoint.token}`,
    },
    body: JSON.stringify({ sessionId }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  const reply: unknown = await response.json();
  if (!isRecord(reply) || !isRecord(reply.session)) return null;
  const { id, projectPath } = reply.session;
  return id === sessionId && typeof projectPath === 'string' ? projectPath : null;
}

interface SharePlatform {
  workspace(sessionId: string): Promise<string | null>;
  openMenu?: (file: string) => void;
  startDrag(file: string): void;
}

interface CheckedFile {
  path: string;
  dev: number;
  ino: number;
}

async function checkedFile(target: WorkspaceFileTarget): Promise<CheckedFile | null> {
  const { projectPath, relativePath } = target;
  const path = resolveWorkspaceFilePath(projectPath, relativePath);
  if (path === null) return null;
  const local = relative(projectPath, path);
  if (local.split(sep).some((part) => /^\.(git|agentgo)$/i.test(part))) return null;
  const [root, actual, info] = await Promise.all([realpath(projectPath), realpath(path), stat(path)]);
  // The workspace root itself can be an alias, but never follow links inside it.
  if (!info.isFile() || actual !== resolve(root, local)) return null;
  return { path, dev: info.dev, ino: info.ino };
}

export function createFileShare(platform: SharePlatform): ShareWorkspaceFile {
  // Avoid a daemon round trip in the native drag gesture. Recheck the disk at drop initiation.
  let prepared: (WorkspaceFileTarget & CheckedFile) | null = null;
  return async (target, mode) => {
    try {
      if (!isRecord(target) || typeof target.sessionId !== 'string' || !target.sessionId) {
        return 'failed';
      }
      const { sessionId, projectPath, relativePath } = target;
      if (mode === 'drag') {
        if (
          prepared?.sessionId !== sessionId ||
          prepared.projectPath !== projectPath ||
          prepared.relativePath !== relativePath
        ) return 'failed';
        const original = prepared;
        const file = await checkedFile(target);
        if (!file || prepared !== original || file.dev !== original.dev || file.ino !== original.ino) {
          return 'failed';
        }
        platform.startDrag(file.path);
        return 'opened';
      }
      if (mode !== 'share') return 'failed';
      prepared = null;
      if (!projectPath || (await platform.workspace(sessionId)) !== projectPath) return 'failed';
      const file = await checkedFile(target);
      if (file === null) return 'failed';
      if (platform.openMenu) {
        try {
          platform.openMenu(file.path);
          return 'opened';
        } catch {
          // A missing system share service can still use the file drag card.
        }
      }
      prepared = { sessionId, projectPath, relativePath, ...file };
      return 'drag';
    } catch {
      return 'failed';
    }
  };
}
