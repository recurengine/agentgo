import { isAbsolute, relative, resolve, sep } from 'node:path';

export const FILE_CONTEXT_MENU_ACTION_CHANNEL = 'file:context-menu-action';

export type FileContextMenuKind = 'file' | 'folder';

interface FileContextMenuTarget {
  sessionId: string;
  projectPath: string;
  relativePath: string;
  kind: FileContextMenuKind;
}

export interface ShowFileContextMenuPayload extends FileContextMenuTarget {
  label: string;
  openInBrowserLabel?: string;
  copyAddressLabel: string;
  sendToSessionLabel: string;
  shareLabel?: string;
}

export type FileContextMenuActionPayload = FileContextMenuTarget & {
  resolvedPath: string;
} & ({ action: 'send-to-session' } | { action: 'share-file'; kind: 'file' });

export function isWorkspaceChild(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** Lexical check shared by preload drag/preview and the main-process menu. */
export function resolveWorkspaceFilePath(projectPath: string, relativePath: string): string | null {
  if (
    typeof projectPath !== 'string' ||
    typeof relativePath !== 'string' ||
    !isAbsolute(projectPath) ||
    isAbsolute(relativePath) ||
    projectPath.includes('\0') ||
    relativePath.includes('\0')
  ) {
    return null;
  }
  const target = resolve(projectPath, relativePath);
  return isWorkspaceChild(projectPath, target) ? target : null;
}

export function isFileContextMenuActionPayload(
  value: unknown,
): value is FileContextMenuActionPayload {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Partial<FileContextMenuActionPayload>;
  return (
    typeof payload.sessionId === 'string' &&
    payload.sessionId.length > 0 &&
    typeof payload.projectPath === 'string' &&
    typeof payload.relativePath === 'string' &&
    typeof payload.resolvedPath === 'string' &&
    payload.resolvedPath === resolveWorkspaceFilePath(payload.projectPath, payload.relativePath) &&
    ((payload.action === 'send-to-session' &&
      (payload.kind === 'file' || payload.kind === 'folder')) ||
      (payload.action === 'share-file' && payload.kind === 'file'))
  );
}
