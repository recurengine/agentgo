import { useCallback, useEffect } from 'react';
import type { MobileLiveEvent } from '@agentgo/core/mobile';
import { WORKSPACE_TRANSFER_PROGRESS_EVENT } from '@agentgo/core/mobile';
import {
  type UseWorkspaceListsOptions,
  type WorkspaceLists,
} from './workspace-types.js';
import { useWorkspaceStore } from './use-workspace-store.js';
import { useWorkspacePreviews } from './use-workspace-previews.js';
import { useWorkspaceFiles } from './use-workspace-files.js';
import { useWorkspaceChanges } from './use-workspace-changes.js';
import { useWorkspaceImages } from './use-workspace-images.js';

export type {
  ChatImageSource,
  UseWorkspaceListsOptions,
  WorkspaceContentState,
  WorkspaceDiffState,
  WorkspaceDirState,
  WorkspaceLists,
  WorkspaceTab,
  WorkspaceConnection,
} from './workspace-types.js';

/**
 * Composes the workspace sub-hooks: changes summary, file tree, diff/content
 * previews with cache/transfer, and chat/markdown image loading.
 */
export function useWorkspaceLists(options: UseWorkspaceListsOptions): WorkspaceLists {
  const store = useWorkspaceStore(options);
  const previews = useWorkspacePreviews(store);
  const files = useWorkspaceFiles(store);
  const changes = useWorkspaceChanges(store);
  const images = useWorkspaceImages(store);

  const openUrlOnComputer = useCallback(async (url: string): Promise<boolean> => {
    const relay = store.relayRef.current;
    if (relay === null || store.connectionRef.current !== 'online') return false;
    try {
      await relay.request('open_url_on_computer', { url });
      return true;
    } catch {
      return false;
    }
  }, [store.connectionRef, store.relayRef]);

  const handleTransferProgress = previews.handleTransferProgressEvent;
  const handleSummary = changes.handleSummaryEvent;
  const handleLiveEvent = useCallback(
    (event: MobileLiveEvent): boolean => {
      if (event.type === WORKSPACE_TRANSFER_PROGRESS_EVENT) {
        return handleTransferProgress(event);
      }
      if (event.type === 'workspace.summary') return handleSummary(event);
      return false;
    },
    [handleSummary, handleTransferProgress],
  );

  useEffect(() => {
    if (store.connection !== 'online') return;
    if (store.tab === 'changes') void changes.fetchChanges();
    else if (store.tab === 'files') void files.revalidateFiles();
  }, [
    store.connection,
    store.sessionId,
    store.tab,
    changes.fetchChanges,
    files.revalidateFiles,
  ]);

  return {
    changesCount:
      store.summary?.count ??
      (store.changesLoadedRef.current ? store.changes.length : undefined),
    filesCount: store.filesLoadedRef.current ? store.files.length : undefined,
    changes: store.changes,
    changesLoading: store.changesLoading,
    changesError: store.changesError,
    changesTruncated: store.changesTruncated,
    files: store.files,
    filesByPath: store.filesByPath,
    dirStates: store.dirStates,
    expandedChanges: store.expandedChanges,
    expandedFiles: store.expandedFiles,
    expandedFolders: store.expandedFolders,
    focusedFolder: store.focusedFolder,
    diffStates: store.diffStates,
    contentStates: store.contentStates,
    openChange: changes.openChange,
    closeChange: changes.closeChange,
    openFile: files.openFile,
    openLinkedFile: files.openLinkedFile,
    closeFile: files.closeFile,
    revealFolder: files.revealFolder,
    isDirectory: files.isDirectory,
    toggleFolder: files.toggleFolder,
    loadMoreFolder: files.loadMoreFolder,
    retryFolder: files.retryFolder,
    retryChangeDiff: changes.retryChangeDiff,
    retryFileContent: previews.retryFileContent,
    retryFileTransfer: previews.retryFileTransfer,
    retryDiffTransfer: previews.retryDiffTransfer,
    openFileExternally: previews.openFileExternally,
    shareFile: previews.shareFile,
    openDiffExternally: previews.openDiffExternally,
    loadMarkdownImage: images.loadMarkdownImage,
    loadChatImage: images.loadChatImage,
    openUrlOnComputer,
    handleLiveEvent,
  };
}
