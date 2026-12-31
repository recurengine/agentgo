import { extname } from 'node:path';
import {
  resolveWorkspaceFilePath,
  type FileContextMenuActionPayload,
  type ShowFileContextMenuPayload,
} from '../shared/file-context-menu.js';

interface ResolvedFileContextMenu extends ShowFileContextMenuPayload {
  resolvedPath: string;
}

interface FileContextMenuActions {
  reveal(path: string): void;
  openInBrowser(path: string): void;
  copyAddress(path: string): void;
  onAction(payload: FileContextMenuActionPayload): void;
}

interface FileContextMenuItem {
  label?: string;
  type?: 'separator';
  click?: () => void;
}

export function resolveFileContextMenu(value: unknown): ResolvedFileContextMenu | null {
  if (typeof value !== 'object' || value === null) return null;
  const payload = value as Partial<ShowFileContextMenuPayload>;
  const {
    sessionId,
    projectPath,
    relativePath,
    kind,
    label,
    openInBrowserLabel,
    copyAddressLabel,
    sendToSessionLabel,
    shareLabel,
  } = payload;
  if (
    typeof sessionId !== 'string' ||
    !sessionId ||
    typeof projectPath !== 'string' ||
    typeof relativePath !== 'string' ||
    (kind !== 'file' && kind !== 'folder') ||
    typeof label !== 'string' ||
    !label ||
    typeof copyAddressLabel !== 'string' ||
    !copyAddressLabel ||
    typeof sendToSessionLabel !== 'string' ||
    !sendToSessionLabel
  ) {
    return null;
  }
  const resolvedPath = resolveWorkspaceFilePath(projectPath, relativePath);
  if (resolvedPath === null) return null;
  return {
    sessionId,
    projectPath,
    relativePath,
    kind,
    resolvedPath,
    label,
    copyAddressLabel,
    sendToSessionLabel,
    ...(kind === 'file' && typeof shareLabel === 'string' && shareLabel ? { shareLabel } : {}),
    ...(typeof openInBrowserLabel === 'string' ? { openInBrowserLabel } : {}),
  };
}

export function buildFileContextMenuTemplate(
  options: ResolvedFileContextMenu,
  actions: FileContextMenuActions,
): FileContextMenuItem[] {
  const { resolvedPath, sessionId, projectPath, relativePath, kind } = options;
  const target = { sessionId, projectPath, relativePath, resolvedPath };
  const template: FileContextMenuItem[] = [
    { label: options.label, click: () => actions.reveal(resolvedPath) },
  ];
  const extension = extname(resolvedPath).toLowerCase();
  if (
    kind === 'file' &&
    options.openInBrowserLabel &&
    (extension === '.html' || extension === '.htm')
  ) {
    template.push({
      label: options.openInBrowserLabel,
      click: () => actions.openInBrowser(resolvedPath),
    });
  }
  template.push(
    { type: 'separator' },
    { label: options.copyAddressLabel, click: () => actions.copyAddress(resolvedPath) },
    {
      label: options.sendToSessionLabel,
      click: () => actions.onAction({ ...target, kind, action: 'send-to-session' }),
    },
  );
  if (kind === 'file' && options.shareLabel) {
    template.push({
      label: options.shareLabel,
      click: () => actions.onAction({ ...target, kind, action: 'share-file' }),
    });
  }
  return template;
}
